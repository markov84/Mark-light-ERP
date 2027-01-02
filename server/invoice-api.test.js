import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import express from 'express'
import pg from 'pg'

process.env.DATABASE_URL = 'postgresql://test:test@localhost:5432/test'
process.env.PORT = '0'
process.env.HOST = '127.0.0.1'

let queries = []
let insertedItems = []
let supplementaryDetails = null
let mockCustomer = null
let saleForShipment = null
let stockAvailable = true
let failRetailPayment = false
let invoiceForPayment = null
let paidCents = 0
let paymentStatus = null
let invoiceCounterExhausted = false
let testActor = { id: 1, role: 'admin', central_location_id: 1 }
let purchaseForReceipt = null
class FakePool {
  async query(sql, values) {
    if (sql.includes('FROM erp_sessions')) return { rowCount: 1, rows: [testActor] }
    if (sql.includes('SELECT id FROM locations')) return Number(values[0]) <= 2 ? { rowCount: 1, rows: [{ id: Number(values[0]) }] } : { rowCount: 0, rows: [] }
    if (sql.includes('FROM customers c')) return { rowCount: mockCustomer ? 1 : 0, rows: mockCustomer ? [mockCustomer] : [] }
    if (sql.includes('INSERT INTO customers') || sql.includes('UPDATE customers SET')) {
      if (sql.includes('UPDATE') && Number(values[8]) !== 1) return { rowCount: 0, rows: [] }
      const [name, company, email, phone, address, eik, vat_number, mol] = values
      mockCustomer = { id: 1, name, company, email, phone, address, eik, vat_number, mol, total_spent: 0 }
      return { rowCount: 1, rows: [mockCustomer] }
    }
    if (sql.includes('UPDATE invoices SET document_details')) {
      if (supplementaryDetails) return { rowCount: 0, rows: [] }
      supplementaryDetails = JSON.parse(values[0])
      return { rowCount: 1, rows: [{ document_details: supplementaryDetails }] }
    }
    if (sql.includes('FROM invoices i')) return { rowCount: 1, rows: [{ id: 1, vat_rate: null, items: [] }] }
    throw new Error(`Unexpected pool query: ${sql}`)
  }

