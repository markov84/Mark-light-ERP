import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import pg from 'pg'

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
process.env.PORT = '0'
process.env.HOST = '127.0.0.1'

const products = new Map()
let forceCollision = false
let collisionAttempts = []
let lastProductQuery

class FakePool {
  async query(sql, values) {
    if (sql.includes('FROM erp_sessions')) return { rowCount: 1, rows: [{ id: 1, role: 'admin', central_location_id: 1 }] }
    if (sql.includes('SELECT id FROM locations')) return { rowCount: 1, rows: [{ id: 1 }] }
    if (sql.includes('AS low_stock_count')) {
      assert.match(sql, /COALESCE\(ls.quantity, 0\) <= p.low_stock_threshold/)
      return { rows: [{ low_stock_count: [...products.values()].filter((product) => product.stock <= product.low_stock_threshold).length }] }
    }
    if (sql.includes('generate_series') || sql.includes('FROM sales_order_items soi')) return { rows: [] }
    if (sql.includes('COALESCE(ls.quantity, 0) <= p.low_stock_threshold')) {
      return { rows: [...products.values()].filter((product) => product.stock <= product.low_stock_threshold) }
    }
    if (sql.includes('FROM products')) {
      lastProductQuery = { sql, values }
      const term = values?.[0]?.toLowerCase()
      return { rows: [...products.values()].filter((product) => !term || product.name.toLowerCase().includes(term) || product.sku.toLowerCase().includes(term)) }
    }
    throw new Error(`Unexpected pool query: ${sql}`)
  }

  async connect() {
    return {
      async query(sql, values) {
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [], rowCount: 0 }
        if (sql.includes('FROM locations') && sql.includes('FOR SHARE')) return { rowCount: 1, rows: [{ id: 1 }] }
        if (sql.includes('SELECT id FROM products') && sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [{ id: values[0] }] }
        if (sql.includes('INSERT INTO location_stock')) return { rowCount: 1, rows: [] }
        if (sql.includes('UPDATE location_stock')) {
          const product = [...products.values()].find((item) => item.id === values[1])
          product.stock += values[2]
          return { rowCount: 1, rows: [{ quantity: product.stock }] }
        }
        if (sql.includes('INSERT INTO stock_movements')) return { rows: [], rowCount: 1 }
        if (sql.includes('SELECT image_url FROM products')) {
          const product = [...products.values()].find((item) => item.id === values[0])
          return product ? { rows: [{ image_url: product.image_url }], rowCount: 1 } : { rows: [], rowCount: 0 }
        }
        if (sql.includes('UPDATE products')) {
          const product = [...products.values()].find((item) => item.id === values[12])
          if (!product) return { rows: [], rowCount: 0 }
          product.color_temperature = values[7]
          if (values[13] !== null) product.low_stock_threshold = values[13]
          return { rows: [product], rowCount: 1 }
        }
        if (!sql.includes('INSERT INTO products')) throw new Error(`Unexpected transaction query: ${sql}`)
        const [name, sku, category, stock, price] = values
        if (forceCollision) {
          collisionAttempts.push(sku)
          if (collisionAttempts.length === 1) return { rows: [], rowCount: 0 }
        }
        if (products.has(sku)) return { rows: [], rowCount: 0 }
        const product = { id: products.size + 1, name, sku, category, stock, price, image_url: null, color_temperature: values[8], low_stock_threshold: values[12] }
        products.set(sku, product)
        return { rows: [product], rowCount: 1 }
      },
      release() {},
    }
  }
}

pg.Pool = FakePool
let server
const listen = express.application.listen
express.application.listen = function (...args) {
  server = listen.apply(this, args)
  return server
}
await import('./index.js')
express.application.listen = listen
await new Promise((resolve) => server.listening ? resolve() : server.once('listening', resolve))
after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))

