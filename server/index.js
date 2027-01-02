import 'dotenv/config'
import express from 'express'
import pg from 'pg'
import { createClient } from '@supabase/supabase-js'
import { createHash, randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { adjustLocationStock, createLocationStocktake, LocationInventoryError, receiveLocationTransfer, transferLocationStock } from './location-inventory.js'

const { Pool } = pg
const scrypt = promisify(scryptCallback)
const app = express()
const invoiceNumberExpression = "lpad(sequence_number.value, 10, '0')"
const invoiceNumberSource = `next_invoice_number AS (
  UPDATE invoice_number_counter SET next_number = next_number + 1
  WHERE id = true AND next_number <= 9999999999
  RETURNING (next_number - 1)::text AS value
)`
const port = Number(process.env.PORT || 3001)
const host = process.env.HOST?.trim() || '127.0.0.1'
const currentDirectory = path.dirname(fileURLToPath(import.meta.url))
const productUploadDirectory = path.join(currentDirectory, 'uploads', 'products')
const purchaseDocumentUploadDirectory = path.join(currentDirectory, 'uploads', 'purchase-documents')
const isServerless = process.env.ERP_SERVERLESS === '1'
const imageMaxMb = isServerless ? 3 : 5
const imageStorage = process.env.PRODUCT_IMAGE_STORAGE || 'local'
const databaseUrl = process.env.DATABASE_URL?.trim()
const connectionUrl = databaseUrl ? new URL(databaseUrl) : null
connectionUrl?.searchParams.delete('sslmode')
const supabaseCa = databaseUrl?.includes('supabase')
  ? readFileSync(new URL('./certs/supabase-root.crt', import.meta.url), 'utf8')
  : undefined
const pool = databaseUrl
  ? new Pool({
      connectionString: connectionUrl.toString(),
      ssl: supabaseCa ? { ca: supabaseCa, rejectUnauthorized: true } : undefined,
      connectionTimeoutMillis: 5000,
      max: 10,
    })
  : null

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

async function transaction(work) {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch (rollbackError) {
      console.error('Database rollback failed:', rollbackError.message)
    }
    throw error
  } finally {
    client.release()
  }
}

function validId(value) {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0
}

function validDate(value) {
  if (value == null || value === '') return true
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function normalizeColorTemperature(value) {
  if (value == null || value === '') return null
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new HttpError(400, 'Въведете цветна температура като число или диапазон, например 2700-6500.')
  }
  const match = /^(\d{1,10})(?:\s*[-–—]\s*(\d{1,10}))?$/.exec(String(value).trim())
  if (!match || Number(match[1]) > 2147483647 ||
      (match[2] !== undefined && (Number(match[2]) > 2147483647 || Number(match[1]) > Number(match[2])))) {
    throw new HttpError(400, 'Въведете валидна цветна температура или нарастващ диапазон, например 2700-6500.')
  }
  return match[2] === undefined ? match[1] : `${match[1]}-${match[2]}`
}

function validLowStockThreshold(value) {
  return Number.isInteger(value) && value >= 0 && value <= 2147483647
}

function validDocumentDetails(details) {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return false
  const { supplier, recipient, tax_date, payment_method, bank_name, iban } = details
  const validText = (value, required = false) => typeof value === 'string' && value.length <= 300 && (!required || value.trim().length > 0)
  const validParty = (party, isSupplier) => party && typeof party === 'object' && !Array.isArray(party) &&
    validText(party.name, true) && validText(party.address, true) &&
    validText(party.eik, isSupplier) && validText(party.vat_number, isSupplier) && validText(party.contact)
  return validParty(supplier, true) && validParty(recipient, false) &&
    validDate(tax_date) && validText(payment_method) && validText(bank_name) && validText(iban)
}

function validImageUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null
    return url.toString()
  } catch {
    return null
  }
}

function publicImageUrl(productId, imageUrl) {
  return /^(upload|storage):/.test(imageUrl || '')
    ? `/api/products/${productId}/image?v=${encodeURIComponent(imageUrl.split(':')[1])}`
    : imageUrl
}

function productWithPublicImage(product) {
  return {
    ...product,
    image_url: publicImageUrl(product.id, product.image_url),
  }
}

function storageBucket() {
  const url = process.env.SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  const bucket = process.env.SUPABASE_STORAGE_BUCKET?.trim()
  if (!url || !key || !bucket) throw new HttpError(503, 'Хранилището за изображения не е конфигурирано.')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }).storage.from(bucket)
}

function uploadedImageExtension(buffer) {
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png'
  if (buffer.length >= 3 && buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return 'jpg'
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  return null
}

function parseProductImageDataUrl(dataUrl) {
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl || '')
  if (!match) throw new HttpError(400, 'Поддържат се само PNG, JPEG и WebP изображения.')
  const buffer = Buffer.from(match[1], 'base64')
  if (!buffer.length || buffer.length > imageMaxMb * 1024 * 1024 || buffer.toString('base64') !== match[1]) {
    throw new HttpError(400, `Размерът на изображението трябва да е до ${imageMaxMb} MB.`)
  }
  const extension = uploadedImageExtension(buffer)
  if (!extension) throw new HttpError(400, 'Файлът не е валидно PNG, JPEG или WebP изображение.')
  return { buffer, extension }
}

async function storeProductImage(dataUrl) {
  const { buffer, extension } = parseProductImageDataUrl(dataUrl)
  const fileName = `${randomUUID()}.${extension}`
  if (imageStorage === 'supabase') {
    const { error } = await storageBucket().upload(fileName, buffer, {
      contentType: extension === 'jpg' ? 'image/jpeg' : `image/${extension}`,
    })
    if (error) throw new Error(`Storage upload failed: ${error.message}`)
    return `storage:${fileName}`
  }
  if (imageStorage !== 'local' || isServerless) {
    throw new HttpError(503, 'Хранилището за изображения не е конфигурирано.')
  }
  await mkdir(productUploadDirectory, { recursive: true })
  await writeFile(path.join(productUploadDirectory, fileName), buffer, { flag: 'wx' })
  return `upload:${fileName}`
}

async function removeStoredProductImage(imageUrl) {
  const match = /^(upload|storage):([0-9a-f-]{36}\.(?:png|jpg|webp))$/.exec(imageUrl || '')
  if (!match) return
  try {
    if (match[1] === 'storage') {
      const { error } = await storageBucket().remove([match[2]])
      if (error) throw error
    } else {
      await unlink(path.join(productUploadDirectory, match[2]))
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Product image cleanup failed:', error.message)
  }
}

function parsePurchaseDocuments(documents) {
  if (documents == null) return []
  if (!Array.isArray(documents) || documents.length > 20) {
    throw new HttpError(400, 'Към една доставка могат да се прикачат до 20 снимки.')
  }
  let totalSize = 0
  return documents.map((document) => {
    if (!document || typeof document !== 'object' || typeof document.file_name !== 'string') {
      throw new HttpError(400, 'Проверете избраните снимки на документа.')
    }
    const fileName = document.file_name.split(/[\\/]/).pop()?.trim()
    if (!fileName || fileName.length > 255) throw new HttpError(400, 'Името на файла е невалидно.')
    const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(document.data_url || '')
    if (!match) throw new HttpError(400, 'Поддържат се само PNG, JPEG и WebP снимки.')
    const buffer = Buffer.from(match[2], 'base64')
    const extension = uploadedImageExtension(buffer)
    if (!buffer.length || buffer.length > 2 * 1024 * 1024 || buffer.toString('base64') !== match[2] ||
        !extension || (match[1] === 'jpeg' ? 'jpg' : match[1]) !== extension) {
      throw new HttpError(400, 'Всяка снимка трябва да е валидна и да е до 2 MB.')
    }
    totalSize += buffer.length
    if (totalSize > 3 * 1024 * 1024) throw new HttpError(400, 'Общият размер на снимките трябва да е до 3 MB.')
    return {
      buffer,
      fileName,
      extension,
      contentType: extension === 'jpg' ? 'image/jpeg' : `image/${extension}`,
    }
  })
}

async function storePurchaseDocument(document) {
  const fileName = `${randomUUID()}.${document.extension}`
  if (imageStorage === 'supabase') {
    const { error } = await storageBucket().upload(`purchase-documents/${fileName}`, document.buffer, {
      contentType: document.contentType,
    })
    if (error) throw new Error(`Purchase document upload failed: ${error.message}`)
    return fileName
  }
  if (imageStorage !== 'local' || isServerless) {
    throw new HttpError(503, 'Хранилището за документи към доставки не е конфигурирано.')
  }
  await mkdir(purchaseDocumentUploadDirectory, { recursive: true })
  await writeFile(path.join(purchaseDocumentUploadDirectory, fileName), document.buffer, { flag: 'wx' })
  return fileName
}

async function removeStoredPurchaseDocument(fileName) {
  if (!/^[0-9a-f-]{36}\.(?:png|jpg|webp)$/.test(fileName || '')) return
  try {
    if (imageStorage === 'supabase') {
      const { error } = await storageBucket().remove([`purchase-documents/${fileName}`])
      if (error) throw error
    } else {
      await unlink(path.join(purchaseDocumentUploadDirectory, fileName))
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.error('Purchase document cleanup failed:', error.message)
  }
}

function validOrderItems(items, priceField) {
  return Array.isArray(items) &&
    items.length > 0 &&
    items.length <= 100 &&
    items.every((item) =>
      item !== null && typeof item === 'object' &&
      validId(item.product_id) &&
      Number.isInteger(item.quantity) &&
      item.quantity > 0 &&
      Number.isFinite(item[priceField]) &&
      item[priceField] >= 0,
    )
}

function validPurchaseItems(items) {
  const maximumTotalCents = 999999999999
  return validOrderItems(items, 'unit_cost') &&
    items.every((item) =>
      item.quantity <= 1000000 &&
      item.unit_cost <= 9999999999.99 &&
      Math.abs(item.unit_cost * 100 - Math.round(item.unit_cost * 100)) <= 0.000001 &&
      Math.round(item.unit_cost * 100) <= Math.floor(maximumTotalCents / item.quantity),
    ) &&
    items.reduce((totalCents, item) => totalCents + Math.round(item.unit_cost * 100) * item.quantity, 0) <= maximumTotalCents
}

function databaseError(response, error, fallback) {
  if (error instanceof HttpError || error instanceof LocationInventoryError) return response.status(error.status).json({ error: error.message })
  if (error.code === '23503') return response.status(400).json({ error: 'Избраният клиент, доставчик или продукт не съществува.' })
  if (error.code === '23505') return response.status(409).json({ error: 'Записът вече съществува.' })
  console.error(`${fallback} failed:`, error.message)
  return response.status(500).json({ error: fallback })
}

function cookieToken(request) {
  const cookie = request.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith('mark_light_session='))
  return cookie ? decodeURIComponent(cookie.slice('mark_light_session='.length)) : null
}

function sessionCookie(response, token, maxAge) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : ''
  response.setHeader('Set-Cookie', `mark_light_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure}`)
}

