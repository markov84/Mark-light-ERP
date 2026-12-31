import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import pg from 'pg'

process.env.VERCEL = '1'
process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
process.env.PRODUCT_IMAGE_STORAGE = 'supabase'
process.env.SUPABASE_URL = 'https://storage.example.test'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-key'
process.env.SUPABASE_STORAGE_BUCKET = 'test-images'

let imageUrl = null
let failUpload = false
const objects = new Map()
const realFetch = globalThis.fetch

pg.Pool = class {
  async query(sql) {
    if (sql.includes('FROM erp_sessions')) return { rowCount: 1, rows: [{ id: 1, role: 'admin', central_location_id: 1 }] }
    if (sql.includes('SELECT id FROM locations')) return { rowCount: 1, rows: [{ id: 1 }] }
    if (sql.includes('SELECT image_url FROM products')) return { rowCount: 1, rows: [{ image_url: imageUrl }] }
    if (sql === 'SELECT 1') return { rowCount: 1, rows: [{}] }
    throw new Error(`Unexpected pool query: ${sql}`)
  }

  async connect() {
    return {
      async query(sql, values) {
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql)) return { rows: [], rowCount: 0 }
        if (sql.includes('SELECT image_url FROM products')) return { rowCount: 1, rows: [{ image_url: imageUrl }] }
        if (sql.includes('UPDATE products SET image_url')) {
          imageUrl = sql.includes('image_url = NULL') ? null : values[0]
          return { rowCount: 1, rows: [] }
        }
        throw new Error(`Unexpected transaction query: ${sql}`)
      },
      release() {},
    }
  }
}

globalThis.fetch = async (input, options = {}) => {
  const url = new URL(input instanceof Request ? input.url : input)
  if (url.hostname !== 'storage.example.test') return realFetch(input, options)
  const method = options.method || 'GET'
  const objectName = url.pathname.split('/').pop()
  if (method === 'POST') {
    if (failUpload) return Response.json({ message: 'Upload failed' }, { status: 500 })
    objects.set(objectName, Buffer.from(options.body))
    return Response.json({ Key: `test-images/${objectName}` })
  }
  if (method === 'GET') {
    const bytes = objects.get(objectName)
    return bytes ? new Response(bytes) : Response.json({ message: 'Not found' }, { status: 404 })
  }
  if (method === 'DELETE') {
    for (const name of JSON.parse(options.body).prefixes) objects.delete(name)
    return Response.json([])
  }
  throw new Error(`Unexpected storage request: ${method}`)
}

const { default: handler } = await import('../api/index.js')
const server = createServer(handler).listen(0, '127.0.0.1')
await new Promise((resolve) => server.listening ? resolve() : server.once('listening', resolve))
after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const headers = { 'Content-Type': 'application/json', Cookie: 'mark_light_session=test' }

test('Vercel blocks public first-admin setup and reports its image limit', async () => {
  const setup = await realFetch(`${baseUrl}/api/auth/setup`, { method: 'POST', headers, body: '{}' })
  assert.equal(setup.status, 403)
  const health = await realFetch(`${baseUrl}/api/health`)
  assert.equal((await health.json()).imageMaxMb, 3)
  const rewrittenHealth = await realFetch(`${baseUrl}/api/index?__erp_path=health`)
  assert.equal((await rewrittenHealth.json()).imageMaxMb, 3)
  const unauthenticated = await realFetch(`${baseUrl}/api/products/1/image`)
  assert.equal(unauthenticated.status, 401)
})

test('private Storage images are uploaded, read, replaced and removed', async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const dataUrl = `data:image/png;base64,${png.toString('base64')}`
  const upload = () => realFetch(`${baseUrl}/api/products/1/image`, {
    method: 'POST', headers, body: JSON.stringify({ dataUrl }),
  })

  const first = await upload()
  assert.equal(first.status, 200)
  const { image_url: firstUrl } = await first.json()
  assert.match(firstUrl, /^\/api\/products\/1\/image\?v=/)
  const image = await realFetch(`${baseUrl}${firstUrl}`, { headers })
  assert.equal(image.status, 200)
  assert.equal(image.headers.get('content-type'), 'image/png')
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png)
  assert.equal(objects.size, 1)

  const replacement = await upload()
  assert.equal(replacement.status, 200)
  assert.equal(objects.size, 1)
  const removed = await realFetch(`${baseUrl}/api/products/1/image`, { method: 'DELETE', headers })
  assert.equal(removed.status, 200)
  assert.equal(objects.size, 0)
})

test('failed or oversized uploads do not change the stored image', async () => {
  failUpload = true
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  const upload = await realFetch(`${baseUrl}/api/products/1/image`, {
    method: 'POST', headers, body: JSON.stringify({ dataUrl: `data:image/png;base64,${png.toString('base64')}` }),
  })
  assert.equal(upload.status, 500)
  assert.equal(imageUrl, null)
  failUpload = false

  const large = Buffer.alloc(3 * 1024 * 1024 + 1)
  png.copy(large)
  const response = await realFetch(`${baseUrl}/api/products/1/image`, {
    method: 'POST', headers, body: JSON.stringify({ dataUrl: `data:image/png;base64,${large.toString('base64')}` }),
  })
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /3 MB/)
  assert.equal(imageUrl, null)

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  const missingConfig = await realFetch(`${baseUrl}/api/products/1/image`, {
    method: 'POST', headers, body: JSON.stringify({ dataUrl: `data:image/png;base64,${png.toString('base64')}` }),
  })
  process.env.SUPABASE_SERVICE_ROLE_KEY = key
  assert.equal(missingConfig.status, 503)
  assert.equal(imageUrl, null)
})

test('an image at the serverless size limit is accepted', async () => {
  const png = Buffer.alloc(3 * 1024 * 1024)
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png)
  const response = await realFetch(`${baseUrl}/api/products/1/image`, {
    method: 'POST', headers, body: JSON.stringify({ dataUrl: `data:image/png;base64,${png.toString('base64')}` }),
  })
  assert.equal(response.status, 200)
})