async function createProduct(sku, extra = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/products`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: 'mark_light_session=test' },
    body: JSON.stringify({ name: 'Test product', sku, category: 'Test', stock: 0, price: 5, ...extra }),
  })
  return { status: response.status, body: await response.json() }
}

async function updateProduct(product, extra) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/products/${product.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Cookie: 'mark_light_session=test' },
    body: JSON.stringify({ name: product.name, sku: product.sku, category: product.category, price: product.price, ...extra }),
  })
  return { status: response.status, body: await response.json() }
}

test('empty SKU is generated by the API and retried on collision', async () => {
  forceCollision = true
  collisionAttempts = []
  const result = await createProduct('')
  forceCollision = false
  assert.equal(result.status, 201)
  assert.match(result.body.sku, /^ML-[0-9A-F]{16}$/)
  assert.equal(collisionAttempts.length, 2)
  assert.notEqual(collisionAttempts[0], collisionAttempts[1])
})

test('manual SKU is preserved and an existing SKU is rejected', async () => {
  const created = await createProduct('CUSTOM-42')
  assert.equal(created.status, 201)
  assert.equal(created.body.sku, 'CUSTOM-42')
  const duplicate = await createProduct('CUSTOM-42')
  assert.equal(duplicate.status, 409)
  assert.match(duplicate.body.error, /SKU/)
})

test('product search accepts a name or SKU and binds special characters literally', async () => {
  const url = `http://127.0.0.1:${server.address().port}/api/products`
  const headers = { Cookie: 'mark_light_session=test' }
  for (const term of ['test product', 'custom-42', "%' OR 1=1 --"]) {
    const response = await fetch(`${url}?q=${encodeURIComponent(term)}`, { headers })
    const found = await response.json()
    assert.equal(response.status, 200)
    assert.deepEqual(lastProductQuery.values, [term])
    assert.match(lastProductQuery.sql, /strpos\(lower\(name\), lower\(\$1\)\)/)
    assert.match(lastProductQuery.sql, /strpos\(lower\(sku\), lower\(\$1\)\)/)
    assert.match(lastProductQuery.sql, /LIMIT 50/)
    if (term === 'custom-42') assert.deepEqual(found.map((product) => product.sku), ['CUSTOM-42'])
    if (term.startsWith('%')) assert.deepEqual(found, [])
    if (term === 'test product') assert.ok(found.length >= 1)
  }
  const invalid = await fetch(`${url}?q=${'x'.repeat(101)}`, { headers })
  assert.equal(invalid.status, 400)
})

test('individual thresholds control reports and survive edits that omit the threshold', async () => {
  products.clear()
  const standard = await createProduct('STANDARD', { stock: 11, color_temperature: 2700 })
  const custom = await createProduct('CUSTOM', { stock: 11, low_stock_threshold: 11, color_temperature: '2700–6500' })
  assert.equal(standard.status, 201)
  assert.equal(standard.body.low_stock_threshold, 5)
  assert.equal(standard.body.color_temperature, '2700')
  assert.equal(custom.status, 201)
  assert.equal(custom.body.color_temperature, '2700-6500')
  const edited = await updateProduct(custom.body, { color_temperature: '3000-5000' })
  assert.equal(edited.status, 200)
  assert.equal(edited.body.low_stock_threshold, 11)
  assert.equal(edited.body.color_temperature, '3000-5000')

  const report = await fetch(`http://127.0.0.1:${server.address().port}/api/reports`, { headers: { Cookie: 'mark_light_session=test' } })
  const result = await report.json()
  assert.equal(result.summary.low_stock_count, 1)
  assert.deepEqual(result.low_stock.map((product) => product.sku), ['CUSTOM'])

  const lower = await updateProduct(custom.body, { low_stock_threshold: 5, color_temperature: 4000 })
  assert.equal(lower.status, 200)
  assert.equal(lower.body.low_stock_threshold, 5)
  assert.equal(lower.body.color_temperature, '4000')
  const reportAfter = await fetch(`http://127.0.0.1:${server.address().port}/api/reports`, { headers: { Cookie: 'mark_light_session=test' } })
  assert.equal((await reportAfter.json()).summary.low_stock_count, 0)
})

test('invalid thresholds and temperature ranges are rejected', async () => {
  for (const extra of [
    { low_stock_threshold: -1 }, { low_stock_threshold: 2.5 }, { low_stock_threshold: null },
    { color_temperature: '6500-2700' }, { color_temperature: '2700-abc' },
  ]) {
    const result = await createProduct('INVALID', extra)
    assert.equal(result.status, 400)
  }
  const product = await createProduct('VALID-ZERO', { low_stock_threshold: 0 })
  assert.equal(product.status, 201)
  assert.equal(product.body.low_stock_threshold, 0)
  const update = await updateProduct(product.body, { low_stock_threshold: -1 })
  assert.equal(update.status, 400)
})