function sessionTokenHash(token) {
  return createHash('sha256').update(token).digest('hex')
}

async function passwordHash(password) {
  const salt = randomBytes(16).toString('hex')
  const derived = await scrypt(password, salt, 64)
  return `${salt}:${derived.toString('hex')}`
}

async function passwordMatches(password, storedHash) {
  const [salt, saved] = storedHash.split(':')
  if (!salt || !saved) return false
  const derived = await scrypt(password, salt, 64)
  const savedBuffer = Buffer.from(saved, 'hex')
  return savedBuffer.length === derived.length && timingSafeEqual(savedBuffer, derived)
}

async function insertSession(client, userId) {
  const token = randomBytes(32).toString('hex')
  await client.query(
    `INSERT INTO erp_sessions (user_id, token_hash, expires_at)
     VALUES ($1, $2, now() + interval '8 hours')`,
    [userId, sessionTokenHash(token)],
  )
  return token
}

const rolePermissions = {
  admin: ['*'],
  manager: ['sales', 'invoices', 'customers', 'products', 'inventory', 'purchases', 'suppliers', 'finance', 'reports'],
  sales: ['sales', 'invoices', 'customers', 'products', 'reports'],
  warehouse: ['products', 'inventory', 'purchases', 'suppliers', 'reports'],
  finance: ['invoices', 'customers', 'products', 'suppliers', 'finance', 'reports'],
}

function permissionForPath(routePath) {
  const prefix = routePath.split('/')[1]
  const permissions = {
    'sales-orders': 'sales',
    'stock-movements': 'inventory',
    'stock-transfers': 'inventory',
    stocktakes: 'inventory',
    locations: 'products',
    'invoice-issuer': 'invoices',
    expenses: 'finance',
  }
  return permissions[prefix] || prefix
}

app.disable('x-powered-by')
app.use(express.json({ limit: '7mb' }))

app.get('/api/health', async (_request, response) => {
  if (!pool) return response.json({ configured: false, connected: false, imageMaxMb })
  try {
    await pool.query('SELECT 1')
    return response.json({ configured: true, connected: true, imageMaxMb })
  } catch (error) {
    console.error(`Database health check failed: ${error.code || error.name || 'unknown error'}`)
    return response.status(503).json({ configured: true, connected: false })
  }
})

