export class LocationInventoryError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function validId(value) {
  return Number.isSafeInteger(Number(value)) && Number(value) > 0
}

function canWorkAt(actor, locationId) {
  return actor && (actor.role === 'admin' || actor.role === 'manager' ||
    (validId(actor.location_id) && Number(actor.location_id) === Number(locationId)))
}

async function lockProduct(client, productId) {
  const result = await client.query('SELECT id FROM products WHERE id = $1 FOR UPDATE', [productId])
  if (!result.rowCount) throw new LocationInventoryError(404, 'Продуктът не съществува.')
}

async function requireActiveLocations(client, locationIds) {
  const ids = [...new Set(locationIds.map(Number))].sort((a, b) => a - b)
  const result = await client.query(
    'SELECT id FROM locations WHERE id = ANY($1::bigint[]) AND active = true ORDER BY id FOR SHARE',
    [ids],
  )
  if (result.rowCount !== ids.length) throw new LocationInventoryError(400, 'Избраният обект не съществува или не е активен.')
}

async function addToStock(client, locationId, productId, change) {
  await client.query(
    `INSERT INTO location_stock (location_id, product_id, quantity)
     VALUES ($1, $2, 0) ON CONFLICT (location_id, product_id) DO NOTHING`,
    [locationId, productId],
  )
  const result = await client.query(
    `UPDATE location_stock SET quantity = quantity + $3, updated_at = now()
     WHERE location_id = $1 AND product_id = $2 AND quantity::bigint + $3 BETWEEN 0 AND 2147483647
     RETURNING quantity`,
    [locationId, productId, change],
  )
  if (!result.rowCount) throw new LocationInventoryError(409, 'Наличността в обекта е недостатъчна или твърде голяма.')
  return result.rows[0].quantity
}

async function recordMovement(client, productId, locationId, change, reason, reference) {
  const result = await client.query(
    `INSERT INTO stock_movements (product_id, location_id, quantity_change, reason, reference)
     VALUES ($1, $2, $3, $4, NULLIF($5, ''))
     RETURNING id, product_id, location_id, quantity_change, reason, reference, created_at::text`,
    [productId, locationId, change, reason, reference || ''],
  )
  return result.rows[0]
}

// Call these operations with a client inside a database transaction.
export async function adjustLocationStock(client, { actor, productId, locationId, change, reason, reference = '' }) {
  if (!validId(productId) || !validId(locationId) || !Number.isSafeInteger(change) || !change || Math.abs(change) > 2147483647 ||
      typeof reason !== 'string' || !reason.trim() || typeof reference !== 'string') {
    throw new LocationInventoryError(400, 'Изберете обект и продукт и въведете валидно количество и основание.')
  }
  if (!canWorkAt(actor, locationId)) throw new LocationInventoryError(403, 'Нямате право да променяте наличността в този обект.')
  await requireActiveLocations(client, [locationId])
  await lockProduct(client, productId)
  const quantity = await addToStock(client, locationId, productId, change)
  const movement = await recordMovement(client, productId, locationId, change, reason.trim(), reference.trim())
  return { ...movement, stock: quantity }
}

export async function createLocationStocktake(client, { actor, locationId, items }) {
  if (!validId(locationId) || !actor || !validId(actor.id) || !Array.isArray(items) || !items.length || items.length > 500) {
    throw new LocationInventoryError(400, 'Изберете обект и добавете от 1 до 500 продукта за инвентаризация.')
  }
  if (!canWorkAt(actor, locationId)) throw new LocationInventoryError(403, 'Нямате право да правите инвентаризация в този обект.')

  const normalized = items.map((item) => ({
    productId: Number(item?.product_id),
    countedQuantity: item?.counted_quantity,
  }))
  if (normalized.some((item) => !validId(item.productId) ||
      !Number.isSafeInteger(item.countedQuantity) || item.countedQuantity < 0 || item.countedQuantity > 2147483647) ||
      new Set(normalized.map((item) => item.productId)).size !== normalized.length) {
    throw new LocationInventoryError(400, 'Проверете продуктите и въведете уникални, цели количества от 0 до 2147483647.')
  }

  await requireActiveLocations(client, [locationId])
  const productIds = normalized.map((item) => item.productId).sort((a, b) => a - b)
  const products = await client.query(
    'SELECT id FROM products WHERE id = ANY($1::bigint[]) ORDER BY id FOR UPDATE',
    [productIds],
  )
  if (products.rowCount !== productIds.length) throw new LocationInventoryError(404, 'Един или повече продукти не съществуват.')

  const created = await client.query(
    'INSERT INTO stocktakes (location_id, created_by) VALUES ($1, $2) RETURNING id',
    [locationId, actor.id],
  )
  const stocktakeId = created.rows[0].id
  for (const item of normalized) {
    const stock = await client.query(
      'SELECT quantity FROM location_stock WHERE location_id = $1 AND product_id = $2 FOR UPDATE',
      [locationId, item.productId],
    )
    const systemQuantity = stock.rowCount ? Number(stock.rows[0].quantity) : 0
    const difference = item.countedQuantity - systemQuantity
    if (difference) {
      await adjustLocationStock(client, {
        actor,
        productId: item.productId,
        locationId,
        change: difference,
        reason: 'Инвентаризация',
        reference: `Инвентаризация #${stocktakeId}`,
      })
    }
    await client.query(
      `INSERT INTO stocktake_items (stocktake_id, product_id, system_quantity, counted_quantity, difference)
       VALUES ($1, $2, $3, $4, $5)`,
      [stocktakeId, item.productId, systemQuantity, item.countedQuantity, difference],
    )
  }

  const header = await client.query(
    `SELECT st.id, st.location_id, l.name AS location_name, st.created_by, u.name AS created_by_name, st.created_at::text
     FROM stocktakes st JOIN locations l ON l.id = st.location_id JOIN erp_users u ON u.id = st.created_by
     WHERE st.id = $1`,
    [stocktakeId],
  )
  const detail = await client.query(
    `SELECT si.product_id, p.name AS product_name, p.sku, si.system_quantity, si.counted_quantity, si.difference
     FROM stocktake_items si JOIN products p ON p.id = si.product_id
     WHERE si.stocktake_id = $1 ORDER BY p.name, p.id`,
    [stocktakeId],
  )
  return { ...header.rows[0], items: detail.rows }
}