  async connect() {
    return {
      async query(sql, values) {
        queries.push({ sql, values })
        if (sql === 'BEGIN') { insertedItems = []; return { rows: [], rowCount: 0 } }
        if (sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [], rowCount: 0 }
        if (sql.includes('SELECT name, company FROM customers')) {
          return Number(values[0]) === 1 ? { rowCount: 1, rows: [{ name: 'Customer', company: '' }] } : { rowCount: 0, rows: [] }
        }
        if (sql.includes('INSERT INTO sales_orders')) {
          const [customer_id, customer_name, notes, is_retail] = values
          return { rowCount: 1, rows: [{ id: 22, number: 'SO-2026-00022', customer_id, customer_name, notes, is_retail, status: 'pending' }] }
        }
        if (sql.includes('INSERT INTO purchase_orders')) return { rowCount: 1, rows: [{ id: 33, number: 'PO-2026-00033', supplier_id: values[0], status: 'ordered' }] }
        if (sql.includes('FROM purchase_orders WHERE id')) return purchaseForReceipt ? { rowCount: 1, rows: [purchaseForReceipt] } : { rowCount: 0, rows: [] }
        if (sql.includes('SELECT id FROM suppliers WHERE id')) return Number(values[0]) === 1 ? { rowCount: 1, rows: [{ id: 1 }] } : { rowCount: 0, rows: [] }
        if (sql.includes('UPDATE purchase_orders') && sql.includes('SET supplier_id')) return { rowCount: 1, rows: [] }
        if (sql.includes('DELETE FROM purchase_order_items')) return { rowCount: 1, rows: [] }
        if (sql.includes('FROM purchase_order_items WHERE purchase_order_id')) return { rowCount: 1, rows: [{ product_id: 1, quantity: 2 }] }
        if (sql.includes("UPDATE purchase_orders SET status = 'received'")) return { rowCount: 1, rows: [{ id: 33, status: 'received' }] }
        if (sql.includes('INSERT INTO purchase_order_items')) return { rowCount: 1, rows: [] }
        if (sql.includes('UPDATE purchase_orders SET total')) return { rowCount: 1, rows: [{ total: '25.00' }] }
        if (sql.includes('INSERT INTO sales_order_items')) return { rowCount: 1, rows: [] }
        if (sql.includes('UPDATE sales_orders SET total')) return { rowCount: 1, rows: [{ total: '25.00' }] }
        if (sql.includes('INSERT INTO payments') && sql.includes('sales_order_id')) {
          if (failRetailPayment) throw new Error('Payment insert failed')
          return { rowCount: Number(saleForShipment.total) > 0 ? 1 : 0, rows: [] }
        }
        if (sql.includes('FROM sales_orders WHERE id')) return saleForShipment ? { rowCount: 1, rows: [saleForShipment] } : { rowCount: 0, rows: [] }
        if (sql.includes('FROM sales_order_items soi')) return { rowCount: 1, rows: [{ product_id: 1, name: 'Product', quantity: 2, unit_price: 12.5 }] }
        if (sql.includes('FROM locations') && sql.includes('FOR SHARE')) return { rowCount: values[0].length, rows: values[0].map((id) => ({ id })) }
        if (sql.includes('SELECT id FROM products') && sql.includes('FOR UPDATE')) return { rowCount: 1, rows: [{ id: 1 }] }
        if (sql.includes('INSERT INTO location_stock')) return { rowCount: 1, rows: [] }
        if (sql.includes('UPDATE location_stock')) return stockAvailable ? { rowCount: 1, rows: [{ quantity: 3 }] } : { rowCount: 0, rows: [] }
        if (sql.includes('INSERT INTO stock_transfers')) return { rowCount: 1, rows: [{ id: 5 }] }
        if (sql.includes('UPDATE sales_orders SET status')) { saleForShipment.status = 'shipped'; return { rowCount: 1, rows: [] } }
        if (sql.includes('INSERT INTO stock_movements')) return { rowCount: 1, rows: [] }
        if (sql.includes('SELECT id, total FROM invoices')) return invoiceForPayment ? { rowCount: 1, rows: [invoiceForPayment] } : { rowCount: 0, rows: [] }
        if (sql.includes('SELECT COALESCE(SUM(amount), 0) AS total FROM payments')) return { rowCount: 1, rows: [{ total: (paidCents / 100).toFixed(2) }] }
        if (sql.includes('INSERT INTO payments')) {
          paidCents += Math.round(values[1] * 100)
          return { rowCount: 1, rows: [{ id: 1, invoice_id: values[0], amount: values[1], method: values[2] }] }
        }
        if (sql.includes('UPDATE invoices SET status')) {
          paymentStatus = values[1] >= Number(invoiceForPayment.total) ? 'paid' : 'pending'
          return { rowCount: 1, rows: [] }
        }
        if (sql.includes('INSERT INTO invoices')) return invoiceCounterExhausted
          ? { rowCount: 0, rows: [] }
          : { rowCount: 1, rows: [{ id: 10, number: '0000000001', invoice_number: '0000000001', vat_rate: 20 }] }
        if (sql.includes('INSERT INTO invoice_items')) {
          if (sql.includes('VALUES')) { insertedItems.push(values); return { rowCount: 1, rows: [] } }
          if (values[1] !== 1 && values[1] !== 2) return { rowCount: 0, rows: [] }
          insertedItems.push(values)
          return { rowCount: 1, rows: [{ id: insertedItems.length }] }
        }
        if (sql.includes('UPDATE invoices SET total')) {
          const cents = insertedItems.reduce((sum, item) => sum + item[2] * Math.round(item[3] * 100), 0)
          return { rowCount: 1, rows: [{ total: (cents / 100).toFixed(2) }] }
        }
        throw new Error(`Unexpected transaction query: ${sql}`)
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

async function request(path, body, method, extraHeaders = {}) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: method || (body === undefined ? 'GET' : 'POST'),
    headers: { 'Content-Type': 'application/json', Cookie: 'mark_light_session=test', ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: response.status, body: await response.json() }
}

const valid = {
  customer_id: 1,
  document_details: {
    supplier: { name: 'Supplier', address: 'Supplier address', eik: '123456789', vat_number: 'BG123456789', contact: '' },
    recipient: { name: 'Customer', address: 'Customer address', eik: '', vat_number: '', contact: '' },
    tax_date: '', payment_method: 'Bank transfer', bank_name: '', iban: '',
  },
  items: [{ product_id: 1, quantity: 2, unit_price: 12.5 }, { product_id: 2, quantity: 3, unit_price: 4.2 }],
}

function assertNumberingQuery(sql, sequence, width) {
  const expression = /lpad\(sequence_number\.value, greatest\((\d+), length\(sequence_number\.value\)\), '0'\)/.exec(sql)
  assert.ok(expression, 'The full sequence value must be preserved')
  assert.equal(Number(expression[1]), width)
  assert.equal(sql.split(`nextval('${sequence}')`).length - 1, 1)
  const format = (number) => String(number).padStart(Math.max(Number(expression[1]), String(number).length), '0')
  const threshold = 10 ** width
  assert.equal(format(1), '0'.repeat(width - 1) + '1')
  assert.equal(format(threshold - 1), String(threshold - 1))
  assert.equal(format(threshold), String(threshold))
  assert.equal(format(threshold + 1), String(threshold + 1))
}

function assertInvoiceNumberingQuery(sql) {
  assert.match(sql, /lpad\(sequence_number\.value, 10, '0'\)/)
  assert.match(sql, /UPDATE invoice_number_counter SET next_number = next_number \+ 1/)
  assert.match(sql, /next_number <= 9999999999/)
  assert.match(sql, /FROM next_invoice_number sequence_number/)
  assert.doesNotMatch(sql, /INV-|CURRENT_DATE/)
}

test('company customer details can be created, read and updated without an email', async () => {
  const customer = { company: ' Test Ltd ', name: '', email: '', phone: '', address: ' Address ', eik: '123456789', vat_number: 'BG123456789', mol: 'Manager' }
  const created = await request('/api/customers', customer)
  assert.equal(created.status, 201)
  assert.equal(created.body.email, null)
  assert.equal(created.body.company, 'Test Ltd')
  assert.equal(created.body.address, 'Address')
  assert.equal(created.body.eik, customer.eik)
  assert.equal(created.body.vat_number, customer.vat_number)
  assert.equal(created.body.mol, customer.mol)
  const list = await request('/api/customers')
  assert.deepEqual(list.body[0], created.body)
  const updated = await request('/api/customers/1', { ...customer, address: 'New address', email: 'office@example.test' }, 'PUT')
  assert.equal(updated.status, 200)
  assert.equal(updated.body.address, 'New address')
  assert.equal(updated.body.email, 'office@example.test')
  assert.equal((await request('/api/customers/999', customer, 'PUT')).status, 404)
  for (const invalid of [{ ...customer, company: ' ' }, { ...customer, email: 'invalid' }, { ...customer, eik: {} }]) {
    assert.equal((await request('/api/customers', invalid)).status, 400)
  }
})

test('direct invoice stores multiple lines, computes its total and does not change stock', async () => {
  queries = []
  const result = await request('/api/invoices', { ...valid, total: 0.01 })
  assert.equal(result.status, 201)
  assert.equal(result.body.total, '37.60')
  assert.equal(result.body.vat_rate, 20)
  assert.equal(insertedItems.length, 2)
  const insertInvoice = queries.find((query) => query.sql.includes('INSERT INTO invoices'))
  assert.match(insertInvoice.sql, /'pending', \$3, 20/)
  assertInvoiceNumberingQuery(insertInvoice.sql)
  assert.deepEqual(JSON.parse(insertInvoice.values[3]), valid.document_details)
  assert.match(queries.find((query) => query.sql.includes('UPDATE invoices SET total')).sql, /SUM\(line_total\)/)
  assert.equal(queries.some((query) => /UPDATE products|INSERT INTO stock_movements/.test(query.sql)), false)
  assert.equal(queries.at(-1).sql, 'COMMIT')
})

test('missing customer or product rolls back the transaction', async () => {
  for (const body of [{ ...valid, customer_id: 99 }, { ...valid, items: [...valid.items, { product_id: 99, quantity: 1, unit_price: 1 }] }]) {
    queries = []
    const result = await request('/api/invoices', body)
    assert.equal(result.status, 404)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  }
})

test('exhausted invoice numbering rejects creation without truncating the number', async () => {
  invoiceCounterExhausted = true
  queries = []
  try {
    const result = await request('/api/invoices', valid)
    assert.equal(result.status, 409)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally { invoiceCounterExhausted = false }
})

test('invalid lines are rejected without starting a transaction', async () => {
  for (const items of [[], [null], [{ product_id: 1, quantity: 0, unit_price: 1 }], [{ product_id: 1, quantity: 1.5, unit_price: 1 }], [{ product_id: 1, quantity: 1, unit_price: 1.234 }], [{ product_id: 1, quantity: 1, unit_price: -1 }]]) {
    queries = []
    const result = await request('/api/invoices', { ...valid, items })
    assert.equal(result.status, 400)
    assert.equal(queries.length, 0)
  }
})

test('missing supplier or recipient data cannot be saved', async () => {
  for (const document_details of [null, { ...valid.document_details, supplier: { ...valid.document_details.supplier, vat_number: '' } }, { ...valid.document_details, recipient: { ...valid.document_details.recipient, address: '' } }, { ...valid.document_details, tax_date: '2026-02-31' }]) {
    queries = []
    const result = await request('/api/invoices', { ...valid, document_details })
    assert.equal(result.status, 400)
    assert.equal(queries.length, 0)
  }
})

test('legacy invoice preserves unknown VAT and absent lines', async () => {
  const result = await request('/api/invoices/1')
  assert.equal(result.status, 200)
  assert.equal(result.body.vat_rate, null)
  assert.deepEqual(result.body.items, [])
})

test('supplemented details are marked as added later and cannot be overwritten', async () => {
  supplementaryDetails = null
  const first = await request('/api/invoices/1/document-details', { document_details: valid.document_details }, 'PUT')
  assert.equal(first.status, 200)
  assert.equal(first.body.document_details.completed_later, true)
  assert.deepEqual(first.body.document_details.recipient, valid.document_details.recipient)
  const second = await request('/api/invoices/1/document-details', { document_details: valid.document_details }, 'PUT')
  assert.equal(second.status, 409)
})

test('shipping creates VAT-stamped invoice lines and changes stock', async () => {
  saleForShipment = { id: 1, location_id: 1, order_number: 'SO-1', customer_id: 1, customer_name: 'Customer', is_retail: false, status: 'pending', total: '25.00' }
  queries = []
  const result = await request('/api/sales-orders/1/ship', {})
  assert.equal(result.status, 200)
  assert.equal(result.body.invoice_id, 10)
  const insertInvoice = queries.find((query) => query.sql.includes('INSERT INTO invoices'))
  assert.match(insertInvoice.sql, /'pending', 20/)
  assertInvoiceNumberingQuery(insertInvoice.sql)
  assert.deepEqual(insertedItems[0], [10, 1, 'Product', 2, 12.5])
  assert.ok(queries.some((query) => query.sql.includes('UPDATE location_stock') && query.values[2] === -2))
  assert.ok(queries.some((query) => query.sql.includes('INSERT INTO stock_movements')))
  assert.equal(queries.at(-1).sql, 'COMMIT')
})

test('purchase numbering preserves sequence values beyond five digits', async () => {
  queries = []
  const result = await request('/api/purchases', { supplier_id: 1, items: [{ product_id: 1, quantity: 2, unit_cost: 12.5 }] })
  assert.equal(result.status, 201)
  assertNumberingQuery(queries.find((query) => query.sql.includes('INSERT INTO purchase_orders')).sql, 'purchase_order_number_seq', 5)
  assert.equal(queries.at(-1).sql, 'COMMIT')
})

test('purchases reject quantities and costs outside the supported database precision', async () => {
  const invalidItems = [
    [{ product_id: 1, quantity: 1000001, unit_cost: 12.5 }],
    [{ product_id: 1, quantity: 1, unit_cost: 10000000000 }],
    [{ product_id: 1, quantity: 1, unit_cost: 1.001 }],
    [{ product_id: 1, quantity: 2, unit_cost: 5000000000 }],
    [
      { product_id: 1, quantity: 1, unit_cost: 6000000000 },
      { product_id: 2, quantity: 1, unit_cost: 6000000000 },
    ],
  ]
  for (const items of invalidItems) {
    queries = []
    const result = await request('/api/purchases', { supplier_id: 1, items })
    assert.equal(result.status, 400)
    assert.equal(queries.length, 0)
  }
})

test('ordered and received purchases can be edited without losing stock history', async () => {
  purchaseForReceipt = { id: 33, location_id: 2, order_number: 'PO-2026-00033', status: 'ordered' }
  try {
    queries = []
    const result = await request('/api/purchases/33', {
      supplier_id: 1,
      expected_date: '2027-01-15',
      notes: 'Променена дата',
      items: [{ product_id: 1, quantity: 4, unit_cost: 3.25 }],
    }, 'PUT')
    assert.equal(result.status, 200)
    assert.ok(queries.some((query) => query.sql.includes('UPDATE purchase_orders') && query.sql.includes('SET supplier_id')))
    assert.ok(queries.some((query) => query.sql.includes('DELETE FROM purchase_order_items')))
    assert.deepEqual(queries.find((query) => query.sql.includes('INSERT INTO purchase_order_items')).values, [33, 1, 4, 3.25])
    assert.equal(queries.some((query) => query.sql.includes('UPDATE location_stock')), false)
    assert.equal(queries.at(-1).sql, 'COMMIT')

    testActor = { id: 2, role: 'warehouse', location_id: 1, central_location_id: 1 }
    queries = []
    const wrongLocation = await request('/api/purchases/33', {
      supplier_id: 1,
      items: [{ product_id: 1, quantity: 4, unit_cost: 3.25 }],
    }, 'PUT')
    assert.equal(wrongLocation.status, 403)
    assert.equal(queries.some((query) => query.sql.includes('DELETE FROM purchase_order_items')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
    testActor = { id: 1, role: 'admin', central_location_id: 1 }

    purchaseForReceipt.status = 'received'
    queries = []
    const receivedEdit = await request('/api/purchases/33', {
      supplier_id: 1,
      items: [{ product_id: 1, quantity: 4, unit_cost: 3.25 }],
    }, 'PUT')
    assert.equal(receivedEdit.status, 200)
    assert.deepEqual(queries.find((query) => query.sql.includes('UPDATE location_stock')).values, [2, 1, 2])
    assert.ok(queries.some((query) => query.sql.includes('INSERT INTO stock_movements')))
    assert.ok(queries.some((query) => query.sql.includes('DELETE FROM purchase_order_items')))
    assert.equal(queries.at(-1).sql, 'COMMIT')

    stockAvailable = false
    queries = []
    const unsafeDecrease = await request('/api/purchases/33', {
      supplier_id: 1,
      items: [{ product_id: 1, quantity: 1, unit_cost: 3.25 }],
    }, 'PUT')
    assert.equal(unsafeDecrease.status, 409)
    assert.equal(queries.some((query) => query.sql.includes('DELETE FROM purchase_order_items')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally {
    purchaseForReceipt = null
    stockAvailable = true
    testActor = { id: 1, role: 'admin', central_location_id: 1 }
  }
})

test('sales support registered, named and anonymous customers without creating customer profiles', async () => {
  const items = [{ product_id: 1, quantity: 2, unit_price: 12.5 }]
  for (const [body, expectedName, isRetail] of [
    [{ customer_mode: 'anonymous', customer_id: null }, 'Клиент на дребно', true],
    [{ customer_mode: 'named', customer_id: null, customer_name: ' Maria ' }, 'Maria', true],
    [{ customer_mode: 'registered', customer_id: 1 }, 'Customer', false],
    [{ customer_id: 1 }, 'Customer', false],
  ]) {
    queries = []
    const result = await request('/api/sales-orders', { ...body, items })
    assert.equal(result.status, 201)
    assert.equal(result.body.customer_name, expectedName)
    assert.equal(result.body.is_retail, isRetail)
    const created = queries.find((entry) => entry.sql.includes('INSERT INTO sales_orders'))
    assert.equal(created.values[0], isRetail ? null : 1)
    assert.equal(created.values[3], isRetail)
    assert.match(created.sql, /greatest\(5, length\(sequence_number\.value\)\)/)
    assert.equal(queries.some((entry) => entry.sql.includes('INSERT INTO customers')), false)
  }
  for (const invalid of [{}, { customer_mode: 'named', customer_name: ' ' }, { customer_mode: 'anonymous', customer_id: 1 }, { customer_mode: 'registered' }]) {
    queries = []
    assert.equal((await request('/api/sales-orders', { ...invalid, items })).status, 400)
    assert.equal(queries.length, 0)
  }
  assert.equal((await request('/api/sales-orders', { customer_id: 999, items })).status, 404)
})

test('retail shipping deducts stock without an invoice and cannot be shipped twice', async () => {
  saleForShipment = { id: 1, location_id: 1, order_number: 'SO-2', customer_id: null, customer_name: 'Клиент на дребно', is_retail: true, status: 'pending', total: '25.00' }
  queries = []
  const result = await request('/api/sales-orders/1/ship', { payment_method: 'card' })
  assert.equal(result.status, 200)
  assert.equal(result.body.invoice_id, null)
  assert.equal(result.body.invoice_number, null)
  assert.equal(queries.some((entry) => entry.sql.includes('INSERT INTO invoices')), false)
  assert.deepEqual(queries.find((entry) => entry.sql.includes('INSERT INTO payments')).values, [1, 'card'])
  assert.ok(queries.some((entry) => entry.sql.includes('UPDATE location_stock') && entry.values[2] === -2))
  assert.ok(queries.some((entry) => entry.sql.includes('INSERT INTO stock_movements')))
  assert.equal(queries.at(-1).sql, 'COMMIT')
  queries = []
  assert.equal((await request('/api/sales-orders/1/ship', { payment_method: 'card' })).status, 409)
  assert.equal(queries.some((entry) => entry.sql.includes('UPDATE location_stock')), false)
  assert.equal(queries.at(-1).sql, 'ROLLBACK')
})

test('insufficient stock rolls back a retail shipment without an invoice', async () => {
  saleForShipment = { id: 1, location_id: 1, order_number: 'SO-3', customer_id: null, customer_name: 'Maria', is_retail: true, status: 'pending', total: '25.00' }
  stockAvailable = false
  queries = []
  try {
    assert.equal((await request('/api/sales-orders/1/ship', { payment_method: 'cash' })).status, 409)
    assert.equal(queries.some((entry) => entry.sql.includes('INSERT INTO invoices')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally { stockAvailable = true }
})

test('retail shipment requires a supported method and rolls back if recording payment fails', async () => {
  saleForShipment = { id: 1, location_id: 1, order_number: 'SO-4', customer_id: null, customer_name: 'Customer', is_retail: true, status: 'pending', total: '25.00' }
  for (const body of [{}, { payment_method: 'bank_transfer' }, { payment_method: {} }]) {
    queries = []
    assert.equal((await request('/api/sales-orders/1/ship', body)).status, 400)
    assert.equal(queries.some((entry) => entry.sql.includes('UPDATE location_stock')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  }
  failRetailPayment = true
  queries = []
  try {
    assert.equal((await request('/api/sales-orders/1/ship', { payment_method: 'cash' })).status, 500)
    assert.equal(queries.some((entry) => entry.sql.includes('UPDATE sales_orders SET status')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally { failRetailPayment = false }
})

test('invoice payments accept partial and full cent amounts and reject overpayment and invalid input', async () => {
  invoiceForPayment = { id: 1, total: '0.30' }
  paidCents = 0
  for (const body of [{ amount: 0.001, method: 'cash' }, { amount: 0.000000001, method: 'cash' }, { amount: 1, method: {} }, { amount: 1, method: 'other' }, { amount: '0.10', method: 'card' }]) {
    queries = []
    assert.equal((await request('/api/invoices/1/payments', body)).status, 400)
    assert.equal(queries.length, 0)
  }
  let result = await request('/api/invoices/1/payments', { amount: 0.1, method: 'cash' })
  assert.equal(result.status, 201)
  assert.equal(result.body.remaining, 0.2)
  assert.equal(paymentStatus, 'pending')
  result = await request('/api/invoices/1/payments', { amount: 0.21, method: 'card' })
  assert.equal(result.status, 409)
  assert.match(result.body.error, /EUR/)
  assert.equal(paidCents, 10)
  result = await request('/api/invoices/1/payments', { amount: 0.2, method: 'card' })
  assert.equal(result.status, 201)
  assert.equal(result.body.remaining, 0)
  assert.equal(paymentStatus, 'paid')
  assert.equal((await request('/api/invoices/1/payments', { amount: 0.01, method: 'cash' })).status, 409)
  invoiceForPayment = null
  assert.equal((await request('/api/invoices/1/payments', { amount: 1, method: 'cash' })).status, 404)
})

test('employees cannot select another location or edit shared products', async () => {
  try {
    for (const role of ['warehouse', 'sales']) {
      testActor = { id: 2, role, location_id: 1, central_location_id: 1 }
      assert.equal((await request('/api/products', {}, 'POST')).status, role === 'warehouse' ? 400 : 403)
      assert.equal((await request('/api/products', undefined, 'GET', { 'X-ERP-Location': '2' })).status, 403)
    }
    testActor = { id: 1, role: 'manager', central_location_id: 1 }
    assert.equal((await request('/api/products', {}, 'POST', { 'X-ERP-Location': '2' })).status, 400)
    assert.equal((await request('/api/products', {}, 'POST', { 'X-ERP-Location': '999' })).status, 403)
  } finally {
    testActor = { id: 1, role: 'admin', central_location_id: 1 }
  }
})

test('receiving a purchase changes only its assigned location and rejects other employees', async () => {
  purchaseForReceipt = { id: 33, location_id: 2, order_number: 'PO-33', status: 'ordered' }
  testActor = { id: 2, role: 'warehouse', location_id: 1, central_location_id: 1 }
  try {
    queries = []
    assert.equal((await request('/api/purchases/33/receive', {})).status, 403)
    assert.equal(queries.some((entry) => entry.sql.includes('UPDATE location_stock')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
    testActor = { id: 3, role: 'warehouse', location_id: 2, central_location_id: 1 }
    queries = []
    assert.equal((await request('/api/purchases/33/receive', {})).status, 200)
    assert.deepEqual(queries.find((entry) => entry.sql.includes('UPDATE location_stock')).values, [2, 1, 2])
    assert.equal(queries.at(-1).sql, 'COMMIT')
  } finally {
    purchaseForReceipt = null
    testActor = { id: 1, role: 'admin', central_location_id: 1 }
  }
})

test('employees cannot ship a sale from a different location', async () => {
  saleForShipment = { id: 1, location_id: 2, order_number: 'SO-5', customer_id: null, customer_name: 'Customer', is_retail: true, status: 'pending', total: '25.00' }
  testActor = { id: 2, role: 'sales', location_id: 1, central_location_id: 1 }
  queries = []
  try {
    assert.equal((await request('/api/sales-orders/1/ship', { payment_method: 'cash' })).status, 403)
    assert.equal(queries.some((entry) => entry.sql.includes('UPDATE location_stock')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally {
    saleForShipment = null
    testActor = { id: 1, role: 'admin', central_location_id: 1 }
  }
})

test('a transfer uses the employee location as its source and rolls back on insufficient stock', async () => {
  testActor = { id: 2, role: 'warehouse', location_id: 1, central_location_id: 1 }
  const transfer = { product_id: 1, source_id: 2, destination_id: 2, quantity: 2 }
  try {
    queries = []
    assert.equal((await request('/api/stock-transfers', transfer)).status, 201)
    assert.deepEqual(queries.filter((entry) => entry.sql.includes('UPDATE location_stock')).map((entry) => entry.values), [[1, 1, -2]])
    assert.equal(queries.filter((entry) => entry.sql.includes('INSERT INTO stock_movements')).length, 1)
    assert.equal(queries.at(-1).sql, 'COMMIT')
    stockAvailable = false
    queries = []
    assert.equal((await request('/api/stock-transfers', transfer)).status, 409)
    assert.equal(queries.some((entry) => entry.sql.includes('INSERT INTO stock_transfers')), false)
    assert.equal(queries.at(-1).sql, 'ROLLBACK')
  } finally {
    stockAvailable = true
    testActor = { id: 1, role: 'admin', central_location_id: 1 }
  }
})