app.get('/api/auth/status', async (request, response) => {
  if (!pool) return response.json({ configured: false, setupRequired: false, authenticated: false, user: null })
  try {
    const countResult = await pool.query('SELECT COUNT(*)::integer AS count FROM erp_users')
    if (!countResult.rows[0].count) return response.json({ configured: true, setupRequired: true, authenticated: false, user: null })
    const token = cookieToken(request)
    if (!token) return response.json({ configured: true, setupRequired: false, authenticated: false, user: null })
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.location_id,
              (SELECT id FROM locations WHERE is_central AND active) AS central_location_id
       FROM erp_sessions s JOIN erp_users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true`,
      [sessionTokenHash(token)],
    )
    return response.json({ configured: true, setupRequired: false, authenticated: result.rowCount > 0, user: result.rows[0] || null })
  } catch (error) {
    return databaseError(response, error, 'Проверката на потребителя не беше успешна.')
  }
})

app.post('/api/auth/setup', async (request, response) => {
  if (isServerless) return response.status(403).json({ error: 'Създайте администратора локално преди публикуване.' })
  const { name, email, password } = request.body ?? {}
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
      typeof password !== 'string' || password.length < 12 || password.length > 256) {
    return response.status(400).json({ error: 'Въведете име, валиден имейл и парола с поне 12 символа.' })
  }
  try {
    const hash = await passwordHash(password)
    const result = await transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(118829701)')
      const count = await client.query('SELECT COUNT(*)::integer AS count FROM erp_users')
      if (count.rows[0].count) throw new HttpError(409, 'Първоначалната настройка вече е завършена. Влезте с администраторския профил.')
      const created = await client.query(
        `INSERT INTO erp_users (name, email, password_hash, role)
         VALUES ($1, $2, $3, 'admin')
         RETURNING id, name, email, role`,
        [name.trim(), normalizedEmail, hash],
      )
      const token = await insertSession(client, created.rows[0].id)
      return { user: created.rows[0], token }
    })
    sessionCookie(response, result.token, 8 * 60 * 60)
    return response.status(201).json({ user: result.user })
  } catch (error) {
    return databaseError(response, error, 'Администраторският профил не беше създаден.')
  }
})

app.post('/api/auth/login', async (request, response) => {
  const { email, password } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (typeof email !== 'string' || typeof password !== 'string' || password.length > 256) {
    return response.status(400).json({ error: 'Въведете имейл и парола.' })
  }
  try {
    const result = await pool.query(
      'SELECT id, name, email, role, password_hash FROM erp_users WHERE lower(email) = $1 AND active = true',
      [email.trim().toLowerCase()],
    )
    const user = result.rows[0]
    if (!user || !(await passwordMatches(password, user.password_hash))) {
      return response.status(401).json({ error: 'Имейлът или паролата са невалидни.' })
    }
    const token = await transaction(async (client) => {
      await client.query('DELETE FROM erp_sessions WHERE expires_at <= now()')
      return insertSession(client, user.id)
    })
    sessionCookie(response, token, 8 * 60 * 60)
    return response.json({ user: { id: user.id, name: user.name, email: user.email, role: user.role } })
  } catch (error) {
    return databaseError(response, error, 'Входът не беше извършен.')
  }
})

app.post('/api/auth/logout', async (request, response) => {
  const token = cookieToken(request)
  if (pool && token) {
    try {
      await pool.query('DELETE FROM erp_sessions WHERE token_hash = $1', [sessionTokenHash(token)])
    } catch (error) {
      return databaseError(response, error, 'Изходът не беше извършен.')
    }
  }
  sessionCookie(response, '', 0)
  return response.json({ ok: true })
})

app.use('/api', async (request, response, next) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const token = cookieToken(request)
  if (!token) return response.status(401).json({ error: 'Необходимо е влизане в системата.' })
  try {
    const result = await pool.query(
      `SELECT u.id, u.name, u.email, u.role, u.location_id,
              (SELECT id FROM locations WHERE is_central AND active) AS central_location_id
       FROM erp_sessions s JOIN erp_users u ON u.id = s.user_id
       WHERE s.token_hash = $1 AND s.expires_at > now() AND u.active = true`,
      [sessionTokenHash(token)],
    )
    if (!result.rowCount) {
      sessionCookie(response, '', 0)
      return response.status(401).json({ error: 'Сесията е изтекла. Влезте отново.' })
    }
    const user = result.rows[0]
    const unrestricted = user.role === 'admin' || user.role === 'manager'
    const selectedLocation = request.get('X-ERP-Location')
    const locationId = selectedLocation || user.location_id || (unrestricted ? user.central_location_id : null)
    if (!validId(locationId) || (!unrestricted && Number(locationId) !== Number(user.location_id))) {
      return response.status(403).json({ error: 'Нямате право да работите в този обект.' })
    }
    const location = await pool.query('SELECT id FROM locations WHERE id = $1 AND active = true', [locationId])
    if (!location.rowCount) return response.status(403).json({ error: 'Работният обект не съществува или не е активен.' })
    const permission = permissionForPath(request.path)
    const allowed = rolePermissions[user.role]
    if (permission === 'users' && user.role !== 'admin') return response.status(403).json({ error: 'Само администратор може да управлява потребители.' })
    if (permission && (!allowed || (!allowed.includes('*') && !allowed.includes(permission)))) {
      return response.status(403).json({ error: 'Нямате права за този модул.' })
    }
    const readOnlyModules = {
      sales: ['products'],
      warehouse: ['products'],
      finance: ['customers', 'products', 'suppliers'],
    }
    const warehouseProductRegistration = user.role === 'warehouse' && permission === 'products' &&
      request.method === 'POST' && request.path === '/products'
    if (readOnlyModules[user.role]?.includes(permission) && request.method !== 'GET' && !warehouseProductRegistration) {
      return response.status(403).json({ error: 'Тази роля има само права за преглед в модула.' })
    }
    request.erpUser = user
    request.locationId = Number(locationId)
    request.locationScope = unrestricted ? null : Number(user.location_id)
    return next()
  } catch (error) {
    return databaseError(response, error, 'Проверката на достъпа не беше успешна.')
  }
})

app.get('/api/locations', async (_request, response) => {
  try {
    const result = await pool.query('SELECT id, name, is_central FROM locations WHERE active = true ORDER BY is_central DESC, name, id')
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Обектите не могат да бъдат заредени.')
  }
})

app.post('/api/locations', async (request, response) => {
  if (!['admin', 'manager'].includes(request.erpUser.role)) return response.status(403).json({ error: 'Само управител може да добавя обекти.' })
  const { name } = request.body ?? {}
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120) {
    return response.status(400).json({ error: 'Въведете име на обект между 2 и 120 символа.' })
  }
  try {
    const result = await pool.query(
      'INSERT INTO locations (code, name) VALUES ($1, $2) RETURNING id, name, is_central',
      [`location-${randomUUID()}`, name.trim()],
    )
    return response.status(201).json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Обектът не беше създаден.')
  }
})

app.post('/api/stock-transfers', async (request, response) => {
  const { product_id, destination_id, quantity } = request.body ?? {}
  try {
    const transfer = await transaction((client) => transferLocationStock(client, {
      actor: request.erpUser, productId: product_id, sourceId: request.locationId, destinationId: destination_id, quantity,
    }))
    return response.status(201).json(transfer)
  } catch (error) {
    return databaseError(response, error, 'Трансферът не беше записан.')
  }
})

app.post('/api/stock-transfers/:id/receive', async (request, response) => {
  try {
    const transfer = await transaction((client) => receiveLocationTransfer(client, {
      actor: request.erpUser, transferId: request.params.id, locationId: request.locationId,
    }))
    return response.json(transfer)
  } catch (error) {
    return databaseError(response, error, 'Трансферът не беше приет.')
  }
})

app.get('/api/stock-transfers', async (request, response) => {
  try {
    const result = await pool.query(
      `SELECT t.id, t.product_id, p.name AS product_name, p.sku, t.quantity,
              t.source_location_id, source.name AS source_location_name,
              t.destination_location_id, destination.name AS destination_location_name,
              t.created_at::text, t.status, t.received_at::text
       FROM stock_transfers t
       JOIN products p ON p.id = t.product_id
       JOIN locations source ON source.id = t.source_location_id
       JOIN locations destination ON destination.id = t.destination_location_id
       WHERE $1::bigint IS NULL OR t.source_location_id = $1 OR t.destination_location_id = $1
       ORDER BY t.created_at DESC, t.id DESC`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Трансферите не могат да бъдат заредени.')
  }
})

app.get('/api/users', async (_request, response) => {
  try {
    const result = await pool.query(
      'SELECT id, name, email, role, location_id, active, created_at::text FROM erp_users ORDER BY created_at',
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Потребителите не могат да бъдат заредени.')
  }
})

app.post('/api/users', async (request, response) => {
  const { name, email, password, role, location_id } = request.body ?? {}
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 120 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
      typeof password !== 'string' || password.length < 12 || password.length > 256 ||
      !Object.hasOwn(rolePermissions, role) || role === 'admin' ||
      (role !== 'manager' && !validId(location_id))) {
    return response.status(400).json({ error: 'Проверете името, имейла, паролата, ролята и работния обект.' })
  }
  try {
    const hash = await passwordHash(password)
    const result = await pool.query(
      `INSERT INTO erp_users (name, email, password_hash, role, location_id)
       SELECT $1, $2, $3, $4, $5
       WHERE $5::bigint IS NULL OR EXISTS (SELECT 1 FROM locations WHERE id = $5 AND active)
       RETURNING id, name, email, role, location_id, active, created_at::text`,
      [name.trim(), normalizedEmail, hash, role, role === 'manager' ? null : location_id],
    )
    if (!result.rowCount) return response.status(400).json({ error: 'Избраният обект не съществува или не е активен.' })
    return response.status(201).json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Потребителят не беше създаден.')
  }
})

app.put('/api/users/:id/location', async (request, response) => {
  const { location_id } = request.body ?? {}
  if (!validId(request.params.id) || !validId(location_id)) return response.status(400).json({ error: 'Изберете потребител и обект.' })
  try {
    const result = await pool.query(
      `UPDATE erp_users SET location_id = $1, updated_at = now()
       WHERE id = $2 AND role NOT IN ('admin', 'manager')
       AND EXISTS (SELECT 1 FROM locations WHERE id = $1 AND active)
       RETURNING id, location_id`,
      [location_id, request.params.id],
    )
    if (!result.rowCount) return response.status(404).json({ error: 'Потребителят или активният обект не съществува.' })
    return response.json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Обектът на потребителя не беше променен.')
  }
})

app.get('/api/products', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const search = request.query.q
  const code = request.query.code
  if (search !== undefined && (typeof search !== 'string' || search.length > 100)) {
    return response.status(400).json({ error: 'Търсенето трябва да е до 100 символа.' })
  }
  if (code !== undefined && (typeof code !== 'string' || !code.trim() || code.length > 2048)) {
    return response.status(400).json({ error: 'Въведеният код е невалиден или твърде дълъг.' })
  }
  try {
    const term = search?.trim()
    const fields = `id, name, sku, category, stock, low_stock_threshold, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url,
      COALESCE((SELECT json_agg(json_build_object('id', l.id, 'name', l.name, 'stock', COALESCE(ls.quantity, 0)) ORDER BY l.is_central DESC, l.name)
        FROM locations l LEFT JOIN location_stock ls ON ls.location_id = l.id AND ls.product_id = products.id WHERE l.active), '[]'::json) AS locations`
    const result = code !== undefined
      ? await pool.query(`SELECT ${fields} FROM products
          WHERE lower(barcode) = lower($1) OR lower(sku) = lower($1)
          ORDER BY (lower(barcode) = lower($1)) DESC, name, id LIMIT 50`, [code.trim()])
      : term
        ? await pool.query(`SELECT ${fields} FROM products WHERE strpos(lower(name), lower($1)) > 0 OR strpos(lower(sku), lower($1)) > 0 OR strpos(lower(COALESCE(barcode, '')), lower($1)) > 0 ORDER BY name, id LIMIT 50`, [term])
      : await pool.query(`SELECT ${fields} FROM products ORDER BY created_at DESC LIMIT 500`)
    return response.json(result.rows.map(productWithPublicImage))
  } catch (error) {
    console.error('Products query failed:', error.message)
    return response.status(500).json({ error: 'Продуктите не могат да бъдат заредени.' })
  }
})

app.post('/api/products', async (request, response) => {
  const { name, sku, category, stock, low_stock_threshold, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url, image_data_url } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (barcode != null && (typeof barcode !== 'string' || barcode.length > 2048)) {
    return response.status(400).json({ error: 'Баркодът трябва да е текст до 2048 символа.' })
  }
  if (!name?.trim() || (sku != null && typeof sku !== 'string') || !category?.trim() || !Number.isInteger(stock) || stock < 0 || !Number.isFinite(price) || price < 0) {
    return response.status(400).json({ error: 'Попълнете коректно всички задължителни полета.' })
  }
  if (request.erpUser.role === 'warehouse' && stock !== 0) {
    return response.status(403).json({ error: 'Складският служител регистрира нов продукт без начална наличност. Количеството се добавя при приемане на доставката.' })
  }
  if ((wattage != null && (!Number.isFinite(wattage) || wattage < 0)) ||
      (warranty_months != null && (!Number.isInteger(warranty_months) || warranty_months < 0))) {
    return response.status(400).json({ error: 'Техническите характеристики трябва да са неотрицателни числа.' })
  }
  const normalizedImageUrl = !image_data_url && image_url ? validImageUrl(image_url) : null
  if (!image_data_url && image_url && !normalizedImageUrl) return response.status(400).json({ error: 'Изображението трябва да е от валиден HTTPS адрес.' })
  let uploadedImageUrl = null
  try {
    const threshold = low_stock_threshold === undefined ? 5 : low_stock_threshold
    if (!validLowStockThreshold(threshold)) throw new HttpError(400, 'Прагът за ниска наличност трябва да е неотрицателно цяло число.')
    const temperature = normalizeColorTemperature(color_temperature)
    if (image_data_url) uploadedImageUrl = await storeProductImage(image_data_url)
    const product = await transaction(async (client) => {
      const manualSku = sku?.trim()
      let result
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const productSku = manualSku || `ML-${randomUUID().replaceAll('-', '').slice(0, 16).toUpperCase()}`
        result = await client.query(
          `INSERT INTO products (name, sku, category, stock, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url, low_stock_threshold)
           VALUES ($1, $2, $3, $4, $5, NULLIF($6, ''), $7, NULLIF($8, ''), $9, NULLIF($10, ''), $11, $12, $13)
           ON CONFLICT (sku) DO NOTHING
           RETURNING id, name, sku, category, stock, low_stock_threshold, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url`,
          [name.trim(), productSku, category.trim(), 0, price, barcode?.trim() || '', wattage ?? null, voltage?.trim() || '', temperature, color?.trim() || '', warranty_months ?? null, uploadedImageUrl || normalizedImageUrl, threshold],
        )
        if (result.rowCount) break
        if (manualSku) throw new HttpError(409, 'Вече съществува продукт с този SKU код.')
      }
      if (!result?.rowCount) throw new HttpError(500, 'Не беше възможно генериране на уникален продуктов код. Опитайте отново.')
      if (stock > 0) {
        await adjustLocationStock(client, { actor: request.erpUser, productId: result.rows[0].id, locationId: request.locationId, change: stock, reason: 'Начална наличност', reference: 'Създаване на продукт' })
      }
      return { ...result.rows[0], stock }
    })
    return response.status(201).json(productWithPublicImage(product))
  } catch (error) {
    if (uploadedImageUrl) await removeStoredProductImage(uploadedImageUrl)
    if (error.code === '23505') return response.status(409).json({ error: error.constraint?.includes('barcode') ? 'Вече съществува продукт с този баркод.' : 'Вече съществува продукт с този SKU код.' })
    return databaseError(response, error, 'Продуктът не беше записан.')
  }
})

app.put('/api/products/:id', async (request, response) => {
  const productId = Number(request.params.id)
  const { name, sku, category, low_stock_threshold, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url, image_data_url, remove_image } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (barcode != null && (typeof barcode !== 'string' || barcode.length > 2048)) {
    return response.status(400).json({ error: 'Баркодът трябва да е текст до 2048 символа.' })
  }
  if (!validId(productId) || !name?.trim() || !sku?.trim() || !category?.trim() || !Number.isFinite(price) || price < 0) {
    return response.status(400).json({ error: 'Попълнете коректно задължителните полета на продукта.' })
  }
  if ((wattage != null && (!Number.isFinite(wattage) || wattage < 0)) ||
      (warranty_months != null && (!Number.isInteger(warranty_months) || warranty_months < 0))) {
    return response.status(400).json({ error: 'Техническите характеристики трябва да са неотрицателни числа.' })
  }
  const normalizedImageUrl = !image_data_url && !remove_image && image_url ? validImageUrl(image_url) : undefined
  if (!image_data_url && !remove_image && image_url && !normalizedImageUrl) return response.status(400).json({ error: 'Изображението трябва да е от валиден HTTPS адрес.' })
  const changeImage = Boolean(image_data_url || remove_image || image_url)
  let uploadedImageUrl = null
  try {
    if (low_stock_threshold !== undefined && !validLowStockThreshold(low_stock_threshold)) {
      throw new HttpError(400, 'Прагът за ниска наличност трябва да е неотрицателно цяло число.')
    }
    const temperature = normalizeColorTemperature(color_temperature)
    if (image_data_url) uploadedImageUrl = await storeProductImage(image_data_url)
    const newImageUrl = uploadedImageUrl || (remove_image ? null : normalizedImageUrl)
    const updated = await transaction(async (client) => {
      const current = await client.query('SELECT image_url FROM products WHERE id = $1 FOR UPDATE', [productId])
      if (!current.rowCount) throw new HttpError(404, 'Продуктът не съществува.')
      const result = await client.query(
        `UPDATE products
         SET name = $1, sku = $2, category = $3, price = $4, barcode = NULLIF($5, ''),
             wattage = $6, voltage = NULLIF($7, ''), color_temperature = $8, color = NULLIF($9, ''),
             warranty_months = $10, image_url = CASE WHEN $11 THEN $12 ELSE image_url END,
             low_stock_threshold = COALESCE($14, low_stock_threshold), updated_at = now()
         WHERE id = $13
         RETURNING id, name, sku, category, stock, low_stock_threshold, price, barcode, wattage, voltage, color_temperature, color, warranty_months, image_url`,
        [name.trim(), sku.trim(), category.trim(), price, barcode?.trim() || '', wattage ?? null, voltage?.trim() || '', temperature, color?.trim() || '', warranty_months ?? null, changeImage, newImageUrl, productId, low_stock_threshold ?? null],
      )
      return { product: result.rows[0], previousImage: current.rows[0].image_url }
    })
    if (changeImage) await removeStoredProductImage(updated.previousImage)
    return response.json(productWithPublicImage(updated.product))
  } catch (error) {
    if (uploadedImageUrl) await removeStoredProductImage(uploadedImageUrl)
    if (error instanceof HttpError) return databaseError(response, error, 'Промените по продукта не бяха записани.')
    if (error.code === '23505') return response.status(409).json({ error: error.constraint?.includes('barcode') ? 'Вече съществува продукт с този баркод.' : 'Вече съществува продукт с този SKU код.' })
    return databaseError(response, error, 'Промените по продукта не бяха записани.')
  }
})

app.post('/api/products/:id/image', async (request, response) => {
  const productId = Number(request.params.id)
  const { dataUrl } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(productId) || typeof dataUrl !== 'string') return response.status(400).json({ error: 'Изберете валиден файл с изображение.' })
  let uploadedImageUrl = null
  try {
    uploadedImageUrl = await storeProductImage(dataUrl)
    const previousImage = await transaction(async (client) => {
      const current = await client.query('SELECT image_url FROM products WHERE id = $1 FOR UPDATE', [productId])
      if (!current.rowCount) throw new HttpError(404, 'Продуктът не съществува.')
      await client.query('UPDATE products SET image_url = $1, updated_at = now() WHERE id = $2', [uploadedImageUrl, productId])
      return current.rows[0].image_url
    })
    await removeStoredProductImage(previousImage)
    return response.json({ image_url: publicImageUrl(productId, uploadedImageUrl) })
  } catch (error) {
    if (uploadedImageUrl) await removeStoredProductImage(uploadedImageUrl)
    return databaseError(response, error, 'Изображението не беше запазено.')
  }
})

app.put('/api/products/:id/image-url', async (request, response) => {
  const productId = Number(request.params.id)
  const normalizedUrl = validImageUrl(request.body?.url)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(productId) || !normalizedUrl) return response.status(400).json({ error: 'Въведете валиден HTTPS адрес на изображение.' })
  try {
    const updated = await transaction(async (client) => {
      const current = await client.query('SELECT image_url FROM products WHERE id = $1 FOR UPDATE', [productId])
      if (!current.rowCount) throw new HttpError(404, 'Продуктът не съществува.')
      await client.query('UPDATE products SET image_url = $1, updated_at = now() WHERE id = $2', [normalizedUrl, productId])
      return current.rows[0].image_url
    })
    await removeStoredProductImage(updated)
    return response.json({ image_url: normalizedUrl })
  } catch (error) {
    return databaseError(response, error, 'Адресът на изображението не беше записан.')
  }
})

app.delete('/api/products/:id/image', async (request, response) => {
  const productId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(productId)) return response.status(400).json({ error: 'Невалиден продукт.' })
  try {
    const previousImage = await transaction(async (client) => {
      const result = await client.query('SELECT image_url FROM products WHERE id = $1 FOR UPDATE', [productId])
      if (!result.rowCount) throw new HttpError(404, 'Продуктът не съществува.')
      await client.query('UPDATE products SET image_url = NULL, updated_at = now() WHERE id = $1', [productId])
      return result.rows[0].image_url
    })
    await removeStoredProductImage(previousImage)
    return response.json({ image_url: null })
  } catch (error) {
    return databaseError(response, error, 'Изображението не беше премахнато.')
  }
})

app.get('/api/products/:id/image', async (request, response) => {
  const productId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(productId)) return response.status(400).json({ error: 'Невалиден продукт.' })
  try {
    const result = await pool.query('SELECT image_url FROM products WHERE id = $1', [productId])
    if (!result.rowCount || !result.rows[0].image_url) return response.status(404).json({ error: 'Изображението не е намерено.' })
    const imageUrl = result.rows[0].image_url
    const match = /^(upload|storage):([0-9a-f-]{36}\.(png|jpg|webp))$/.exec(imageUrl)
    if (!match) {
      const externalUrl = validImageUrl(imageUrl)
      if (!externalUrl) return response.status(404).json({ error: 'Изображението не е намерено.' })
      return response.redirect(302, externalUrl)
    }
    let image
    if (match[1] === 'storage') {
      const { data, error } = await storageBucket().download(match[2])
      if (error) {
        if (error.statusCode === '404' || error.status === 404) return response.status(404).json({ error: 'Файлът с изображението липсва в хранилището.' })
        throw error
      }
      image = Buffer.from(await data.arrayBuffer())
    } else {
      image = await readFile(path.join(productUploadDirectory, match[2]))
    }
    response.set('Content-Type', match[3] === 'jpg' ? 'image/jpeg' : `image/${match[3]}`)
    response.set('Cache-Control', 'private, max-age=3600')
    response.set('X-Content-Type-Options', 'nosniff')
    return response.send(image)
  } catch (error) {
    if (error.code === 'ENOENT') return response.status(404).json({ error: 'Файлът с изображението липсва на сървъра.' })
    return databaseError(response, error, 'Изображението не може да бъде заредено.')
  }
})

app.get('/api/customers', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT c.id, c.name, c.company, c.email, c.phone, c.address, c.eik, c.vat_number, c.mol,
        COALESCE(SUM(p.total_paid), 0)::numeric AS total_spent
       FROM customers c
       LEFT JOIN invoices i ON i.customer_id = c.id AND ($1::bigint IS NULL OR i.location_id = $1)
       LEFT JOIN (SELECT invoice_id, SUM(amount) AS total_paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
       GROUP BY c.id ORDER BY c.created_at DESC LIMIT 500`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    console.error('Customers query failed:', error.message)
    return response.status(500).json({ error: 'Клиентите не могат да бъдат заредени.' })
  }
})

function customerFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const keys = ['name', 'company', 'email', 'phone', 'address', 'eik', 'vat_number', 'mol']
  if (keys.some((key) => body[key] != null && (typeof body[key] !== 'string' || body[key].length > 300))) return null
  const fields = Object.fromEntries(keys.map((key) => [key, body[key]?.trim() || '']))
  if (!fields.company || (fields.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email))) return null
  return [fields.name, fields.company, fields.email || null, fields.phone || null, fields.address || null, fields.eik || null, fields.vat_number || null, fields.mol || null]
}

app.post('/api/customers', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const values = customerFields(request.body)
  if (!values) return response.status(400).json({ error: 'Въведете фирма и проверете данните и имейла.' })
  try {
    const result = await pool.query(
      'INSERT INTO customers (name, company, email, phone, address, eik, vat_number, mol) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, name, company, email, phone, address, eik, vat_number, mol, 0::numeric AS total_spent',
      values,
    )
    return response.status(201).json(result.rows[0])
  } catch (error) {
    if (error.code === '23505') return response.status(409).json({ error: 'Вече съществува клиент с този имейл.' })
    console.error('Customer insert failed:', error.message)
    return response.status(500).json({ error: 'Клиентът не беше записан.' })
  }
})

app.put('/api/customers/:id', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const values = customerFields(request.body)
  if (!validId(request.params.id) || !values) return response.status(400).json({ error: 'Въведете фирма и проверете данните и имейла.' })
  try {
    const result = await pool.query(
      'UPDATE customers SET name = $1, company = $2, email = $3, phone = $4, address = $5, eik = $6, vat_number = $7, mol = $8, updated_at = now() WHERE id = $9 RETURNING id, name, company, email, phone, address, eik, vat_number, mol',
      [...values, request.params.id],
    )
    if (!result.rowCount) return response.status(404).json({ error: 'Клиентът не съществува.' })
    return response.json(result.rows[0])
  } catch (error) {
    if (error.code === '23505') return response.status(409).json({ error: 'Вече съществува клиент с този имейл.' })
    return databaseError(response, error, 'Клиентът не беше записан.')
  }
})