export async function transferLocationStock(client, { actor, productId, sourceId, destinationId, quantity }) {
  if (!validId(productId) || !validId(sourceId) || !validId(destinationId) ||
      Number(sourceId) === Number(destinationId) || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 2147483647 ||
      !actor || !validId(actor.id)) {
    throw new LocationInventoryError(400, 'Изберете различни обекти, продукт и положително цяло количество.')
  }
  if (!canWorkAt(actor, sourceId)) throw new LocationInventoryError(403, 'Нямате право да изпращате стоки от този обект.')
  await requireActiveLocations(client, [sourceId, destinationId])
  await lockProduct(client, productId)
  await addToStock(client, sourceId, productId, -quantity)
  const transfer = await client.query(
    `INSERT INTO stock_transfers (source_location_id, destination_location_id, product_id, quantity, created_by, status)
     VALUES ($1, $2, $3, $4, $5, 'in_transit') RETURNING id, created_at::text`,
    [sourceId, destinationId, productId, quantity, actor.id],
  )
  const reference = `Трансфер #${transfer.rows[0].id}`
  await recordMovement(client, productId, sourceId, -quantity, 'Изпратен трансфер', reference)
  return {
    ...transfer.rows[0],
    source_location_id: Number(sourceId),
    destination_location_id: Number(destinationId),
    product_id: Number(productId),
    quantity,
    status: 'in_transit',
    received_at: null,
  }
}

export async function receiveLocationTransfer(client, { actor, transferId, locationId }) {
  if (!validId(transferId) || !validId(locationId) || !actor || !validId(actor.id)) {
    throw new LocationInventoryError(400, 'Изберете валиден трансфер и обект.')
  }
  // The row lock makes a concurrent second receipt wait and then see the new status.
  const found = await client.query(
    'SELECT id, source_location_id, destination_location_id, product_id, quantity, status, created_at::text FROM stock_transfers WHERE id = $1 FOR UPDATE',
    [transferId],
  )
  if (!found.rowCount) throw new LocationInventoryError(404, 'Трансферът не съществува.')
  const transfer = found.rows[0]
  const destinationId = Number(transfer.destination_location_id)
  const productId = Number(transfer.product_id)
  if (Number(locationId) !== destinationId || !canWorkAt(actor, destinationId)) {
    throw new LocationInventoryError(403, 'Трансферът може да бъде приет само в получаващия обект.')
  }
  if (transfer.status !== 'in_transit') throw new LocationInventoryError(409, 'Трансферът вече е приет.')
  await requireActiveLocations(client, [destinationId])
  await lockProduct(client, productId)
  await addToStock(client, destinationId, productId, transfer.quantity)
  const received = await client.query(
    "UPDATE stock_transfers SET status = 'received', received_at = now(), received_by = $2 WHERE id = $1 RETURNING received_at::text",
    [transferId, actor.id],
  )
  await recordMovement(client, productId, destinationId, transfer.quantity, 'Получен трансфер', 'Трансфер #' + transfer.id)
  return {
    id: transfer.id,
    source_location_id: Number(transfer.source_location_id),
    destination_location_id: destinationId,
    product_id: productId,
    quantity: transfer.quantity,
    created_at: transfer.created_at,
    status: 'received',
    received_at: received.rows[0].received_at,
  }
}
