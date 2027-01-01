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
  await addToStock(client, destinationId, productId, quantity)
  const transfer = await client.query(
    `INSERT INTO stock_transfers (source_location_id, destination_location_id, product_id, quantity, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, created_at::text`,
    [sourceId, destinationId, productId, quantity, actor.id],
  )
  const reference = `Трансфер #${transfer.rows[0].id}`
  await recordMovement(client, productId, sourceId, -quantity, 'Изпратен трансфер', reference)
  await recordMovement(client, productId, destinationId, quantity, 'Получен трансфер', reference)
  return {
    ...transfer.rows[0],
    source_location_id: Number(sourceId),
    destination_location_id: Number(destinationId),
    product_id: Number(productId),
    quantity,
  }
}