app.get('/api/invoices', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT i.id, i.invoice_number AS number, i.customer_name, i.issue_date::text, i.due_date::text, i.total, i.status, i.vat_rate,
              COALESCE(p.total_paid, 0) AS paid_total,
              GREATEST(i.total - COALESCE(p.total_paid, 0), 0) AS balance_due, i.location_id, l.name AS location_name
       FROM invoices i
       LEFT JOIN (SELECT invoice_id, SUM(amount) AS total_paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
       LEFT JOIN locations l ON l.id = i.location_id
       WHERE ($1::bigint IS NULL OR i.location_id = $1)
       ORDER BY i.issue_date DESC, i.created_at DESC LIMIT 500`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    console.error('Invoices query failed:', error.message)
    return response.status(500).json({ error: 'Фактурите не могат да бъдат заредени.' })
  }
})

app.get('/api/invoices/:id', async (request, response) => {
  const invoiceId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(invoiceId)) return response.status(400).json({ error: 'Невалиден номер на фактура.' })
  try {
    const result = await pool.query(
      `SELECT i.id, i.invoice_number AS number, i.customer_name, i.issue_date::text, i.due_date::text,
              i.total, i.status, i.vat_rate, i.document_details,
              COALESCE(p.total_paid, 0) AS paid_total,
              GREATEST(i.total - COALESCE(p.total_paid, 0), 0) AS balance_due,
              COALESCE((SELECT json_agg(json_build_object(
                'id', ii.id, 'product_id', ii.product_id, 'description', ii.description,
                'quantity', ii.quantity, 'unit_price', ii.unit_price, 'line_total', ii.line_total
              ) ORDER BY ii.id) FROM invoice_items ii WHERE ii.invoice_id = i.id), '[]'::json) AS items
       FROM invoices i
       LEFT JOIN (SELECT invoice_id, SUM(amount) AS total_paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
       WHERE i.id = $1 AND ($2::bigint IS NULL OR i.location_id = $2)`,
      [invoiceId, request.locationScope],
    )
    if (!result.rowCount) return response.status(404).json({ error: 'Фактурата не съществува.' })
    return response.json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Фактурата не може да бъде заредена.')
  }
})

app.get('/api/invoice-issuer', async (_request, response) => {
  try {
    const result = await pool.query(
      `SELECT document_details->'supplier' AS supplier, document_details->>'bank_name' AS bank_name,
              document_details->>'iban' AS iban
       FROM invoices WHERE document_details->'supplier' IS NOT NULL
       ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    return response.json(result.rows[0] || null)
  } catch (error) {
    return databaseError(response, error, 'Фирмените данни не могат да бъдат заредени.')
  }
})

app.put('/api/invoices/:id/document-details', async (request, response) => {
  const invoiceId = Number(request.params.id)
  const { document_details } = request.body ?? {}
  if (!validId(invoiceId) || !validDocumentDetails(document_details)) {
    return response.status(400).json({ error: 'Попълнете валидни данни за доставчика и получателя.' })
  }
  try {
    const snapshot = { ...document_details, completed_later: true }
    const result = await pool.query(
      'UPDATE invoices SET document_details = $1::jsonb WHERE id = $2 AND document_details IS NULL AND ($3::bigint IS NULL OR location_id = $3) RETURNING document_details',
      [JSON.stringify(snapshot), invoiceId, request.locationScope],
    )
    if (!result.rowCount) return response.status(409).json({ error: 'Фактурата не съществува или данните вече са записани. Презаредете документа.' })
    return response.json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Данните на фактурата не бяха записани.')
  }
})

app.post('/api/invoices', async (request, response) => {
  const { customer_id, due_date, items, document_details } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(customer_id) || !validDate(due_date) || !validDocumentDetails(document_details) || !validOrderItems(items, 'unit_price') ||
      items.some((item) => item.quantity > 1000000 || item.unit_price > 9999999999.99 ||
        Math.abs(item.unit_price * 100 - Math.round(item.unit_price * 100)) > 0.000001)) {
    return response.status(400).json({ error: 'Попълнете данните за доставчика и получателя, изберете клиент и въведете валидни количества и цени.' })
  }
  try {
    const invoice = await transaction(async (client) => {
      const customer = await client.query('SELECT name, company FROM customers WHERE id = $1', [customer_id])
      if (!customer.rowCount) throw new HttpError(404, 'Клиентът не съществува.')
      const created = await client.query(
        `WITH ${invoiceNumberSource}
         INSERT INTO invoices (invoice_number, customer_id, customer_name, total, status, due_date, vat_rate, document_details, location_id)
         SELECT ${invoiceNumberExpression}, $1, $2, 0, 'pending', $3, 20, $4::jsonb, $5
         FROM next_invoice_number sequence_number
         RETURNING id, invoice_number AS number, customer_name, issue_date::text, due_date::text, status, vat_rate, document_details`,
        [customer_id, customer.rows[0].company || customer.rows[0].name, due_date || null, JSON.stringify(document_details), request.locationId],
      )
      if (!created.rowCount) throw new HttpError(409, 'Поредицата от десетцифрени номера на фактури е изчерпана.')
      for (const item of items) {
        const inserted = await client.query(
          `INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price)
           SELECT $1, p.id, p.name, $3, $4 FROM products p WHERE p.id = $2 RETURNING id`,
          [created.rows[0].id, item.product_id, item.quantity, item.unit_price],
        )
        if (!inserted.rowCount) throw new HttpError(404, 'Избран продукт не съществува.')
      }
      const updated = await client.query(
        `UPDATE invoices SET total = (SELECT COALESCE(SUM(line_total), 0) FROM invoice_items WHERE invoice_id = $1)
         WHERE id = $1 RETURNING total`,
        [created.rows[0].id],
      )
      if (Number(updated.rows[0].total) <= 0) throw new HttpError(400, 'Общата сума трябва да е положителна.')
      return { ...created.rows[0], total: updated.rows[0].total, paid_total: 0, balance_due: updated.rows[0].total }
    })
    return response.status(201).json(invoice)
  } catch (error) {
    if (error.code === '22003') return response.status(400).json({ error: 'Сумата или количеството е твърде голямо.' })
    return databaseError(response, error, 'Фактурата не беше записана.')
  }
})

app.get('/api/suppliers', async (_request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT id, name, company_name, email, phone, vat_number, address, created_at::text
       FROM suppliers ORDER BY created_at DESC LIMIT 500`,
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Доставчиците не могат да бъдат заредени.')
  }
})

function supplierFields(body) {
  const { name, company_name, email, phone, vat_number, address } = body ?? {}
  const optional = [company_name, email, phone, vat_number, address]
  if (typeof name !== 'string' || !name.trim() ||
      optional.some((value) => value != null && typeof value !== 'string')) {
    throw new HttpError(400, 'Въведете име на доставчик и проверете останалите данни.')
  }
  return {
    name: name.trim(),
    company_name: company_name?.trim() || '',
    email: email?.trim() || '',
    phone: phone?.trim() || '',
    vat_number: vat_number?.trim() || '',
    address: address?.trim() || '',
  }
}

app.post('/api/suppliers', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const fields = supplierFields(request.body)
    const result = await pool.query(
      `INSERT INTO suppliers (name, company_name, email, phone, vat_number, address)
       VALUES ($1, NULLIF($2, ''), NULLIF($3, ''), NULLIF($4, ''), NULLIF($5, ''), NULLIF($6, ''))
       RETURNING id, name, company_name, email, phone, vat_number, address, created_at::text`,
      [fields.name, fields.company_name, fields.email, fields.phone, fields.vat_number, fields.address],
    )
    return response.status(201).json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Доставчикът не беше записан.')
  }
})

app.put('/api/suppliers/:id', async (request, response) => {
  const supplierId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(supplierId)) return response.status(400).json({ error: 'Невалиден доставчик.' })
  try {
    const fields = supplierFields(request.body)
    const result = await pool.query(
      `UPDATE suppliers
       SET name = $2, company_name = NULLIF($3, ''), email = NULLIF($4, ''),
           phone = NULLIF($5, ''), vat_number = NULLIF($6, ''), address = NULLIF($7, ''), updated_at = now()
       WHERE id = $1
       RETURNING id, name, company_name, email, phone, vat_number, address, created_at::text`,
      [supplierId, fields.name, fields.company_name, fields.email, fields.phone, fields.vat_number, fields.address],
    )
    if (!result.rowCount) throw new HttpError(404, 'Доставчикът не съществува.')
    return response.json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Промените по доставчика не бяха записани.')
  }
})

app.delete('/api/suppliers/:id', async (request, response) => {
  const supplierId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(supplierId)) return response.status(400).json({ error: 'Невалиден доставчик.' })
  try {
    await transaction(async (client) => {
      const supplier = await client.query('SELECT id FROM suppliers WHERE id = $1 FOR UPDATE', [supplierId])
      if (!supplier.rowCount) throw new HttpError(404, 'Доставчикът не съществува.')
      const purchases = await client.query('SELECT EXISTS (SELECT 1 FROM purchase_orders WHERE supplier_id = $1) AS used', [supplierId])
      if (purchases.rows[0].used) {
        throw new HttpError(409, 'Доставчикът е свързан с документи за доставка и не може да бъде изтрит. Можете да редактирате данните му.')
      }
      await client.query('DELETE FROM suppliers WHERE id = $1', [supplierId])
    })
    return response.json({ id: supplierId })
  } catch (error) {
    return databaseError(response, error, 'Доставчикът не беше изтрит.')
  }
})

app.get('/api/stock-movements', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT m.id, m.product_id, p.name AS product_name, p.sku, p.barcode, m.quantity_change, m.reason, m.reference, m.created_at::text,
              l.name AS location_name
             , p.image_url
       FROM stock_movements m JOIN products p ON p.id = m.product_id
       LEFT JOIN locations l ON l.id = m.location_id
       WHERE ($1::bigint IS NULL OR m.location_id = $1)
       ORDER BY m.created_at DESC LIMIT 500`,
      [request.locationScope],
    )
    return response.json(result.rows.map((movement) => ({
      ...movement,
      image_url: publicImageUrl(movement.product_id, movement.image_url),
    })))
  } catch (error) {
    return databaseError(response, error, 'Складовите движения не могат да бъдат заредени.')
  }
})

app.post('/api/stock-movements', async (request, response) => {
  const { product_id, quantity_change, reason, reference } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(product_id) || !Number.isInteger(quantity_change) || quantity_change === 0 || !reason?.trim()) {
    return response.status(400).json({ error: 'Изберете продукт и въведете ненулево цяло количество и основание.' })
  }
  try {
    const movement = await transaction((client) => adjustLocationStock(client, {
      actor: request.erpUser, productId: product_id, locationId: request.locationId,
      change: quantity_change, reason, reference: reference?.trim() || '',
    }))
    return response.status(201).json(movement)
  } catch (error) {
    return databaseError(response, error, 'Складовото движение не беше записано.')
  }
})

