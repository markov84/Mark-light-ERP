import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, unlink } from 'node:fs/promises'
import express from 'express'
import pg from 'pg'
import { PGlite } from '@electric-sql/pglite'

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
process.env.PORT = '0'
process.env.HOST = '127.0.0.1'
process.env.PRODUCT_IMAGE_STORAGE = 'local'
process.env.ERP_SERVERLESS = '0'

const db = new PGlite()
await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'))
await db.exec("SET mark_light.allow_location_migration = 'approved'")
await db.exec(await readFile(new URL('../database/locations.sql', import.meta.url), 'utf8'))
await db.exec(await readFile(new URL('../database/transfer-receiving.sql', import.meta.url), 'utf8'))
await db.exec(await readFile(new URL('../database/stocktaking.sql', import.meta.url), 'utf8'))
await db.exec(await readFile(new URL('../database/purchase-documents.sql', import.meta.url), 'utf8'))
await db.exec(`
  INSERT INTO locations (code, name) VALUES ('shop', 'Test shop');
  INSERT INTO erp_users (name, email, password_hash, role, location_id)
  VALUES ('Admin', 'admin@example.test', 'dummy', 'admin', NULL),
         ('Warehouse', 'warehouse@example.test', 'dummy', 'warehouse', 2),
         ('Sales', 'sales@example.test', 'dummy', 'sales', 2),
         ('Finance', 'finance@example.test', 'dummy', 'finance', 2);
`)
for (const [userId, token] of [[1, 'admin-test'], [2, 'warehouse-test'], [3, 'sales-test'], [4, 'finance-test']]) {
  const hash = createHash('sha256').update(token).digest('hex')
  await db.query("INSERT INTO erp_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')", [userId, hash])
}

async function query(sql, values) {
  const result = await db.query(sql, values)
  return { ...result, rowCount: result.rows.length || result.affectedRows || 0 }
}
pg.Pool = class {
  query(sql, values) { return query(sql, values) }
  async connect() { return { query, release() {} } }
}

let server
const listen = express.application.listen
express.application.listen = function (...args) {
  server = listen.apply(this, args)
  return server
}
await import('./index.js')
express.application.listen = listen
await new Promise((resolve) => server.listening ? resolve() : server.once('listening', resolve))
after(async () => {
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  const documents = await db.query('SELECT storage_key FROM purchase_order_documents')
  for (const document of documents.rows) {
    await unlink(new URL(`./uploads/purchase-documents/${document.storage_key}`, import.meta.url))
  }
  await db.close()
})

