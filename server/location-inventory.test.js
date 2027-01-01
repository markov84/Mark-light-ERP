import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { PGlite } from '@electric-sql/pglite'
import { adjustLocationStock, createLocationStocktake, receiveLocationTransfer, transferLocationStock } from './location-inventory.js'

const db = new PGlite()
const client = {
  async query(sql, values) {
    const result = await db.query(sql, values)
    return { ...result, rowCount: result.rows.length || result.affectedRows || 0 }
  },
}
const admin = { id: 1, role: 'admin' }
const employee = { id: 3, role: 'warehouse', location_id: 2 }
let migration
let receivingMigration
let stocktakingMigration

async function transaction(action) {
  await db.exec('BEGIN')
  try {
    const result = await action()
    await db.exec('COMMIT')
    return result
  } catch (error) {
    await db.exec('ROLLBACK')
    throw error
  }
}

async function stockRows(productId) {
  return (await db.query('SELECT location_id::int, quantity FROM location_stock WHERE product_id = $1 ORDER BY location_id', [productId])).rows
}

before(async () => {
  await db.exec(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'))
  await db.exec("INSERT INTO products (name, sku, category, stock, price) VALUES ('Test', 'TEST', 'Test', 7, 12)")
  await db.exec("INSERT INTO erp_users (name, email, password_hash, role) VALUES ('Admin', 'admin@example.test', 'dummy', 'admin')")
  await db.exec("INSERT INTO erp_users (name, email, password_hash, role) VALUES ('Staff', 'staff@example.test', 'dummy', 'warehouse')")
  await db.exec("INSERT INTO suppliers (name) VALUES ('Test supplier')")
  await db.exec("INSERT INTO sales_orders (order_number, customer_name, status) VALUES ('SO-OLD-1', 'Test', 'pending'), ('SO-OLD-2', 'Test', 'shipped')")
  await db.exec("INSERT INTO purchase_orders (order_number, supplier_id, status) VALUES ('PO-OLD-1', 1, 'ordered'), ('PO-OLD-2', 1, 'received')")
  migration = await readFile(new URL('../database/locations.sql', import.meta.url), 'utf8')
  receivingMigration = await readFile(new URL('../database/transfer-receiving.sql', import.meta.url), 'utf8')
  stocktakingMigration = await readFile(new URL('../database/stocktaking.sql', import.meta.url), 'utf8')
})

after(async () => { await db.close() })

test('migration is guarded and initializes current stock at the central warehouse', async () => {
  await assert.rejects(db.exec(migration), /requires explicit approval/)
  await db.exec("ROLLBACK; SET mark_light.allow_location_migration = 'approved'")
  await db.exec(migration)
  await db.exec("INSERT INTO locations (code, name) VALUES ('shop1', 'Test Shop')")
  await db.exec("INSERT INTO erp_users (name, email, password_hash, role, location_id) VALUES ('Employee', 'employee@example.test', 'dummy', 'warehouse', 2)")
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 7 }])
  assert.deepEqual((await db.query('SELECT role, location_id::int FROM erp_users ORDER BY id')).rows, [
    { role: 'admin', location_id: null }, { role: 'warehouse', location_id: 1 }, { role: 'warehouse', location_id: 2 },
  ])
  for (const table of ['sales_orders', 'purchase_orders']) {
    assert.deepEqual((await db.query(`SELECT location_id::int FROM ${table} ORDER BY id`)).rows, [{ location_id: 1 }, { location_id: null }])
  }
})

test('receiving migration keeps completed transfers received and can be repeated', async () => {
  await db.exec('INSERT INTO stock_transfers (source_location_id, destination_location_id, product_id, quantity, created_by) VALUES (1, 2, 1, 1, 1)')
  await db.exec(receivingMigration)
  await db.exec(receivingMigration)
  const legacy = (await db.query('SELECT status, received_at = created_at AS backfilled, received_by FROM stock_transfers')).rows
  assert.deepEqual(legacy, [{ status: 'received', backfilled: true, received_by: null }])
  await assert.rejects(transaction(() => receiveLocationTransfer(client, { actor: admin, transferId: 1, locationId: 2 })), error => error.status === 409)
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 7 }])
})