app.get('/api/stocktakes', async (request, response) => {
  try {
    const result = await pool.query(
      `SELECT st.id, st.location_id, l.name AS location_name, st.created_by, u.name AS created_by_name, st.created_at::text,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'product_id', si.product_id, 'product_name', p.name, 'sku', p.sku,
                  'system_quantity', si.system_quantity, 'counted_quantity', si.counted_quantity, 'difference', si.difference
                ) ORDER BY p.name, p.id)
                FROM stocktake_items si JOIN products p ON p.id = si.product_id
                WHERE si.stocktake_id = st.id
              ), '[]'::json) AS items
       FROM stocktakes st JOIN locations l ON l.id = st.location_id JOIN erp_users u ON u.id = st.created_by
       WHERE ($1::bigint IS NULL OR st.location_id = $1)
       ORDER BY st.created_at DESC, st.id DESC LIMIT 100`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Инвентаризациите не могат да бъдат заредени.')
  }
})

app.post('/api/stocktakes', async (request, response) => {
  try {
    const stocktake = await transaction((client) => createLocationStocktake(client, {
      actor: request.erpUser,
      locationId: request.locationId,
      items: request.body?.items,
    }))
    return response.status(201).json(stocktake)
  } catch (error) {
    return databaseError(response, error, 'Инвентаризацията не беше записана.')
  }
})

app.get('/api/purchases', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT po.id, po.order_number AS number, po.supplier_id, s.name AS supplier_name, s.company_name AS supplier_company_name, po.status,
              po.order_date::text, po.expected_date::text, po.received_at::text, po.total, po.notes, po.location_id, l.name AS location_name,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'product_id', poi.product_id, 'product_name', p.name, 'sku', p.sku,
                  'quantity', poi.quantity, 'unit_cost', poi.unit_cost, 'line_total', poi.line_total
                ) ORDER BY poi.id)
                FROM purchase_order_items poi JOIN products p ON p.id = poi.product_id
                WHERE poi.purchase_order_id = po.id
              ), '[]'::json) AS items,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'id', pod.id, 'file_name', pod.file_name, 'content_type', pod.content_type,
                  'url', '/api/purchases/' || po.id || '/documents/' || pod.id,
                  'created_at', pod.created_at::text
                ) ORDER BY pod.created_at, pod.id)
                FROM purchase_order_documents pod
                WHERE pod.purchase_order_id = po.id
              ), '[]'::json) AS documents
       FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id
       LEFT JOIN locations l ON l.id = po.location_id
       WHERE ($1::bigint IS NULL OR po.location_id = $1)
       ORDER BY po.order_date DESC, po.created_at DESC LIMIT 500`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Доставките не могат да бъдат заредени.')
  }
})

app.post('/api/purchases', async (request, response) => {
  const { supplier_id, expected_date, notes, items, documents } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(supplier_id) || !validDate(expected_date) ||
      (notes != null && (typeof notes !== 'string' || notes.length > 3000)) || !validPurchaseItems(items)) {
    return response.status(400).json({ error: 'Изберете доставчик и добавете поне един продукт с валидно количество и цена.' })
  }
  const uploadedDocuments = []
  try {
    for (const document of parsePurchaseDocuments(documents)) {
      uploadedDocuments.push({
        fileName: document.fileName,
        contentType: document.contentType,
        storageKey: await storePurchaseDocument(document),
      })
    }
    const order = await transaction(async (client) => {
      const created = await client.query(
        `INSERT INTO purchase_orders (order_number, supplier_id, expected_date, notes, location_id)
         SELECT 'PO-' || to_char(CURRENT_DATE, 'YYYY') || '-' || lpad(sequence_number.value, greatest(5, length(sequence_number.value)), '0'), $1, $2, NULLIF($3, ''), $4
         FROM (SELECT nextval('purchase_order_number_seq')::text AS value) sequence_number
         RETURNING id, order_number AS number, supplier_id, status, order_date::text, expected_date::text, total, notes`,
        [supplier_id, expected_date || null, notes?.trim() || '', request.locationId],
      )
      const row = created.rows[0]
      for (const item of items) {
        await client.query(
          'INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)',
          [row.id, item.product_id, item.quantity, item.unit_cost],
        )
      }
      const total = await client.query('UPDATE purchase_orders SET total = (SELECT COALESCE(SUM(line_total), 0) FROM purchase_order_items WHERE purchase_order_id = $1) WHERE id = $1 RETURNING total', [row.id])
      const savedDocuments = []
      for (const document of uploadedDocuments) {
        const saved = await client.query(
          `INSERT INTO purchase_order_documents (purchase_order_id, file_name, content_type, storage_key)
           VALUES ($1, $2, $3, $4) RETURNING id, file_name, content_type, created_at::text`,
          [row.id, document.fileName, document.contentType, document.storageKey],
        )
        savedDocuments.push({
          ...saved.rows[0],
          url: `/api/purchases/${row.id}/documents/${saved.rows[0].id}`,
        })
      }
      return { ...row, total: total.rows[0].total, documents: savedDocuments }
    })
    return response.status(201).json(order)
  } catch (error) {
    await Promise.all(uploadedDocuments.map((document) => removeStoredPurchaseDocument(document.storageKey)))
    return databaseError(response, error, 'Поръчката към доставчик не беше записана.')
  }
})

app.put('/api/purchases/:id', async (request, response) => {
  const purchaseId = Number(request.params.id)
  const { supplier_id, expected_date, notes, items, documents } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(purchaseId) || !validId(supplier_id) || !validDate(expected_date) ||
      (notes != null && (typeof notes !== 'string' || notes.length > 3000)) || !validPurchaseItems(items)) {
    return response.status(400).json({ error: 'Проверете доставчика, датата, бележките, количествата и цените.' })
  }
  const uploadedDocuments = []
  try {
    for (const document of parsePurchaseDocuments(documents)) {
      uploadedDocuments.push({
        fileName: document.fileName,
        contentType: document.contentType,
        storageKey: await storePurchaseDocument(document),
      })
    }
    const updated = await transaction(async (client) => {
      const found = await client.query(
        'SELECT id, order_number, status, location_id FROM purchase_orders WHERE id = $1 FOR UPDATE',
        [purchaseId],
      )
      if (!found.rowCount) throw new HttpError(404, 'Доставката не съществува.')
      const order = found.rows[0]
      if (!['ordered', 'received'].includes(order.status)) throw new HttpError(409, 'Отказана доставка не може да се редактира.')
      if (request.locationScope !== null && Number(order.location_id) !== request.locationScope) {
        throw new HttpError(403, 'Нямате право да редактирате доставка в този обект.')
      }
      const supplier = await client.query('SELECT id FROM suppliers WHERE id = $1', [supplier_id])
      if (!supplier.rowCount) throw new HttpError(404, 'Доставчикът не съществува.')
      if (order.status === 'received') {
        if (!validId(order.location_id)) throw new HttpError(409, 'Приетата доставка няма определен обект за наличността.')
        const previousItems = await client.query(
          'SELECT product_id, SUM(quantity)::bigint AS quantity FROM purchase_order_items WHERE purchase_order_id = $1 GROUP BY product_id',
          [purchaseId],
        )
        const previousQuantities = new Map(previousItems.rows.map((item) => [Number(item.product_id), Number(item.quantity)]))
        const updatedQuantities = new Map()
        for (const item of items) {
          updatedQuantities.set(Number(item.product_id), (updatedQuantities.get(Number(item.product_id)) || 0) + item.quantity)
        }
        const productIds = [...new Set([...previousQuantities.keys(), ...updatedQuantities.keys()])].sort((a, b) => a - b)
        for (const productId of productIds) {
          const change = (updatedQuantities.get(productId) || 0) - (previousQuantities.get(productId) || 0)
          if (change) {
            await adjustLocationStock(client, {
              actor: request.erpUser,
              productId,
              locationId: order.location_id,
              change,
              reason: 'Корекция на приета доставка',
              reference: order.order_number,
            })
          }
        }
      }

      await client.query(
        `UPDATE purchase_orders
         SET supplier_id = $2, expected_date = $3, notes = NULLIF($4, ''), updated_at = now()
         WHERE id = $1`,
        [purchaseId, supplier_id, expected_date || null, notes?.trim() || ''],
      )
      await client.query('DELETE FROM purchase_order_items WHERE purchase_order_id = $1', [purchaseId])
      for (const item of items) {
        await client.query(
          'INSERT INTO purchase_order_items (purchase_order_id, product_id, quantity, unit_cost) VALUES ($1, $2, $3, $4)',
          [purchaseId, item.product_id, item.quantity, item.unit_cost],
        )
      }
      const total = await client.query(
        'UPDATE purchase_orders SET total = (SELECT COALESCE(SUM(line_total), 0) FROM purchase_order_items WHERE purchase_order_id = $1) WHERE id = $1 RETURNING total',
        [purchaseId],
      )
      if (uploadedDocuments.length) {
        const existingDocuments = await client.query(
          'SELECT count(*)::int AS count FROM purchase_order_documents WHERE purchase_order_id = $1',
          [purchaseId],
        )
        if (existingDocuments.rows[0].count + uploadedDocuments.length > 20) {
          throw new HttpError(400, 'Към една доставка могат да се прикачат до 20 снимки общо.')
        }
      }
      for (const document of uploadedDocuments) {
        await client.query(
          'INSERT INTO purchase_order_documents (purchase_order_id, file_name, content_type, storage_key) VALUES ($1, $2, $3, $4)',
          [purchaseId, document.fileName, document.contentType, document.storageKey],
        )
      }
      return { id: purchaseId, number: order.order_number, status: order.status, total: total.rows[0].total }
    })
    return response.json(updated)
  } catch (error) {
    await Promise.all(uploadedDocuments.map((document) => removeStoredPurchaseDocument(document.storageKey)))
    return databaseError(response, error, 'Доставката не беше редактирана.')
  }
})

app.get('/api/purchases/:id/documents/:documentId', async (request, response) => {
  const purchaseId = Number(request.params.id)
  const documentId = Number(request.params.documentId)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(purchaseId) || !validId(documentId)) return response.status(400).json({ error: 'Невалиден документ за доставка.' })
  try {
    const result = await pool.query(
      `SELECT pod.file_name, pod.content_type, pod.storage_key
       FROM purchase_order_documents pod
       JOIN purchase_orders po ON po.id = pod.purchase_order_id
       WHERE po.id = $1 AND pod.id = $2 AND ($3::bigint IS NULL OR po.location_id = $3)`,
      [purchaseId, documentId, request.locationScope],
    )
    if (!result.rowCount) return response.status(404).json({ error: 'Снимката към доставката не е намерена.' })
    const document = result.rows[0]
    if (!/^[0-9a-f-]{36}\.(?:png|jpg|webp)$/.test(document.storage_key)) {
      return response.status(404).json({ error: 'Файлът към доставката не е намерен.' })
    }
    let file
    if (imageStorage === 'supabase') {
      const { data, error } = await storageBucket().download(`purchase-documents/${document.storage_key}`)
      if (error) {
        if (error.statusCode === '404' || error.status === 404) return response.status(404).json({ error: 'Файлът липсва в хранилището.' })
        throw error
      }
      file = Buffer.from(await data.arrayBuffer())
    } else if (imageStorage === 'local' && !isServerless) {
      file = await readFile(path.join(purchaseDocumentUploadDirectory, document.storage_key))
    } else {
      throw new HttpError(503, 'Хранилището за документи към доставки не е конфигурирано.')
    }
    response.set('Content-Type', document.content_type)
    response.set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(document.file_name)}`)
    response.set('Cache-Control', 'private, max-age=3600')
    response.set('X-Content-Type-Options', 'nosniff')
    return response.send(file)
  } catch (error) {
    if (error.code === 'ENOENT') return response.status(404).json({ error: 'Файлът към доставката липсва на сървъра.' })
    return databaseError(response, error, 'Снимката към доставката не може да бъде заредена.')
  }
})