async function request(path, { token = 'admin-test', location = 1, method = 'GET', body } = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method,
    headers: { Cookie: `mark_light_session=${token}`, 'X-ERP-Location': String(location), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

test('supplier edit and deletion enforce permissions and preserve linked purchase orders', async () => {
  const created = await request('/api/suppliers', {
    method: 'POST',
    body: { name: 'Editable supplier', company_name: 'Old company', email: 'old@example.test' },
  })
  assert.equal(created.status, 201)
  const supplierId = Number(created.body.id)
  const supplierPath = `/api/suppliers/${supplierId}`

  assert.equal((await request(supplierPath, {
    token: 'finance-test', method: 'PUT', body: { name: 'Unauthorized edit' },
  })).status, 403)
  assert.equal((await request(supplierPath, { token: 'finance-test', method: 'DELETE' })).status, 403)
  assert.equal((await request(supplierPath, {
    method: 'PUT', body: { name: '  ', company_name: 'Invalid' },
  })).status, 400)
  assert.equal((await request(supplierPath, {
    token: 'warehouse-test', location: 2, method: 'PUT', body: { name: 'Warehouse edit' },
  })).status, 200)

  const updated = await request(supplierPath, {
    method: 'PUT',
    body: { name: 'Updated supplier', company_name: 'New company', email: 'new@example.test', phone: '123', vat_number: 'BG123', address: 'Sofia' },
  })
  assert.equal(updated.status, 200)
  assert.equal(updated.body.name, 'Updated supplier')
  assert.equal(updated.body.company_name, 'New company')

  await db.query('INSERT INTO purchase_orders (order_number, supplier_id) VALUES ($1, $2)', ['SUPPLIER-KEEP', supplierId])
  const blockedDelete = await request(supplierPath, { method: 'DELETE' })
  assert.equal(blockedDelete.status, 409)
  assert.match(blockedDelete.body.error, /документи за доставка/i)

  const unused = await request('/api/suppliers', { method: 'POST', body: { name: 'Unused supplier' } })
  assert.equal(unused.status, 201)
  await db.query(
    'INSERT INTO expenses (description, category, amount, supplier_id) VALUES ($1, $2, $3, $4)',
    ['Historical expense', 'Other', 12, unused.body.id],
  )
  const deleted = await request(`/api/suppliers/${unused.body.id}`, { method: 'DELETE' })
  assert.equal(deleted.status, 200)
  assert.equal((await db.query('SELECT id FROM suppliers WHERE id = $1', [unused.body.id])).rows.length, 0)
  assert.equal((await db.query('SELECT supplier_id FROM expenses WHERE description = $1', ['Historical expense'])).rows[0].supplier_id, null)
  assert.equal((await request(`/api/suppliers/999999`, { method: 'PUT', body: { name: 'Missing supplier' } })).status, 404)
})

test('location API keeps sales, purchases and transfers in the correct stock', async () => {
  const product = await request('/api/products', {
    method: 'POST', body: { name: 'Test product', sku: 'TEST', category: 'Test', stock: 10, price: 5 },
  })
  assert.equal(product.status, 201)
  const productId = Number(product.body.id)
  const supplier = await request('/api/suppliers', { method: 'POST', body: { name: 'Test supplier' } })
  assert.equal(supplier.status, 201)
  const transfer = await request('/api/stock-transfers', {
    method: 'POST', body: { product_id: productId, destination_id: 2, quantity: 4 },
  })
  assert.equal(transfer.status, 201)
  assert.equal(transfer.body.status, 'in_transit')
  assert.equal((await request('/api/stock-transfers/' + transfer.body.id + '/receive', { token: 'warehouse-test', location: 2, method: 'POST' })).status, 200)
  const worker = { token: 'sales-test', location: 2 }
  assert.equal((await request('/api/products', { ...worker, location: 1 })).status, 403)
  assert.equal((await request(`/api/products/${productId}`, { ...worker, method: 'PUT', body: {} })).status, 403)

  const sale = await request('/api/sales-orders', {
    ...worker, method: 'POST', body: { customer_mode: 'anonymous', items: [{ product_id: productId, quantity: 3, unit_price: 5 }] },
  })
  assert.equal(sale.status, 201)
  assert.equal((await request(`/api/sales-orders/${sale.body.id}/ship`, { ...worker, method: 'POST', body: { payment_method: 'cash' } })).status, 200)

  const warehouse = { token: 'warehouse-test', location: 2 }
  const pageImage = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/JSkAAAAASUVORK5CYII='
  const invalidAttachment = await request('/api/purchases', {
    ...warehouse, method: 'POST', body: {
      supplier_id: Number(supplier.body.id),
      items: [{ product_id: productId, quantity: 1, unit_cost: 3 }],
      documents: [{ file_name: 'not-an-image.txt', data_url: 'data:text/plain;base64,dGVzdA==' }],
    },
  })
  assert.equal(invalidAttachment.status, 400)
  const purchase = await request('/api/purchases', {
    ...warehouse, method: 'POST', body: {
      supplier_id: Number(supplier.body.id),
      items: [
        { product_id: productId, quantity: 1, unit_cost: 3 },
        { product_id: productId, quantity: 1, unit_cost: 3 },
      ],
      documents: [
        { file_name: 'delivery-page-1.png', data_url: pageImage },
        { file_name: 'delivery-page-2.png', data_url: pageImage },
      ],
    },
  })
  assert.equal(purchase.status, 201)
  assert.equal(purchase.body.documents.length, 2)
  const savedPurchase = (await request('/api/purchases', warehouse)).body.find((order) => Number(order.id) === Number(purchase.body.id))
  assert.equal(savedPurchase.documents.length, 2)
  const documentResponse = await fetch(`http://127.0.0.1:${server.address().port}${savedPurchase.documents[0].url}`, {
    headers: { Cookie: `mark_light_session=${warehouse.token}`, 'X-ERP-Location': String(warehouse.location) },
  })
  assert.equal(documentResponse.status, 200)
  assert.equal(documentResponse.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await documentResponse.arrayBuffer()), Buffer.from(pageImage.split(',')[1], 'base64'))
  assert.equal((await request(`/api/purchases/${purchase.body.id}/receive`, { ...warehouse, method: 'POST', body: {} })).status, 200)
  assert.equal((await request(`/api/purchases/${purchase.body.id}/receive`, { ...warehouse, method: 'POST', body: {} })).status, 409)
  let stock = await db.query('SELECT location_id::int, quantity FROM location_stock ORDER BY location_id')
  assert.deepEqual(stock.rows, [{ location_id: 1, quantity: 6 }, { location_id: 2, quantity: 3 }])

  const oversale = await request('/api/sales-orders', {
    ...worker, method: 'POST', body: { customer_mode: 'anonymous', items: [{ product_id: productId, quantity: 4, unit_price: 5 }] },
  })
  assert.equal(oversale.status, 201)
  assert.equal((await request(`/api/sales-orders/${oversale.body.id}/ship`, { ...worker, method: 'POST', body: { payment_method: 'cash' } })).status, 409)
  stock = await db.query('SELECT location_id::int, quantity FROM location_stock ORDER BY location_id')
  assert.deepEqual(stock.rows, [{ location_id: 1, quantity: 6 }, { location_id: 2, quantity: 3 }])
  assert.equal((await db.query('SELECT status FROM sales_orders WHERE id = $1', [oversale.body.id])).rows[0].status, 'pending')
  assert.equal(Number((await db.query('SELECT stock FROM products WHERE id = $1', [productId])).rows[0].stock), 9)

  const secondProduct = await request('/api/products', {
    method: 'POST', body: { name: 'Other product', sku: 'OTHER', category: 'Test', stock: 0, price: 5 },
  })
  assert.equal(secondProduct.status, 201)
  const partialSale = await request('/api/sales-orders', {
    ...worker, method: 'POST', body: { customer_mode: 'anonymous', items: [
      { product_id: productId, quantity: 1, unit_price: 5 },
      { product_id: Number(secondProduct.body.id), quantity: 1, unit_price: 5 },
    ] },
  })
  assert.equal(partialSale.status, 201)
  const movementCount = Number((await db.query('SELECT COUNT(*) AS count FROM stock_movements')).rows[0].count)
  assert.equal((await request(`/api/sales-orders/${partialSale.body.id}/ship`, { ...worker, method: 'POST', body: { payment_method: 'cash' } })).status, 409)
  assert.equal(Number((await db.query('SELECT quantity FROM location_stock WHERE location_id = 2 AND product_id = $1', [productId])).rows[0].quantity), 3)
  assert.equal(Number((await db.query('SELECT COUNT(*) AS count FROM stock_movements')).rows[0].count), movementCount)
  assert.equal((await db.query('SELECT status FROM sales_orders WHERE id = $1', [partialSale.body.id])).rows[0].status, 'pending')

  const centralSale = await request('/api/sales-orders', {
    method: 'POST', body: { customer_mode: 'anonymous', items: [{ product_id: productId, quantity: 2, unit_price: 5 }] },
  })
  assert.equal(centralSale.status, 201)
  assert.equal((await request(`/api/sales-orders/${centralSale.body.id}/ship`, { method: 'POST', body: { payment_method: 'card' } })).status, 200)
  const employeeSales = await request('/api/sales-orders', worker)
  assert.equal(employeeSales.status, 200)
  assert.deepEqual(employeeSales.body.map((order) => Number(order.id)).sort(), [Number(sale.body.id), Number(oversale.body.id), Number(partialSale.body.id)].sort())

  const finance = await request('/api/finance', { token: 'finance-test', location: 2 })
  assert.equal(finance.status, 200)
  assert.equal(Number(finance.body.summary.received_this_month), 15)
  assert.equal(Number(finance.body.summary.purchases_this_month), 6)
  const allFinance = await request('/api/finance')
  assert.equal(allFinance.status, 200)
  assert.equal(Number(allFinance.body.summary.received_this_month), 25)
  const reports = await request('/api/reports', worker)
  assert.equal(reports.status, 200)
  assert.equal(Number(reports.body.top_products[0].units_sold), 3)
})

test('stock transfer records are printable and scoped to the employee location', async () => {
  const destination = await request('/api/locations', {
    method: 'POST', body: { name: 'Receipt test location' },
  })
  assert.equal(destination.status, 201)
  const product = await request('/api/products', {
    method: 'POST', body: { name: 'Transfer document product', sku: 'TRANSFER-DOC', category: 'Test', stock: 3, price: 5 },
  })
  assert.equal(product.status, 201)
  const productId = Number(product.body.id)
  const firstTransfer = await request('/api/stock-transfers', {
    method: 'POST', body: { product_id: productId, destination_id: 2, quantity: 1 },
  })
  assert.equal(firstTransfer.status, 201)
  assert.equal(Number(firstTransfer.body.product_id), productId)
  assert.equal(Number(firstTransfer.body.source_location_id), 1)
  assert.equal(Number(firstTransfer.body.destination_location_id), 2)
  assert.equal(Number(firstTransfer.body.quantity), 1)
  assert.ok(firstTransfer.body.created_at)
  const secondTransfer = await request('/api/stock-transfers', {
    method: 'POST', body: { product_id: productId, destination_id: Number(destination.body.id), quantity: 1 },
  })
  assert.equal(secondTransfer.status, 201)

  const allTransfers = await request('/api/stock-transfers')
  assert.equal(allTransfers.status, 200)
  const productTransfers = allTransfers.body.filter((transfer) => Number(transfer.product_id) === productId)
  assert.equal(productTransfers.length, 2)
  assert.equal(productTransfers[0].product_name, 'Transfer document product')
  assert.equal(productTransfers[0].sku, 'TRANSFER-DOC')
  assert.equal(Number(productTransfers[0].quantity), 1)
  assert.equal(productTransfers[0].source_location_name, 'Централен склад')
  assert.equal(productTransfers[0].destination_location_name, destination.body.name)

  const warehouseTransfers = await request('/api/stock-transfers', { token: 'warehouse-test', location: 2 })
  assert.equal(warehouseTransfers.status, 200)
  assert.equal(warehouseTransfers.body.filter((transfer) => Number(transfer.product_id) === productId).length, 1)
  assert.equal((await request('/api/stock-transfers', { token: 'sales-test', location: 2 })).status, 403)

  const receivePath = '/api/stock-transfers/' + firstTransfer.body.id + '/receive'
  const receiver = { token: 'warehouse-test', location: 2, method: 'POST' }
  assert.equal(productTransfers[0].status, 'in_transit')
  assert.equal((await request(receivePath, { method: 'POST' })).status, 403)
  assert.equal((await request(receivePath, { ...receiver, token: 'sales-test' })).status, 403)
  assert.equal((await request('/api/stock-transfers/' + secondTransfer.body.id + '/receive', receiver)).status, 403)
  const received = await request(receivePath, receiver)
  assert.equal(received.status, 200)
  assert.equal(received.body.status, 'received')
  assert.equal((await request(receivePath, receiver)).status, 409)
  const stock = await db.query('SELECT location_id::int, quantity FROM location_stock WHERE product_id = $1 AND location_id IN (1, 2) ORDER BY location_id', [productId])
  assert.deepEqual(stock.rows, [{ location_id: 1, quantity: 1 }, { location_id: 2, quantity: 1 }])
  const listed = await request('/api/stock-transfers', { token: 'warehouse-test', location: 2 })
  const listedTransfer = listed.body.find((item) => Number(item.id) === Number(firstTransfer.body.id))
  assert.equal(listedTransfer.status, 'received')
  assert.ok(listedTransfer.received_at)
})

test('warehouse staff can register barcode and manual products without setting initial stock', async () => {
  const warehouse = { token: 'warehouse-test', location: 2 }
  const barcode = 'QR-TEST-001'
  const created = await request('/api/products', {
    ...warehouse,
    method: 'POST',
    body: { name: 'Scanned product', category: 'Test', stock: 0, price: 12.5, barcode, sku: '' },
  })
  assert.equal(created.status, 201)
  assert.equal(created.body.barcode, barcode)

  const manual = await request('/api/products', {
    ...warehouse,
    method: 'POST',
    body: { name: 'Manual delivery product', category: 'Test', stock: 0, price: 8.5, barcode: '', sku: '' },
  })
  assert.equal(manual.status, 201)
  assert.equal(manual.body.barcode, null)
  assert.equal(manual.body.stock, 0)

  const exact = await request(`/api/products?code=${encodeURIComponent(barcode)}`, warehouse)
  assert.equal(exact.status, 200)
  assert.equal(exact.body.length, 1)
  assert.equal(Number(exact.body[0].id), Number(created.body.id))
  assert.equal(Number(exact.body[0].locations.find((location) => Number(location.id) === 2).stock), 0)
  const search = await request('/api/products?q=QR-TEST-001', warehouse)
  assert.equal(search.status, 200)
  assert.ok(search.body.some((product) => Number(product.id) === Number(created.body.id)))
  const skuLookup = await request(`/api/products?code=${encodeURIComponent(created.body.sku)}`, warehouse)
  assert.equal(Number(skuLookup.body[0].id), Number(created.body.id))
  assert.equal((await request('/api/products', {
    ...warehouse, method: 'POST',
    body: { name: 'Stock bypass attempt', category: 'Test', stock: 5, price: 12.5, barcode: 'QR-TEST-002', sku: '' },
  })).status, 403)
  assert.equal((await request(`/api/products/${created.body.id}`, {
    ...warehouse, method: 'PUT', body: { name: 'Changed', sku: 'CHANGED', category: 'Test', price: 1 },
  })).status, 403)
})

test('only an administrator can assign an active location to employees', async () => {
  const created = await request('/api/users', {
    method: 'POST',
    body: { name: 'Test employee', email: 'employee@example.test', password: 'test-password-123', role: 'warehouse', location_id: 2 },
  })
  assert.equal(created.status, 201)
  assert.equal(Number(created.body.location_id), 2)
  const users = await request('/api/users')
  assert.equal(users.status, 200)
  assert.ok(users.body.some((user) => Number(user.id) === Number(created.body.id) && Number(user.location_id) === 2))
  assert.equal((await request(`/api/users/${created.body.id}/location`, {
    token: 'warehouse-test', location: 2, method: 'PUT', body: { location_id: 1 },
  })).status, 403)
  assert.equal((await request(`/api/users/${created.body.id}/location`, {
    method: 'PUT', body: { location_id: 999 },
  })).status, 404)
  assert.equal((await request(`/api/users/${created.body.id}/location`, {
    method: 'PUT', body: { location_id: 1 },
  })).status, 200)
  assert.equal(Number((await db.query('SELECT location_id FROM erp_users WHERE id = $1', [created.body.id])).rows[0].location_id), 1)
})

test('invoices and payments remain scoped to their sale location', async () => {
  const customer = await request('/api/customers', { method: 'POST', body: { company: 'Test customer' } })
  assert.equal(customer.status, 201)
  async function createInvoiceFromSale(token, location) {
    const sale = await request('/api/sales-orders', {
      token, location, method: 'POST',
      body: { customer_mode: 'registered', customer_id: Number(customer.body.id), items: [{ product_id: 1, quantity: 1, unit_price: 5 }] },
    })
    assert.equal(sale.status, 201)
    const shipment = await request(`/api/sales-orders/${sale.body.id}/ship`, { token, location, method: 'POST', body: {} })
    assert.equal(shipment.status, 200)
    return Number(shipment.body.invoice_id)
  }
  const centralInvoice = await createInvoiceFromSale('admin-test', 1)
  const shopInvoice = await createInvoiceFromSale('sales-test', 2)
  const finance = { token: 'finance-test', location: 2 }
  const listed = await request('/api/invoices', finance)
  assert.equal(listed.status, 200)
  assert.deepEqual(listed.body.map((invoice) => Number(invoice.id)), [shopInvoice])
  assert.equal((await request(`/api/invoices/${centralInvoice}`, finance)).status, 404)
  assert.equal((await request(`/api/invoices/${centralInvoice}/payments`, {
    ...finance, method: 'POST', body: { amount: 5, method: 'cash' },
  })).status, 404)
  const payment = await request(`/api/invoices/${shopInvoice}/payments`, {
    ...finance, method: 'POST', body: { amount: 5, method: 'cash' },
  })
  assert.equal(payment.status, 201)
  assert.equal(Number(payment.body.remaining), 0)
  const invoice = await request(`/api/invoices/${shopInvoice}`, finance)
  assert.equal(invoice.status, 200)
  assert.equal(invoice.body.status, 'paid')
  assert.equal(Number(invoice.body.items[0].unit_price), 5)
})

test('stocktakes reconcile scanned counts and are scoped by working location', async () => {
  const product = await request('/api/products', {
    method: 'POST', body: { name: 'Stocktake test product', sku: 'STOCKTAKE-TEST', category: 'Test', stock: 3, price: 5 },
  })
  assert.equal(product.status, 201)
  const productId = Number(product.body.id)
  const warehouse = { token: 'warehouse-test', location: 2 }
  const submitted = await request('/api/stocktakes', {
    ...warehouse,
    method: 'POST',
    body: { items: [{ product_id: productId, counted_quantity: 2 }] },
  })
  assert.equal(submitted.status, 201)
  assert.equal(submitted.body.location_name, 'Test shop')
  assert.equal(submitted.body.items[0].system_quantity, 0)
  assert.equal(submitted.body.items[0].counted_quantity, 2)
  assert.equal(submitted.body.items[0].difference, 2)
  assert.equal(Number((await db.query('SELECT quantity FROM location_stock WHERE location_id = 2 AND product_id = $1', [productId])).rows[0].quantity), 2)
  assert.equal((await request('/api/stocktakes', {
    ...warehouse, method: 'POST', body: { items: [{ product_id: productId, counted_quantity: 2 }, { product_id: productId, counted_quantity: 3 }] },
  })).status, 400)
  assert.equal((await request('/api/stocktakes', {
    token: 'sales-test', location: 2, method: 'POST', body: { items: [{ product_id: productId, counted_quantity: 4 }] },
  })).status, 403)
  assert.equal((await request('/api/stocktakes', {
    ...warehouse, location: 1, method: 'POST', body: { items: [{ product_id: productId, counted_quantity: 4 }] },
  })).status, 403)

  const history = await request('/api/stocktakes', warehouse)
  assert.equal(history.status, 200)
  assert.equal(history.body.length, 1)
  assert.equal(Number(history.body[0].id), Number(submitted.body.id))
  assert.equal(history.body[0].items[0].product_name, 'Stocktake test product')
  const adminHistory = await request('/api/stocktakes')
  assert.equal(adminHistory.body.length, 1)
})