test('transfers and adjustments update the correct locations and aggregate stock', async () => {
  const sent = await transaction(() => transferLocationStock(client, { actor: admin, productId: 1, sourceId: 1, destinationId: 2, quantity: 4 }))
  const receive = (actor, locationId, transferId = sent.id) => transaction(() => receiveLocationTransfer(client, { actor, transferId, locationId }))
  assert.equal(sent.status, 'in_transit')
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 3 }])
  assert.equal((await db.query('SELECT stock FROM products WHERE id = 1')).rows[0].stock, 3)

  // Wrong working location, or an employee assigned elsewhere.
  for (const [actor, locationId] of [[admin, 1], [employee, 1], [{ id: 2, role: 'warehouse', location_id: 1 }, 2]]) {
    await assert.rejects(receive(actor, locationId), error => error.status === 403)
  }
  await assert.rejects(receive(admin, 2, 999), error => error.status === 404)
  await assert.rejects(transaction(async () => {
    await receiveLocationTransfer(client, { actor: employee, transferId: sent.id, locationId: 2 })
    throw new Error('test rollback')
  }), /test rollback/)
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 3 }])
  assert.equal((await db.query('SELECT status FROM stock_transfers WHERE id = $1', [sent.id])).rows[0].status, 'in_transit')

  const received = await receive(employee, 2)
  assert.equal(received.status, 'received')
  assert.ok(received.received_at)
  await assert.rejects(receive(employee, 2), error => error.status === 409)
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 3 }, { location_id: 2, quantity: 4 }])
  assert.equal((await db.query('SELECT stock FROM products WHERE id = 1')).rows[0].stock, 7)
  assert.equal((await db.query('SELECT received_by::int FROM stock_transfers WHERE id = $1', [sent.id])).rows[0].received_by, 3)
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM stock_movements WHERE reference LIKE $1', ['%#' + sent.id])).rows[0].count, 2)
  await transaction(() => adjustLocationStock(client, { actor: employee, locationId: 2, productId: 1, change: -3, reason: 'Sale' }))
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 3 }, { location_id: 2, quantity: 1 }])
  assert.equal((await db.query('SELECT stock FROM products WHERE id = 1')).rows[0].stock, 4)
})

test('stocktakes reconcile counted quantities and retain an auditable record', async () => {
  await db.exec(stocktakingMigration)
  await db.exec(stocktakingMigration)
  const before = await stockRows(1)
  await assert.rejects(transaction(() => createLocationStocktake(client, {
    actor: { id: 2, role: 'warehouse', location_id: 1 }, locationId: 2, items: [{ product_id: 1, counted_quantity: 3 }],
  })), error => error.status === 403)
  await assert.rejects(transaction(() => createLocationStocktake(client, {
    actor: employee, locationId: 2, items: [{ product_id: 1, counted_quantity: 3 }, { product_id: 1, counted_quantity: 4 }],
  })), error => error.status === 400)
  assert.deepEqual(await stockRows(1), before)

  const first = await transaction(() => createLocationStocktake(client, {
    actor: employee, locationId: 2, items: [{ product_id: 1, counted_quantity: 5 }],
  }))
  assert.equal(first.location_name, 'Test Shop')
  assert.equal(first.created_by_name, 'Employee')
  assert.deepEqual(first.items, [{
    product_id: 1, product_name: 'Test', sku: 'TEST',
    system_quantity: 1, counted_quantity: 5, difference: 4,
  }])
  assert.deepEqual(await stockRows(1), [{ location_id: 1, quantity: 3 }, { location_id: 2, quantity: 5 }])

  const second = await transaction(() => createLocationStocktake(client, {
    actor: employee, locationId: 2, items: [{ product_id: 1, counted_quantity: 1 }],
  }))
  assert.equal(second.items[0].difference, -4)
  assert.deepEqual(await stockRows(1), before)
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM stocktakes')).rows[0].count, 2)
})

test('unauthorized, insufficient and rolled-back transfers do not change balances', async () => {
  const before = await stockRows(1)
  await assert.rejects(transaction(() => adjustLocationStock(client, { actor: employee, locationId: 1, productId: 1, change: -1, reason: 'Sale' })), error => error.status === 403)
  await assert.rejects(transaction(() => transferLocationStock(client, { actor: admin, productId: 1, sourceId: 2, destinationId: 1, quantity: 5 })), error => error.status === 409)
  await assert.rejects(transaction(async () => {
    await transferLocationStock(client, { actor: admin, productId: 1, sourceId: 1, destinationId: 2, quantity: 1 })
    throw new Error('test rollback')
  }), /test rollback/)
  assert.deepEqual(await stockRows(1), before)
  assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM stock_transfers')).rows[0].count, 2)
})

test('the total cannot be changed directly and migration repeats do not duplicate stock', async () => {
  await assert.rejects(db.exec('UPDATE products SET stock = 100 WHERE id = 1'), /Stock must be changed/)
  await db.exec("INSERT INTO products (name, sku, category, stock, price) VALUES ('Second', 'TEST2', 'Test', 0, 5)")
  await transaction(() => adjustLocationStock(client, { actor: employee, locationId: 2, productId: 2, change: 6, reason: 'Opening' }))
  await db.exec(migration)
  assert.deepEqual(await stockRows(2), [{ location_id: 2, quantity: 6 }])
  assert.deepEqual((await db.query('SELECT stock FROM products ORDER BY id')).rows, [{ stock: 4 }, { stock: 6 }])
})