app.post('/api/purchases/:id/receive', async (request, response) => {
  const purchaseId = Number(request.params.id)
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(purchaseId)) return response.status(400).json({ error: 'Невалиден номер на доставка.' })
  try {
    const order = await transaction(async (client) => {
      const found = await client.query('SELECT id, order_number, status, location_id FROM purchase_orders WHERE id = $1 FOR UPDATE', [purchaseId])
      if (!found.rowCount) throw new HttpError(404, 'Доставката не съществува.')
      if (found.rows[0].status !== 'ordered') throw new HttpError(409, 'Само поръчка със статус „Очаква доставка“ може да бъде приета.')
      if (!validId(found.rows[0].location_id)) throw new HttpError(409, 'Доставката няма определен обект.')
      if (request.locationScope !== null && Number(found.rows[0].location_id) !== request.locationScope) throw new HttpError(403, 'Нямате право да приемате доставки в този обект.')
      const items = await client.query('SELECT product_id, quantity FROM purchase_order_items WHERE purchase_order_id = $1 ORDER BY product_id', [purchaseId])
      for (const item of items.rows) {
        await adjustLocationStock(client, { actor: request.erpUser, productId: item.product_id, locationId: found.rows[0].location_id, change: item.quantity, reason: 'Получена доставка', reference: found.rows[0].order_number })
      }
      const updated = await client.query(
        `UPDATE purchase_orders SET status = 'received', received_at = now(), updated_at = now()
         WHERE id = $1 RETURNING id, order_number AS number, status, received_at::text`,
        [purchaseId],
      )
      return updated.rows[0]
    })
    return response.json(order)
  } catch (error) {
    return databaseError(response, error, 'Доставката не беше приета.')
  }
})

app.get('/api/sales-orders', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const result = await pool.query(
      `SELECT so.id, so.order_number AS number, so.customer_id, so.customer_name, so.is_retail, so.status,
              so.order_date::text, so.shipped_at::text, so.total, so.invoice_id, so.location_id, l.name AS location_name,
              COALESCE((
                SELECT json_agg(json_build_object(
                  'product_id', soi.product_id, 'product_name', p.name, 'sku', p.sku,
                  'quantity', soi.quantity, 'unit_price', soi.unit_price, 'line_total', soi.line_total
                ) ORDER BY soi.id)
                FROM sales_order_items soi JOIN products p ON p.id = soi.product_id
                WHERE soi.sales_order_id = so.id
              ), '[]'::json) AS items
       FROM sales_orders so LEFT JOIN locations l ON l.id = so.location_id
       WHERE ($1::bigint IS NULL OR so.location_id = $1)
       ORDER BY so.order_date DESC, so.created_at DESC LIMIT 500`,
      [request.locationScope],
    )
    return response.json(result.rows)
  } catch (error) {
    return databaseError(response, error, 'Продажбите не могат да бъдат заредени.')
  }
})

app.post('/api/sales-orders', async (request, response) => {
  const { customer_id, customer_mode, customer_name, notes, items } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const mode = customer_mode === undefined && validId(customer_id) ? 'registered' : customer_mode
  const named = typeof customer_name === 'string' && customer_name.trim().length > 0 && customer_name.length <= 300
  if (!['registered', 'named', 'anonymous'].includes(mode) ||
      (mode === 'registered' && (!validId(customer_id) || (customer_name != null && customer_name !== ''))) ||
      (mode !== 'registered' && customer_id != null) ||
      (mode === 'named' && !named) ||
      (mode === 'anonymous' && customer_name != null && customer_name !== '') ||
      (notes != null && (typeof notes !== 'string' || notes.length > 3000)) ||
      !validOrderItems(items, 'unit_price')) {
    return response.status(400).json({ error: 'Изберете вид клиент и добавете поне един продукт с валидно количество и цена.' })
  }
  try {
    const order = await transaction(async (client) => {
      let customerName = mode === 'named' ? customer_name.trim() : 'Клиент на дребно'
      if (mode === 'registered') {
        const customer = await client.query('SELECT name, company FROM customers WHERE id = $1', [customer_id])
        if (!customer.rowCount) throw new HttpError(404, 'Клиентът не съществува.')
        customerName = customer.rows[0].company || customer.rows[0].name
      }
      const created = await client.query(
        `INSERT INTO sales_orders (order_number, customer_id, customer_name, notes, is_retail, location_id)
         SELECT 'SO-' || to_char(CURRENT_DATE, 'YYYY') || '-' || lpad(sequence_number.value, greatest(5, length(sequence_number.value)), '0'), $1, $2, NULLIF($3, ''), $4, $5
         FROM (SELECT nextval('sales_order_number_seq')::text AS value) sequence_number
         RETURNING id, order_number AS number, customer_id, customer_name, is_retail, status, order_date::text, total, notes`,
        [mode === 'registered' ? customer_id : null, customerName, notes?.trim() || '', mode !== 'registered', request.locationId],
      )
      const row = created.rows[0]
      for (const item of items) {
        await client.query(
          'INSERT INTO sales_order_items (sales_order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4)',
          [row.id, item.product_id, item.quantity, item.unit_price],
        )
      }
      const total = await client.query('UPDATE sales_orders SET total = (SELECT COALESCE(SUM(line_total), 0) FROM sales_order_items WHERE sales_order_id = $1) WHERE id = $1 RETURNING total', [row.id])
      return { ...row, total: total.rows[0].total }
    })
    return response.status(201).json(order)
  } catch (error) {
    return databaseError(response, error, 'Поръчката от клиент не беше записана.')
  }
})

app.post('/api/sales-orders/:id/ship', async (request, response) => {
  const salesOrderId = Number(request.params.id)
  const { payment_method } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!validId(salesOrderId)) return response.status(400).json({ error: 'Невалиден номер на продажба.' })
  try {
    const result = await transaction(async (client) => {
      const found = await client.query('SELECT id, order_number, customer_id, customer_name, is_retail, status, total, location_id FROM sales_orders WHERE id = $1 FOR UPDATE', [salesOrderId])
      if (!found.rowCount) throw new HttpError(404, 'Продажбата не съществува.')
      const order = found.rows[0]
      if (order.status !== 'pending') throw new HttpError(409, 'Само неизпратена поръчка може да бъде изпратена.')
      if (!validId(order.location_id)) throw new HttpError(409, 'Продажбата няма определен обект.')
      if (request.locationScope !== null && Number(order.location_id) !== request.locationScope) throw new HttpError(403, 'Нямате право да изпращате продажби от този обект.')
      if (order.is_retail && !['cash', 'card'].includes(payment_method)) throw new HttpError(400, 'Изберете плащане в брой или с карта.')
      const items = await client.query(
        `SELECT soi.product_id, p.name, soi.quantity, soi.unit_price
         FROM sales_order_items soi JOIN products p ON p.id = soi.product_id
         WHERE soi.sales_order_id = $1 ORDER BY soi.product_id`,
        [salesOrderId],
      )
      for (const item of items.rows) {
        await adjustLocationStock(client, { actor: request.erpUser, productId: item.product_id, locationId: order.location_id, change: -item.quantity, reason: 'Изпратена продажба', reference: order.order_number })
      }
      let invoice = null
      if (!order.is_retail) {
        const createdInvoice = await client.query(
          `WITH ${invoiceNumberSource}
           INSERT INTO invoices (invoice_number, customer_id, customer_name, total, status, vat_rate, location_id)
           SELECT ${invoiceNumberExpression}, $1, $2, $3, 'pending', 20, $4
           FROM next_invoice_number sequence_number
           RETURNING id, invoice_number`,
          [order.customer_id, order.customer_name, order.total, order.location_id],
        )
        if (!createdInvoice.rowCount) throw new HttpError(409, 'Поредицата от десетцифрени номера на фактури е изчерпана.')
        invoice = createdInvoice.rows[0]
        for (const item of items.rows) {
          await client.query(
            `INSERT INTO invoice_items (invoice_id, product_id, description, quantity, unit_price)
             VALUES ($1, $2, $3, $4, $5)`,
            [invoice.id, item.product_id, item.name, item.quantity, item.unit_price],
          )
        }
      } else {
        await client.query(
          `INSERT INTO payments (sales_order_id, amount, method)
           SELECT id, total, $2 FROM sales_orders WHERE id = $1 AND total > 0`,
          [salesOrderId, payment_method],
        )
      }
      await client.query(
        `UPDATE sales_orders SET status = 'shipped', shipped_at = now(), invoice_id = $2, updated_at = now()
         WHERE id = $1`,
        [salesOrderId, invoice?.id ?? null],
      )
      return { id: salesOrderId, status: 'shipped', invoice_id: invoice?.id ?? null, invoice_number: invoice?.invoice_number ?? null }
    })
    return response.json(result)
  } catch (error) {
    return databaseError(response, error, 'Продажбата не беше изпратена.')
  }
})

