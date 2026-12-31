import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import pg from 'pg'
import { transferLocationStock } from './location-inventory.js'

const testUrl = process.env.ERP_LOCAL_POSTGRES_TEST_URL

test('concurrent transfers cannot oversell stock in PostgreSQL', { skip: !testUrl }, async () => {
  const parsed = new URL(testUrl)
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname) ||
      parsed.pathname !== '/erp_location_test' || parsed.search) {
    throw new Error('ERP_LOCAL_POSTGRES_TEST_URL must identify the local erp_location_test database')
  }
  const schema = `erp_test_${randomUUID().replaceAll('-', '')}`
  const pool = new pg.Pool({ connectionString: testUrl, max: 3 })
  const setup = await pool.connect()
  let created = false
  try {
    await setup.query(`CREATE SCHEMA "${schema}"`)
    created = true
    await setup.query(`SET search_path TO "${schema}"`)
    await setup.query(await readFile(new URL('../database/schema.sql', import.meta.url), 'utf8'))
    await setup.query("INSERT INTO products (name, sku, category, stock, price) VALUES ('Test', 'TEST', 'Test', 7, 12)")
    await setup.query("INSERT INTO erp_users (name, email, password_hash, role) VALUES ('Admin', 'admin@example.test', 'dummy', 'admin')")
    await setup.query("SET mark_light.allow_location_migration = 'approved'")
    await setup.query(await readFile(new URL('../database/locations.sql', import.meta.url), 'utf8'))
    await setup.query("INSERT INTO locations (code, name) VALUES ('shop1', 'Shop 1'), ('shop2', 'Shop 2')")

    async function transfer(destinationId) {
      const client = await pool.connect()
      try {
        await client.query(`SET search_path TO "${schema}"`)
        await client.query('BEGIN')
        await transferLocationStock(client, {
          actor: { id: 1, role: 'admin' }, productId: 1, sourceId: 1, destinationId, quantity: 5,
        })
        await client.query('COMMIT')
      } catch (error) {
        await client.query('ROLLBACK')
        throw error
      } finally {
        client.release()
      }
    }

    const results = await Promise.allSettled([transfer(2), transfer(3)])
    assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
    const rejected = results.find((result) => result.status === 'rejected')
    assert.equal(rejected?.reason.status, 409)
    const balances = await setup.query('SELECT location_id::int, quantity FROM location_stock ORDER BY location_id')
    assert.equal(balances.rows.find((row) => row.location_id === 1).quantity, 2)
    assert.equal(balances.rows.reduce((sum, row) => sum + row.quantity, 0), 7)
    assert.equal((await setup.query('SELECT stock FROM products WHERE id = 1')).rows[0].stock, 7)
    assert.equal((await setup.query('SELECT COUNT(*)::int AS count FROM stock_transfers')).rows[0].count, 1)
    assert.equal((await setup.query('SELECT COUNT(*)::int AS count FROM stock_movements')).rows[0].count, 2)
  } finally {
    try {
      if (created) await setup.query(`DROP SCHEMA "${schema}" CASCADE`)
    } finally {
      setup.release()
      await pool.end()
    }
  }
})