app.post('/api/invoices/:id/payments', async (request, response) => {
  const invoiceId = Number(request.params.id)
  const { amount, method } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  const amountCents = Math.round(amount * 100)
  if (!validId(invoiceId) || typeof amount !== 'number' || !Number.isFinite(amount) || amountCents < 1 ||
      amount > 9999999999.99 || Math.abs(amount * 100 - amountCents) > 0.000001 ||
      !['bank_transfer', 'cash', 'card'].includes(method)) {
    return response.status(400).json({ error: 'Въведете валидна сума и начин на плащане.' })
  }
  try {
    const payment = await transaction(async (client) => {
      const invoice = await client.query('SELECT id, total FROM invoices WHERE id = $1 AND ($2::bigint IS NULL OR location_id = $2) FOR UPDATE', [invoiceId, request.locationScope])
      if (!invoice.rowCount) throw new HttpError(404, 'Фактурата не съществува.')
      const paid = await client.query('SELECT COALESCE(SUM(amount), 0) AS total FROM payments WHERE invoice_id = $1', [invoiceId])
      const remainingCents = Math.round(Number(invoice.rows[0].total) * 100) - Math.round(Number(paid.rows[0].total) * 100)
      if (amountCents > remainingCents) throw new HttpError(409, `Сумата надвишава остатъка по фактурата (${(Math.max(0, remainingCents) / 100).toFixed(2)} EUR).`)
      const inserted = await client.query(
        `INSERT INTO payments (invoice_id, amount, method)
         VALUES ($1, $2, $3)
         RETURNING id, invoice_id, amount, payment_date::text, method`,
        [invoiceId, amount, method],
      )
      const newPaid = (Math.round(Number(paid.rows[0].total) * 100) + amountCents) / 100
      await client.query(
        `UPDATE invoices SET status = CASE WHEN $2 >= total THEN 'paid' ELSE 'pending' END, updated_at = now()
         WHERE id = $1`,
        [invoiceId, newPaid],
      )
      return { ...inserted.rows[0], remaining: (remainingCents - amountCents) / 100 }
    })
    return response.status(201).json(payment)
  } catch (error) {
    return databaseError(response, error, 'Плащането не беше записано.')
  }
})

app.post('/api/expenses', async (request, response) => {
  const { description, category, amount, expense_date, supplier_id, payment_method, notes } = request.body ?? {}
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  if (!description?.trim() || !category?.trim() || !Number.isFinite(amount) || amount <= 0 || !validDate(expense_date)) {
    return response.status(400).json({ error: 'Описание, категория и положителна сума са задължителни.' })
  }
  if (supplier_id != null && !validId(supplier_id)) return response.status(400).json({ error: 'Невалиден доставчик.' })
  try {
    const result = await pool.query(
      `INSERT INTO expenses (description, category, amount, expense_date, supplier_id, payment_method, notes, location_id)
       VALUES ($1, $2, $3, COALESCE($4::date, CURRENT_DATE), $5, COALESCE(NULLIF($6, ''), 'bank_transfer'), NULLIF($7, ''), $8)
       RETURNING id, description, category, amount, expense_date::text, supplier_id, payment_method, notes`,
      [description.trim(), category.trim(), amount, expense_date || null, supplier_id || null, payment_method?.trim() || '', notes?.trim() || '', request.locationId],
    )
    return response.status(201).json(result.rows[0])
  } catch (error) {
    return databaseError(response, error, 'Разходът не беше записан.')
  }
})

app.get('/api/finance', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const [summary, payments, expenses] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COALESCE(SUM(p.amount), 0) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN sales_orders so ON so.id = p.sales_order_id
            WHERE p.payment_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR COALESCE(i.location_id, so.location_id) = $1)) AS received_this_month,
           (SELECT COALESCE(SUM(i.total - COALESCE(p.total_paid, 0)), 0)
              FROM invoices i LEFT JOIN (SELECT invoice_id, SUM(amount) AS total_paid FROM payments GROUP BY invoice_id) p ON p.invoice_id = i.id
             WHERE i.total > COALESCE(p.total_paid, 0) AND ($1::bigint IS NULL OR i.location_id = $1)) AS receivables,
           (SELECT COALESCE(SUM(total), 0) FROM purchase_orders WHERE status = 'received' AND received_at >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR location_id = $1)) AS purchases_this_month,
           (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE expense_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR location_id = $1)) AS expenses_this_month`,
        [request.locationScope],
      ),
      pool.query(
        `SELECT p.id, p.amount, p.payment_date::text, p.method, i.invoice_number,
                so.order_number, COALESCE(i.customer_name, so.customer_name) AS customer_name
         FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id
         LEFT JOIN sales_orders so ON so.id = p.sales_order_id
         WHERE ($1::bigint IS NULL OR COALESCE(i.location_id, so.location_id) = $1)
         ORDER BY p.payment_date DESC, p.created_at DESC LIMIT 50`,
        [request.locationScope],
      ),
      pool.query(
        `SELECT e.id, e.description, e.category, e.amount, e.expense_date::text, e.payment_method, s.name AS supplier_name
         FROM expenses e LEFT JOIN suppliers s ON s.id = e.supplier_id
         WHERE ($1::bigint IS NULL OR e.location_id = $1)
         ORDER BY e.expense_date DESC, e.created_at DESC LIMIT 50`,
        [request.locationScope],
      ),
    ])
    return response.json({ summary: summary.rows[0], payments: payments.rows, expenses: expenses.rows })
  } catch (error) {
    return databaseError(response, error, 'Финансовите данни не могат да бъдат заредени.')
  }
})

app.get('/api/reports', async (request, response) => {
  if (!pool) return response.status(503).json({ error: 'DATABASE_URL не е конфигуриран.' })
  try {
    const [summary, monthly, lowStock, topProducts] = await Promise.all([
      pool.query(
        `SELECT
           (SELECT COUNT(*) FROM sales_orders WHERE order_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR location_id = $1)) AS orders_this_month,
           (SELECT COALESCE(SUM(total), 0) FROM invoices WHERE issue_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR location_id = $1)) AS invoiced_this_month,
           (SELECT COALESCE(SUM(p.amount), 0) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN sales_orders so ON so.id = p.sales_order_id
            WHERE p.payment_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR COALESCE(i.location_id, so.location_id) = $1)) AS received_this_month,
           (SELECT COALESCE(SUM(amount), 0) FROM expenses WHERE expense_date >= date_trunc('month', CURRENT_DATE) AND ($1::bigint IS NULL OR location_id = $1)) AS expenses_this_month,
           (SELECT COUNT(*) FROM products p CROSS JOIN locations l LEFT JOIN location_stock ls ON ls.product_id = p.id AND ls.location_id = l.id
            WHERE l.active AND ($1::bigint IS NULL OR l.id = $1) AND COALESCE(ls.quantity, 0) <= p.low_stock_threshold) AS low_stock_count`,
        [request.locationScope],
      ),
      pool.query(
        `SELECT to_char(month, 'YYYY-MM') AS month,
                COALESCE((SELECT SUM(i.total) FROM invoices i WHERE date_trunc('month', i.issue_date) = month AND ($1::bigint IS NULL OR i.location_id = $1)), 0) AS invoiced,
                COALESCE((SELECT SUM(p.amount) FROM payments p LEFT JOIN invoices i ON i.id = p.invoice_id LEFT JOIN sales_orders so ON so.id = p.sales_order_id
                  WHERE date_trunc('month', p.payment_date) = month AND ($1::bigint IS NULL OR COALESCE(i.location_id, so.location_id) = $1)), 0) AS received,
                COALESCE((SELECT SUM(e.amount) FROM expenses e WHERE date_trunc('month', e.expense_date) = month AND ($1::bigint IS NULL OR e.location_id = $1)), 0) AS expenses
         FROM generate_series(date_trunc('month', CURRENT_DATE) - interval '5 months', date_trunc('month', CURRENT_DATE), interval '1 month') AS months(month)
         ORDER BY month`,
        [request.locationScope],
      ),
      pool.query(`SELECT p.id, p.name, p.sku, p.barcode, COALESCE(ls.quantity, 0) AS stock, p.low_stock_threshold, p.price, p.image_url, l.id AS location_id, l.name AS location_name
        FROM products p CROSS JOIN locations l LEFT JOIN location_stock ls ON ls.product_id = p.id AND ls.location_id = l.id
        WHERE l.active AND ($1::bigint IS NULL OR l.id = $1) AND COALESCE(ls.quantity, 0) <= p.low_stock_threshold
        ORDER BY stock, p.name, l.name LIMIT 50`, [request.locationScope]),
      pool.query(
        `SELECT p.id, p.name, p.sku, p.image_url, SUM(soi.quantity)::integer AS units_sold, SUM(soi.line_total) AS sales_total
         FROM sales_order_items soi JOIN sales_orders so ON so.id = soi.sales_order_id
         JOIN products p ON p.id = soi.product_id
         WHERE so.status = 'shipped' AND ($1::bigint IS NULL OR so.location_id = $1)
         GROUP BY p.id ORDER BY sales_total DESC LIMIT 10`,
        [request.locationScope],
      ),
    ])
    return response.json({
      summary: summary.rows[0],
      monthly: monthly.rows,
      low_stock: lowStock.rows.map(productWithPublicImage),
      top_products: topProducts.rows.map(productWithPublicImage),
    })
  } catch (error) {
    return databaseError(response, error, 'Отчетите не могат да бъдат генерирани.')
  }
})

app.use('/api', (_request, response) => response.status(404).json({ error: 'API маршрутът не е намерен.' }))

const distDirectory = path.resolve(currentDirectory, '../dist')
app.use(express.static(distDirectory))
app.get('*path', (_request, response) => response.sendFile(path.join(distDirectory, 'index.html')))

if (!isServerless) {
  const server = app.listen(port, host, () => console.log(`MARK LIGHT ERP API is listening on http://${host}:${port}`))
  async function shutdown() {
    server.close()
    if (pool) await pool.end()
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

export default app
