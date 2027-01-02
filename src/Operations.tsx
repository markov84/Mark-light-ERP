import { useEffect, useState } from 'react'
import { Camera, Check, FileText, Pencil, Plus, Printer, RotateCw, Trash2, Truck, X } from 'lucide-react'
import { createPortal } from 'react-dom'
import ProductImage from './ProductImage'
import ProductFormFields from './ProductFormFields'
import { addProductImageToPayload, readProductForm } from './ProductFormUtils'
import ProductCodeScanner from './ProductCodeScanner'
import DataTable from './DataTable'
import { apiFetch as fetch } from './api'
import logo from './assets/mark-light-logo.png'

type Id = string | number
type Location = { id: Id; name: string; is_central: boolean }
type Product = { id: Id; name: string; sku: string; category?: string; barcode?: string | null; stock: number; price: number; low_stock_threshold?: number; wattage?: number | null; voltage?: string | null; color_temperature?: string | number | null; color?: string | null; warranty_months?: number | null; image_url?: string | null; locations?: { id: Id; name: string; stock: number }[] }
type Customer = { id: Id; name: string; company: string }
type Supplier = { id: Id; name: string; company_name: string | null; email: string | null; phone: string | null; vat_number: string | null; address: string | null }
type OrderItem = { product_id: Id; product_name: string; sku: string; quantity: number; unit_cost?: number; unit_price?: number; line_total: number }
type PurchaseDocument = { id: Id; file_name: string; content_type: string; url: string; created_at: string }
type PurchaseDocumentUpload = { file_name: string; data_url: string; size: number }
type Purchase = { id: Id; number: string; supplier_id: Id; supplier_name: string; supplier_company_name: string | null; status: string; order_date: string; expected_date: string | null; received_at: string | null; notes: string | null; total: number; items: OrderItem[]; documents?: PurchaseDocument[]; location_id: Id | null; location_name: string | null }
type SalesOrder = { id: Id; number: string; customer_name: string; is_retail: boolean; status: string; order_date: string; shipped_at: string | null; total: number; invoice_id: Id | null; location_name: string | null }
type Movement = { id: Id; product_name: string; product_id: Id; image_url: string | null; sku: string; barcode: string | null; quantity_change: number; reason: string; reference: string | null; created_at: string; location_name: string | null }
type StockTransfer = {
  id: Id
  product_id: Id
  product_name: string
  sku: string
  quantity: number
  source_location_id: Id
  source_location_name: string
  destination_location_id: Id
  destination_location_name: string
  created_at: string
  status: 'in_transit' | 'received'
  received_at: string | null
}
type StockTransferResponse = Pick<StockTransfer, 'id' | 'product_id' | 'quantity' | 'source_location_id' | 'destination_location_id' | 'created_at' | 'status' | 'received_at'>
type StocktakeItem = { product_id: Id; product_name: string; sku: string; system_quantity: number; counted_quantity: number; difference: number }
type Stocktake = { id: Id; location_id: Id; location_name: string; created_by: Id; created_by_name: string; created_at: string; items: StocktakeItem[] }
type StocktakeDraftLine = { product_id: string; product_name: string; sku: string; system_quantity: number; counted_quantity: number }
type FinanceData = {
  summary: { received_this_month: number; receivables: number; purchases_this_month: number; expenses_this_month: number }
  payments: { id: Id; amount: number; payment_date: string; method: string; invoice_number: string | null; order_number: string | null; customer_name: string }[]
  expenses: { id: Id; description: string; category: string; amount: number; expense_date: string; payment_method: string; supplier_name: string | null }[]
}
type ReportData = {
  summary: { orders_this_month: number; invoiced_this_month: number; received_this_month: number; expenses_this_month: number; low_stock_count: number }
  monthly: { month: string; invoiced: number; received: number; expenses: number }[]
  low_stock: (Product & { location_id: Id; location_name: string })[]
  top_products: { id: Id; name: string; sku: string; image_url: string | null; units_sold: number; sales_total: number }[]
}
type LineDraft = { product_id: string; product_name?: string; sku?: string; quantity: number; unit_price: number }

function supplierLabel(supplier: Supplier) {
  return supplier.company_name
    ? `${supplier.company_name} · МОЛ: ${supplier.name}`
    : supplier.name
}

function purchaseSupplierLabel(purchase: Purchase) {
  return purchase.supplier_company_name
    ? `${purchase.supplier_company_name} · МОЛ: ${purchase.supplier_name}`
    : purchase.supplier_name
}
type CustomerMode = 'anonymous' | 'named' | 'registered'

function blobAsDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Снимката не може да бъде прочетена.'))
    reader.onerror = () => reject(new Error('Снимката не може да бъде прочетена.'))
    reader.readAsDataURL(blob)
  })
}

async function preparePurchasePhoto(file: File): Promise<PurchaseDocumentUpload> {
  let bitmap: ImageBitmap | null = null
  let image: HTMLImageElement | null = null
  let imageUrl = ''
  try {
    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(file)
      } catch {
        bitmap = null
      }
    }
    if (!bitmap) {
      imageUrl = URL.createObjectURL(file)
      image = new Image()
      try {
        await new Promise<void>((resolve, reject) => {
          image!.onload = () => resolve()
          image!.onerror = () => reject(new Error('decode'))
          image!.src = imageUrl
        })
      } catch {
        throw new Error(`Снимката „${file.name}“ не може да се отвори. Изберете JPEG, PNG или WebP.`)
      }
    }

    const width = bitmap?.width ?? image?.naturalWidth ?? 0
    const height = bitmap?.height ?? image?.naturalHeight ?? 0
    if (!width || !height) throw new Error(`Размерът на снимката „${file.name}“ не може да бъде прочетен.`)
    const maxDimension = 2200
    const scale = Math.min(1, maxDimension / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * scale)
    canvas.height = Math.round(height * scale)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Снимката не може да бъде обработена.')
    context.drawImage(bitmap || image!, 0, 0, canvas.width, canvas.height)

    let blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.84))
    for (const quality of [0.76, 0.68, 0.6]) {
      if (!blob || blob.size <= 2 * 1024 * 1024) break
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
    }
    if (!blob) throw new Error(`Снимката „${file.name}“ не може да бъде обработена.`)
    if (blob.size > 2 * 1024 * 1024) throw new Error(`Снимката „${file.name}“ остава над 2 MB след компресиране.`)
    const baseName = file.name.replace(/\.[^.]+$/, '').slice(0, 220) || 'dostavka'
    return { file_name: `${baseName}.jpg`, data_url: await blobAsDataUrl(blob), size: blob.size }
  } finally {
    bitmap?.close()
    if (imageUrl) URL.revokeObjectURL(imageUrl)
  }
}

const money = (value: number) => new Intl.NumberFormat('bg-BG', { style: 'currency', currency: 'EUR', maximumFractionDigits: 2 }).format(Number(value) || 0)
const dateLabel = (value: string | null) => value ? new Intl.DateTimeFormat('bg-BG', { day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(value)) : '—'
const transferDateLabel = (value: string) => new Intl.DateTimeFormat('bg-BG', { day: '2-digit', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value))
const transferStatusLabels: Record<StockTransfer['status'], string> = { in_transit: 'На път', received: 'Приет' }
const labels: Record<string, string> = { pending: 'Очаква', ordered: 'Очаква доставка', received: 'Получена', shipped: 'Изпратена', cancelled: 'Отказана' }

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init)
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(response.ok ? 'Сървърът върна неочакван отговор.' : `Сървърът не отговори успешно (${response.status}). Опитайте отново.`)
  }
  let body: { error?: string }
  try {
    body = await response.json() as { error?: string }
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Сървърът върна невалиден отговор. Опитайте отново.')
    throw error
  }
  if (!response.ok) throw new Error(body.error || 'Заявката не беше изпълнена.')
  return body as T
}

export default function Operations({
  section,
  apiState,
  products,
  customers,
  search,
  onChanged,
  locations,
  locationId,
  imageMaxMb,
  canManageLocations,
  canRegisterProducts,
  canManageSuppliers,
}: {
  section: string
  apiState: 'loading' | 'demo' | 'connected' | 'error'
  products: Product[]
  customers: Customer[]
  search: string
  onChanged: () => void
  locations: Location[]
  locationId: string
  imageMaxMb: number
  canManageLocations: boolean
  canRegisterProducts: boolean
  canManageSuppliers: boolean
}) {
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [sales, setSales] = useState<SalesOrder[]>([])
  const [movements, setMovements] = useState<Movement[]>([])
  const [transfers, setTransfers] = useState<StockTransfer[]>([])
  const [stocktakes, setStocktakes] = useState<Stocktake[]>([])
  const [transferReceipt, setTransferReceipt] = useState<StockTransfer | null>(null)
  const [stocktakePrint, setStocktakePrint] = useState<Stocktake | null>(null)
  const [scannedProducts, setScannedProducts] = useState<Product[]>([])
  const [finance, setFinance] = useState<FinanceData | null>(null)
  const [reports, setReports] = useState<ReportData | null>(null)
  const [modal, setModal] = useState(false)
  const [editingSupplier, setEditingSupplier] = useState<Supplier | null>(null)
  const [editingPurchase, setEditingPurchase] = useState<Purchase | null>(null)
  const [supplierToDelete, setSupplierToDelete] = useState<Supplier | null>(null)
  const [purchaseFiles, setPurchaseFiles] = useState<File[]>([])
  const [purchaseDetail, setPurchaseDetail] = useState<Purchase | null>(null)
  const [inventoryModal, setInventoryModal] = useState<'location' | 'transfer' | 'stocktake' | null>(null)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [lines, setLines] = useState<LineDraft[]>([])
  const [stockProductId, setStockProductId] = useState('')
  const [stocktakeLines, setStocktakeLines] = useState<StocktakeDraftLine[]>([])
  const [stocktakeProductId, setStocktakeProductId] = useState('')
  const [inventoryLookupProductId, setInventoryLookupProductId] = useState('')
  const [scanFeedback, setScanFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const [pendingProductCode, setPendingProductCode] = useState('')
  const [catalogProductToAdd, setCatalogProductToAdd] = useState<Product | null>(null)
  const [scannedProductModal, setScannedProductModal] = useState(false)
  const [scannedProductBusy, setScannedProductBusy] = useState(false)
  const [scannedProductError, setScannedProductError] = useState('')
  const [scannedProductMessage, setScannedProductMessage] = useState('')
  const [productScanBusy, setProductScanBusy] = useState(false)
  const [customerMode, setCustomerMode] = useState<CustomerMode>('anonymous')
  const [retailToComplete, setRetailToComplete] = useState<SalesOrder | null>(null)
  const maxOrderRows = section === 'purchases' ? 100 : 25

  useEffect(() => {
    let active = true
    async function load() {
      if (apiState !== 'connected') return
      setLoading(true)
      setError('')
      try {
        if (section === 'suppliers') setSuppliers(await requestJson<Supplier[]>('/api/suppliers'))
        if (section === 'purchases') {
          const [purchaseRows, supplierRows] = await Promise.all([
            requestJson<Purchase[]>('/api/purchases'),
            requestJson<Supplier[]>('/api/suppliers'),
          ])
          setPurchases(purchaseRows)
          setSuppliers(supplierRows)
        }
        if (section === 'sales') setSales(await requestJson<SalesOrder[]>('/api/sales-orders'))
        if (section === 'inventory') {
          const [movementRows, transferRows, stocktakeRows] = await Promise.all([
            requestJson<Movement[]>('/api/stock-movements'),
            requestJson<StockTransfer[]>('/api/stock-transfers'),
            requestJson<Stocktake[]>('/api/stocktakes'),
          ])
          setMovements(movementRows)
          setTransfers(transferRows)
          setStocktakes(stocktakeRows)
        }
        if (section === 'finance') {
          const [financeRows, supplierRows] = await Promise.all([
            requestJson<FinanceData>('/api/finance'),
            requestJson<Supplier[]>('/api/suppliers'),
          ])
          setFinance(financeRows)
          setSuppliers(supplierRows)
        }
        if (section === 'reports') setReports(await requestJson<ReportData>('/api/reports'))
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Данните не могат да бъдат заредени.')
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [apiState, reloadKey, section])

  function openModal() {
    setError('')
    setEditingSupplier(null)
    setEditingPurchase(null)
    setPurchaseFiles([])
    if (section === 'sales' || section === 'purchases') setLines([])
    if (section === 'inventory') setStockProductId('')
    setScanFeedback(null)
    if (section === 'sales') setCustomerMode('anonymous')
    setModal(true)
  }

  function editPurchase(purchase: Purchase) {
    if (!['ordered', 'received'].includes(purchase.status)) return
    setError('')
    setScanFeedback(null)
    setEditingPurchase(purchase)
    setPurchaseFiles([])
    setLines(purchase.items.map((item) => ({
      product_id: String(item.product_id),
      product_name: item.product_name,
      sku: item.sku,
      quantity: item.quantity,
      unit_price: Number(item.unit_cost ?? 0),
    })))
    setPurchaseDetail(null)
    setModal(true)
  }

  function addPurchaseFiles(event: React.ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const selected = Array.from(input.files || [])
    input.value = ''
    if (!selected.length) return
    if (selected.some((file) => !file.type.startsWith('image/') && !/\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/i.test(file.name))) {
      setError('Изберете само файлове със снимки.')
      return
    }
    const merged = [...purchaseFiles]
    for (const file of selected) {
      if (!merged.some((existing) => existing.name === file.name && existing.size === file.size && existing.lastModified === file.lastModified)) {
        merged.push(file)
      }
    }
    if (merged.length + (editingPurchase?.documents?.length || 0) > 20) {
      setError('Към една доставка могат да се прикачат до 20 снимки.')
      return
    }
    setPurchaseFiles(merged)
    setError('')
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    let url = ''
    let method = 'POST'
    let body: Record<string, unknown> = {}
    if (section === 'suppliers') {
      url = editingSupplier ? `/api/suppliers/${editingSupplier.id}` : '/api/suppliers'
      method = editingSupplier ? 'PUT' : 'POST'
      body = {
        name: form.get('name'),
        company_name: form.get('company_name'),
        email: form.get('email'),
        phone: form.get('phone'),
        vat_number: form.get('vat_number'),
        address: form.get('address'),
      }
    } else if (section === 'inventory') {
      url = '/api/stock-movements'
      body = {
        product_id: Number(form.get('product_id')),
        quantity_change: Number(form.get('quantity_change')),
        reason: form.get('reason'),
        reference: form.get('reference'),
      }
    } else if (section === 'purchases' || section === 'sales') {
      const items = lines.map((line) => ({
        product_id: Number(line.product_id),
        quantity: Number(line.quantity),
        [section === 'purchases' ? 'unit_cost' : 'unit_price']: Number(line.unit_price),
      }))
      url = section === 'purchases'
        ? editingPurchase ? `/api/purchases/${editingPurchase.id}` : '/api/purchases'
        : '/api/sales-orders'
      method = section === 'purchases' && editingPurchase ? 'PUT' : 'POST'
      body = section === 'purchases'
        ? { supplier_id: Number(form.get('supplier_id')), expected_date: form.get('expected_date') || null, notes: form.get('notes'), items }
        : { customer_mode: customerMode, customer_id: customerMode === 'registered' ? Number(form.get('customer_id')) : null, customer_name: customerMode === 'named' ? form.get('customer_name') : null, notes: form.get('notes'), items }
    } else if (section === 'finance') {
      url = '/api/expenses'
      body = {
        description: form.get('description'),
        category: form.get('category'),
        amount: Number(form.get('amount')),
        expense_date: form.get('expense_date') || null,
        supplier_id: form.get('supplier_id') ? Number(form.get('supplier_id')) : null,
        payment_method: form.get('payment_method'),
        notes: form.get('notes'),
      }
    }
    if (!url) return
    setBusy(true)
    setError('')
    try {
      if (section === 'purchases' && purchaseFiles.length) {
        const documents: PurchaseDocumentUpload[] = []
        let totalSize = 0
        for (const file of purchaseFiles) {
          const document = await preparePurchasePhoto(file)
          totalSize += document.size
          if (totalSize > 3 * 1024 * 1024) throw new Error('Общият размер на снимките трябва да е до 3 MB.')
          documents.push(document)
        }
        body.documents = documents.map(({ file_name, data_url }) => ({ file_name, data_url }))
      }
      await requestJson(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      setModal(false)
      setNotice(section === 'suppliers'
        ? editingSupplier ? 'Данните на доставчика са обновени.' : 'Доставчикът е добавен.'
        : section === 'purchases'
          ? editingPurchase ? `Доставка ${editingPurchase.number} е редактирана.` : 'Доставката е създадена.'
          : 'Записът е запазен успешно.')
      setEditingSupplier(null)
      setEditingPurchase(null)
      setPurchaseFiles([])
      setReloadKey((value) => value + 1)
      onChanged()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Записът не беше запазен.')
    } finally {
      setBusy(false)
    }
  }

  async function deleteSupplier(supplier: Supplier) {
    setBusy(true)
    setError('')
    try {
      await requestJson(`/api/suppliers/${supplier.id}`, { method: 'DELETE' })
      setSuppliers((current) => current.filter((item) => String(item.id) !== String(supplier.id)))
      setSupplierToDelete(null)
      setNotice(`Доставчикът „${supplier.company_name || supplier.name}“ е изтрит.`)
      setReloadKey((value) => value + 1)
      onChanged()
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : 'Доставчикът не беше изтрит.')
    } finally {
      setBusy(false)
    }
  }

  async function submitInventory(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (inventoryModal === 'stocktake' && !stocktakeReady) {
      setError('Добавете поне един продукт и проверете преброените количества.')
      return
    }
    const form = new FormData(event.currentTarget)
    const isLocation = inventoryModal === 'location'
    setBusy(true)
    setError('')
    try {
      if (isLocation) {
        await requestJson<Location>('/api/locations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: form.get('name') }),
        })
      } else if (inventoryModal === 'transfer') {
        const result = await requestJson<StockTransferResponse>('/api/stock-transfers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            product_id: Number(form.get('product_id')),
            destination_id: Number(form.get('destination_id')),
            quantity: Number(form.get('quantity')),
          }),
        })
        const productId = String(form.get('product_id'))
        const destinationId = String(form.get('destination_id'))
        const product = products.find((item) => String(item.id) === productId)
        const source = locations.find((location) => String(location.id) === locationId)
        const destination = locations.find((location) => String(location.id) === destinationId)
        const transfer = {
          ...result,
          product_name: product?.name || `Продукт #${productId}`,
          sku: product?.sku || '',
          source_location_name: source?.name || `Обект #${locationId}`,
          destination_location_name: destination?.name || `Обект #${destinationId}`,
        }
        setTransfers((current) => [transfer, ...current.filter((item) => String(item.id) !== String(transfer.id))])
        setTransferReceipt(transfer)
      } else {
        const stocktake = await requestJson<Stocktake>('/api/stocktakes', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            items: stocktakeLines.map((line) => ({
              product_id: Number(line.product_id),
              counted_quantity: line.counted_quantity,
            })),
          }),
        })
        setStocktakes((current) => [stocktake, ...current.filter((item) => String(item.id) !== String(stocktake.id))])
        setStocktakePrint(stocktake)
      }
      setInventoryModal(null)
      setNotice(isLocation ? 'Обектът е създаден.' : inventoryModal === 'transfer' ? 'Трансферът е изпратен и очаква приемане в получаващия обект.' : 'Инвентаризацията е записана и наличностите са обновени.')
      setReloadKey((value) => value + 1)
      onChanged()
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Операцията не беше записана.')
    } finally {
      setBusy(false)
    }
  }

  async function receiveTransfer(transfer: StockTransfer) {
    setBusy(true)
    setError('')
    try {
      const result = await requestJson<StockTransferResponse>('/api/stock-transfers/' + transfer.id + '/receive', { method: 'POST' })
      setTransfers((current) => current.map((item) => String(item.id) === String(transfer.id) ? { ...item, status: result.status, received_at: result.received_at } : item))
      setNotice('Трансфер № ' + transfer.id + ' е приет и наличността е обновена.')
      setReloadKey((value) => value + 1)
      onChanged()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Трансферът не беше приет.')
    } finally {
      setBusy(false)
    }
  }

  async function completeOrder(order: Purchase | SalesOrder, type: 'purchase' | 'sale', paymentMethod?: string) {
    setBusy(true)
    setError('')
    try {
      const result = await requestJson<{ invoice_number?: string | null }>(
        type === 'purchase' ? `/api/purchases/${order.id}/receive` : `/api/sales-orders/${order.id}/ship`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(paymentMethod ? { payment_method: paymentMethod } : {}) },
      )
      setRetailToComplete(null)
      setNotice(type === 'purchase'
        ? `Доставка ${order.number} е приета и наличностите са обновени.`
        : result.invoice_number
          ? `Поръчката е изпратена. Създадена е оперативна фактура ${result.invoice_number}.`
          : `Продажба ${order.number} е завършена без фактура. ${Number(order.total) > 0 ? 'Плащането е записано.' : 'Сумата е нула и няма записано плащане.'} Системата не издава касов бон.`)
      setReloadKey((value) => value + 1)
      onChanged()
    } catch (actionError) {
      setError(actionError instanceof Error ? actionError.message : 'Операцията не беше изпълнена.')
    } finally {
      setBusy(false)
    }
  }

  const canCreate = ['sales', 'purchases', 'inventory', 'finance'].includes(section) ||
    (section === 'suppliers' && canManageSuppliers)
  const availableProducts = [
    ...products,
    ...scannedProducts.filter((scanned) => !products.some((product) => String(product.id) === String(scanned.id))),
  ]
  const missingRequiredChoice = (['sales', 'purchases', 'inventory'].includes(section) && !availableProducts.length) ||
    (section === 'purchases' && !suppliers.length) || (section === 'sales' && customerMode === 'registered' && !customers.length) ||
    (['sales', 'purchases'].includes(section) && !lines.length)
  const title = section === 'sales' ? 'Поръчки от клиенти' : section === 'purchases' ? 'Доставки и приемане' : section === 'suppliers' ? 'Доставчици' : section === 'inventory' ? 'Складови движения' : section === 'finance' ? 'Финансов преглед' : 'Бизнес отчети'
  const addLabel = section === 'sales' ? 'Нова поръчка' : section === 'purchases' ? editingPurchase ? 'Редактиране на доставка' : 'Нова доставка' : section === 'suppliers' ? editingSupplier ? 'Редактиране на доставчик' : 'Нов доставчик' : section === 'inventory' ? 'Корекция на склад' : 'Нов разход'
  const supplierOptions: [string, string][] = [
    ['', 'Без доставчик'],
    ...suppliers.map((supplier): [string, string] => [String(supplier.id), supplierLabel(supplier)]),
  ]
  const matches = (...values: (string | null | undefined)[]) => {
    const term = search.trim().toLocaleLowerCase('bg-BG')
    return !term || values.some((value) => value?.toLocaleLowerCase('bg-BG').includes(term))
  }
  const visibleSuppliers = suppliers.filter((supplier) => matches(supplier.name, supplier.company_name, supplier.email, supplier.vat_number))
  const visiblePurchases = purchases.filter((order) => matches(order.number, order.supplier_name, order.status))
  const visibleSales = sales.filter((order) => matches(order.number, order.customer_name, order.status))
  const visibleTransfers = transfers.filter((transfer) => matches(transfer.id.toString(), transfer.product_name, transfer.sku, transfer.source_location_name, transfer.destination_location_name))
  const visibleMovements = movements.filter((movement) => matches(movement.product_name, movement.sku, movement.barcode, movement.reason, movement.reference))
  const visibleStocktakes = stocktakes.filter((stocktake) => String(stocktake.location_id) === locationId)
  const stockProduct = availableProducts.find((product) => String(product.id) === stockProductId)
  const stocktakeReady = stocktakeLines.length > 0 && stocktakeLines.every((line) =>
    Number.isSafeInteger(line.counted_quantity) && line.counted_quantity >= 0 && line.counted_quantity <= 2147483647)
  const localProducts = availableProducts.map((product) => ({
    ...product,
    stock: product.locations?.find((location) => String(location.id) === locationId)?.stock ?? 0,
  }))
  const inventoryStockProducts = localProducts.filter((product) =>
    matches(product.name, product.sku, product.barcode) &&
    (!inventoryLookupProductId || String(product.id) === inventoryLookupProductId))

  function exactProductMatch(list: Product[], code: string) {
    const normalized = code.trim().toLocaleLowerCase()
    return list.find((product) => product.barcode?.trim().toLocaleLowerCase() === normalized) ||
      list.find((product) => product.sku.trim().toLocaleLowerCase() === normalized)
  }

  function cacheScannedProduct(product: Product) {
    setScannedProducts((current) => [product, ...current.filter((item) => String(item.id) !== String(product.id))])
  }

  async function findProductByCode(code: string) {
    const localMatch = exactProductMatch(availableProducts, code)
    if (localMatch) return localMatch
    const matches = await requestJson<Product[]>(`/api/products?code=${encodeURIComponent(code)}`)
    return exactProductMatch(matches, code)
  }

  async function scanInventoryProduct(code: string, selectForStockForm = false) {
    if (productScanBusy) return
    setProductScanBusy(true)
    setScanFeedback(null)
    try {
      const product = await findProductByCode(code)
      if (!product) {
        setScanFeedback({ message: `Не е намерен продукт с код „${code}“.`, error: true })
        return
      }
      cacheScannedProduct(product)
      if (selectForStockForm) setStockProductId(String(product.id))
      else setInventoryLookupProductId(String(product.id))
      setScanFeedback({ message: `Намерен е продуктът „${product.name}“.`, error: false })
    } catch (scanError) {
      setScanFeedback({ message: scanError instanceof Error ? scanError.message : 'Продуктът не може да бъде намерен.', error: true })
    } finally {
      setProductScanBusy(false)
    }
  }

  function addStocktakeProduct(product: Product, scanned = true) {
    const productId = String(product.id)
    const existing = stocktakeLines.find((line) => line.product_id === productId)
    if (existing) {
      if (!scanned) {
        setScanFeedback({ message: `${product.name} вече е добавен в инвентаризацията.`, error: true })
        return
      }
      if (existing.counted_quantity >= 2147483647) {
        setScanFeedback({ message: 'Броят на продукта надхвърля допустимата наличност.', error: true })
        return
      }
      setStocktakeLines((current) => current.map((line) =>
        line.product_id === productId ? { ...line, counted_quantity: line.counted_quantity + 1 } : line))
      setScanFeedback({ message: `Броят на „${product.name}“ е увеличен с 1.`, error: false })
      return
    }
    if (stocktakeLines.length >= 500) {
      setScanFeedback({ message: 'В една инвентаризация могат да има най-много 500 продукта.', error: true })
      return
    }
    const systemQuantity = Number(product.locations?.find((location) => String(location.id) === locationId)?.stock ?? 0)
    setStocktakeLines((current) => [...current, {
      product_id: productId,
      product_name: product.name,
      sku: product.sku,
      system_quantity: systemQuantity,
      counted_quantity: scanned ? 1 : 0,
    }])
    setScanFeedback({ message: `${product.name} е добавен${scanned ? ' с отчетено количество 1' : ''}.`, error: false })
  }

  async function scanStocktakeProduct(code: string) {
    if (productScanBusy) return
    setProductScanBusy(true)
    setScanFeedback(null)
    try {
      const product = await findProductByCode(code)
      if (!product) {
        setScanFeedback({ message: `Не е намерен продукт с код „${code}“.`, error: true })
        return
      }
      cacheScannedProduct(product)
      addStocktakeProduct(product)
    } catch (scanError) {
      setScanFeedback({ message: scanError instanceof Error ? scanError.message : 'Продуктът не може да бъде намерен.', error: true })
    } finally {
      setProductScanBusy(false)
    }
  }

  function addScannedProduct(product: Product) {
    const productId = String(product.id)
    const existingIndex = lines.findIndex((line) => line.product_id === productId)
    const existing = lines[existingIndex]
    if (!existing && lines.length >= maxOrderRows) {
      setScanFeedback({ message: `В един документ могат да има най-много ${maxOrderRows} реда.`, error: true })
      return false
    }
    if (existing && existing.quantity >= 1000000) {
      setScanFeedback({ message: 'Максималното количество в един ред е 1 000 000 броя.', error: true })
      return false
    }
    const quantity = existing ? existing.quantity + 1 : 1
    setLines(existing
      ? lines.map((line, index) => index === existingIndex ? { ...line, quantity } : line)
      : [...lines, { product_id: productId, product_name: product.name, sku: product.sku, quantity: 1, unit_price: section === 'purchases' ? 0 : Number(product.price) }])
    setScanFeedback({
      message: section === 'purchases'
        ? `${product.name} е намерен в каталога и добавен към доставката. Количество: ${quantity} бр.`
        : `${product.name} е добавен към документа.`,
      error: false,
    })
    return true
  }

  async function scanOrderProduct(code: string) {
    if (productScanBusy) return
    setProductScanBusy(true)
    setScanFeedback(null)
    try {
      const product = await findProductByCode(code)
      if (product) {
        cacheScannedProduct(product)
        if (section === 'purchases' && canRegisterProducts) {
          if (lines.length >= maxOrderRows) {
            setScanFeedback({ message: `В един документ могат да има най-много ${maxOrderRows} реда.`, error: true })
            return
          }
          setPendingProductCode('')
          setCatalogProductToAdd(product)
          setScannedProductError('')
          setScannedProductMessage('Продуктът е намерен в каталога. Въведете количеството и доставната цена; няма да се създава дубликат.')
          setScannedProductModal(true)
          setScanFeedback({ message: `${product.name} е намерен в каталога. Попълнете количеството и доставната цена.`, error: false })
          return
        }
        addScannedProduct(product)
        return
      }
      if (section === 'purchases' && canRegisterProducts) {
        if (lines.length >= maxOrderRows) {
          setScanFeedback({ message: `В един документ могат да има най-много ${maxOrderRows} реда.`, error: true })
          return
        }
        setCatalogProductToAdd(null)
        setPendingProductCode(code)
        setScannedProductError('')
        setScannedProductMessage('')
        setScannedProductModal(true)
        setScanFeedback({ message: `Кодът „${code}“ е нов. Попълнете данните, за да го добавите към доставката.`, error: false })
        return
      }
      setScanFeedback({ message: `Не е намерен продукт с код „${code}“. Регистрирайте го в каталога или проверете кода.`, error: true })
    } catch (scanError) {
      setScanFeedback({ message: scanError instanceof Error ? scanError.message : 'Продуктът не може да бъде намерен.', error: true })
    } finally {
      setProductScanBusy(false)
    }
  }

  function openPurchaseProductForm() {
    if (!canRegisterProducts) return
    if (lines.length >= maxOrderRows) {
      setScanFeedback({ message: `В един документ могат да има най-много ${maxOrderRows} реда.`, error: true })
      return
    }
    setPendingProductCode('')
    setCatalogProductToAdd(null)
    setScannedProductError('')
    setScannedProductMessage('')
    setScannedProductModal(true)
  }

  async function scanPurchaseProductForForm(code: string) {
    if (productScanBusy) return
    setProductScanBusy(true)
    setScannedProductError('')
    setScannedProductMessage('')
    try {
      const product = await findProductByCode(code)
      if (product) {
        cacheScannedProduct(product)
        setCatalogProductToAdd(product)
        setPendingProductCode('')
        setScannedProductMessage('Продуктът е намерен в каталога. Данните му ще се използват без създаване на дубликат.')
      } else {
        setCatalogProductToAdd(null)
        setPendingProductCode(code)
        setScannedProductMessage('Няма такъв продукт в каталога. Кодът е попълнен като баркод; въведете останалите данни.')
      }
    } catch (scanError) {
      setScannedProductError(scanError instanceof Error ? scanError.message : 'Кодът не можа да бъде проверен в каталога.')
    } finally {
      setProductScanBusy(false)
    }
  }

  function appendPurchaseProduct(product: Product, quantity: number, unitCost: number) {
    if (lines.length >= maxOrderRows) {
      setScannedProductError(`В един документ могат да има най-много ${maxOrderRows} реда.`)
      return false
    }
    setLines((current) => [...current, {
      product_id: String(product.id),
      product_name: product.name,
      sku: product.sku,
      quantity,
      unit_price: unitCost,
    }])
    return true
  }

  async function submitScannedProduct(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    const quantity = Number(form.get('purchase_quantity'))
    const rawUnitCost = String(form.get('purchase_unit_cost') ?? '').trim()
    const unitCost = Number(rawUnitCost)
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000000) {
      setScannedProductError('Въведете цяло количество от 1 до 1 000 000 броя.')
      return
    }
    if (!rawUnitCost || !Number.isFinite(unitCost) || unitCost < 0 || unitCost > 9999999999.99 ||
        Math.round(unitCost * 100) > Math.floor(999999999999 / quantity) ||
        Math.abs(unitCost * 100 - Math.round(unitCost * 100)) > 0.000001) {
      setScannedProductError('Въведете цена с до 2 знака след запетаята и обща стойност до 9 999 999 999,99 EUR.')
      return
    }
    let submission: ReturnType<typeof readProductForm> | null = null
    if (!catalogProductToAdd) {
      try {
        submission = readProductForm(form, imageMaxMb)
      } catch (error) {
        setScannedProductError(error instanceof Error ? error.message : 'Проверете данните за продукта.')
        return
      }
    }
    setScannedProductBusy(true)
    setScannedProductError('')
    setScannedProductMessage('')
    try {
      if (catalogProductToAdd) {
        if (!appendPurchaseProduct(catalogProductToAdd, quantity, unitCost)) return
        setScannedProductModal(false)
        setCatalogProductToAdd(null)
        setPendingProductCode('')
        setScanFeedback({ message: `${catalogProductToAdd.name} от каталога е добавен с ${quantity} бр.`, error: false })
        return
      }
      if (!submission) throw new Error('Проверете данните за продукта.')
      await addProductImageToPayload(submission)
      const product = await requestJson<Product>('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...submission.body, stock: 0 }),
      })
      cacheScannedProduct(product)
      if (!appendPurchaseProduct(product, quantity, unitCost)) return
      setScannedProductModal(false)
      setPendingProductCode('')
      setScanFeedback({ message: `${product.name} е записан с ${quantity} бр. и добавен към доставката.`, error: false })
      onChanged()
    } catch (submitError) {
      setScannedProductError(submitError instanceof Error ? submitError.message : 'Новият продукт не беше записан.')
    } finally {
      setScannedProductBusy(false)
    }
  }

  if (apiState !== 'connected') {
    return <section className="panel operations-empty"><h2>{title}</h2><p>{apiState === 'demo' ? 'Този модул използва транзакционни записи и е наличен след свързване с PostgreSQL.' : 'Изчакайте връзката с базата или проверете настройките на DATABASE_URL.'}</p></section>
  }

  return <section className="panel data-panel operations-panel">
    <div className="data-toolbar">
      <div><h2>{title}</h2><p>{loading ? 'Зареждане…' : `${section === 'suppliers' ? visibleSuppliers.length : section === 'purchases' ? visiblePurchases.length : section === 'sales' ? visibleSales.length : section === 'inventory' ? visibleMovements.length : ''} записа`}</p></div>
      <div className="operation-actions">
        <button className="button button-outline small-button" onClick={() => setReloadKey((value) => value + 1)} disabled={loading}><RotateCw size={14} /> Обнови</button>
        {section === 'inventory' && canManageLocations && <button className="button button-outline small-button" onClick={() => { setError(''); setInventoryModal('location') }}><Plus size={15} /> Нов обект</button>}
        {section === 'inventory' && <button className="button button-outline small-button" onClick={() => { setError(''); setScanFeedback(null); setStocktakeLines([]); setStocktakeProductId(''); setInventoryModal('stocktake') }} disabled={!availableProducts.length}><Check size={15} /> Инвентаризация</button>}
        {section === 'inventory' && <button className="button button-outline small-button" onClick={() => { setError(''); setStockProductId(''); setScanFeedback(null); setInventoryModal('transfer') }} disabled={!availableProducts.length || locations.length < 2}><Truck size={15} /> Прехвърляне</button>}
        {canCreate && <button className="button button-primary small-button" onClick={openModal}><Plus size={15} /> {addLabel}</button>}
      </div>
    </div>
    {notice && <div className="notice" role="status">{notice}<button onClick={() => setNotice('')} aria-label="Затвори"><X size={14} /></button></div>}
    {error && !modal && !inventoryModal && !retailToComplete && !supplierToDelete && <div className="notice notice-error" role="alert">{error}<button onClick={() => setError('')} aria-label="Затвори"><X size={14} /></button></div>}
    {section === 'suppliers' && <SuppliersTable suppliers={visibleSuppliers} busy={busy} canManage={canManageSuppliers} onEdit={(supplier) => { setError(''); setEditingSupplier(supplier); setModal(true) }} onDelete={(supplier) => { setError(''); setSupplierToDelete(supplier) }} />}
    {section === 'purchases' && <PurchasesTable purchases={visiblePurchases} busy={busy} onReceive={(order) => void completeOrder(order, 'purchase')} onDetails={setPurchaseDetail} />}
    {section === 'sales' && <SalesTable sales={visibleSales} busy={busy} onShip={(order) => { setError(''); if (order.is_retail) setRetailToComplete(order); else void completeOrder(order, 'sale') }} />}
    {section === 'inventory' && <>
      <div className="operation-subheading"><h3>Наличности по обекти</h3></div>
      <div className="inventory-code-lookup">
        <ProductCodeScanner label="Намери продукт по баркод или QR" disabled={productScanBusy} onDetected={(code) => void scanInventoryProduct(code)} />
        {scanFeedback && <div className={`notice ${scanFeedback.error ? 'notice-error' : ''}`} role={scanFeedback.error ? 'alert' : 'status'}>{scanFeedback.message}<button className="text-button" onClick={() => { setInventoryLookupProductId(''); setScanFeedback(null) }}>Покажи всички</button></div>}
        {inventoryLookupProductId && <button className="button button-outline small-button" type="button" onClick={() => { setInventoryLookupProductId(''); setScanFeedback(null) }}>Изчисти търсенето</button>}
      </div>
      <DataTable title="Наличности по обекти" rows={inventoryStockProducts} rowKey={(row) => row.id} empty="Няма продукти." columns={[
        { label: 'Продукт', value: (row) => row.name },
        { label: 'SKU', value: (row) => row.sku },
        { label: 'Баркод', value: (row) => row.barcode },
        { label: 'По обекти', value: (row) => row.locations?.map((location) => `${location.name}: ${location.stock} бр.`).join(' · ') || '—' },
      ]} />
      <div className="operation-subheading"><h3>Трансфери между обекти</h3></div>
      <TransferTable transfers={visibleTransfers} locationId={locationId} busy={busy} onReceive={(transfer) => void receiveTransfer(transfer)} onPrint={setTransferReceipt} />
      <div className="operation-subheading"><h3>Инвентаризации</h3></div>
      <StocktakeTable stocktakes={visibleStocktakes} onPrint={setStocktakePrint} />
      <div className="operation-subheading"><h3>Складови движения</h3></div>
      <MovementTable movements={visibleMovements} />
    </>}
    {section === 'finance' && finance && <FinanceView finance={finance} search={search} />}
    {section === 'reports' && reports && <ReportsView reports={reports} search={search} />}
    {!loading && section === 'finance' && !finance && <EmptyState text="Няма финансови данни за показване." />}
    {!loading && section === 'reports' && !reports && <EmptyState text="Няма отчети за показване." />}
    {inventoryModal && <div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="inventory-action-title">
        <div className="modal-header"><h2 id="inventory-action-title">{inventoryModal === 'location' ? 'Нов обект' : inventoryModal === 'transfer' ? 'Прехвърляне на стока' : 'Инвентаризация'}</h2><button className="icon-btn" type="button" disabled={busy} onClick={() => setInventoryModal(null)} aria-label="Затвори"><X size={18} /></button></div>
        <form onSubmit={(event) => void submitInventory(event)}>
          <div className="modal-fields">
            {inventoryModal === 'location' ? <Input label="Име на обекта" name="name" minLength={2} maxLength={120} required /> : inventoryModal === 'transfer' ? <>
              <p>От: <strong>{locations.find((location) => String(location.id) === locationId)?.name}</strong></p>
              <Select label="Към обект" name="destination_id" required options={locations.filter((location) => String(location.id) !== locationId).map((location) => [String(location.id), location.name])} />
              <ProductCodeScanner label="Сканирай продукт за трансфера" disabled={productScanBusy} onDetected={(code) => void scanInventoryProduct(code, true)} />
              {scanFeedback && <div className={`notice ${scanFeedback.error ? 'notice-error' : ''}`} role={scanFeedback.error ? 'alert' : 'status'}>{scanFeedback.message}</div>}
              <Select label="Продукт" name="product_id" required value={stockProductId} onChange={(event) => setStockProductId(event.target.value)} options={localProducts.map((product) => [String(product.id), `${product.name} · ${product.sku} · ${product.stock} бр.`])} />
              <Input label="Количество" name="quantity" type="number" min="1" step="1" required />
            </> : <>
              <p>Обект: <strong>{locations.find((location) => String(location.id) === locationId)?.name}</strong></p>
              <p>Сканирайте всеки продукт: повторното сканиране увеличава преброеното количество с 1. Можете и да въведете общия брой ръчно.</p>
              <ProductCodeScanner label="Сканирай продукт за инвентаризация" disabled={productScanBusy} onDetected={(code) => void scanStocktakeProduct(code)} />
              {scanFeedback && <div className={`notice ${scanFeedback.error ? 'notice-error' : ''}`} role={scanFeedback.error ? 'alert' : 'status'}>{scanFeedback.message}</div>}
              <div className="field-row">
                <Select label="Добави продукт ръчно" value={stocktakeProductId} onChange={(event) => setStocktakeProductId(event.target.value)} options={availableProducts.map((product) => [String(product.id), `${product.name} · ${product.sku}`])} />
                <button className="button button-outline" type="button" disabled={!stocktakeProductId} onClick={() => {
                  const product = availableProducts.find((item) => String(item.id) === stocktakeProductId)
                  if (product) addStocktakeProduct(product, false)
                }}>Добави продукт</button>
              </div>
              {stocktakeLines.length > 0
                ? <div className="table-scroll"><table><thead><tr><th>Продукт</th><th>Система</th><th>Преброено</th><th>Разлика</th><th></th></tr></thead><tbody>
                  {stocktakeLines.map((line) => <tr key={line.product_id}>
                    <td>{line.product_name}<small>{line.sku}</small></td>
                    <td>{line.system_quantity}</td>
                    <td><input aria-label={`Преброено: ${line.product_name}`} type="number" min="0" max="2147483647" step="1" value={line.counted_quantity} onChange={(event) => {
                      const count = event.target.value === '' ? 0 : Number(event.target.value)
                      setStocktakeLines((current) => current.map((item) => item.product_id === line.product_id ? { ...item, counted_quantity: count } : item))
                    }} /></td>
                    <td>{line.counted_quantity - line.system_quantity}</td>
                    <td><button className="icon-btn" type="button" aria-label={`Премахни ${line.product_name}`} onClick={() => setStocktakeLines((current) => current.filter((item) => item.product_id !== line.product_id))}><X size={15} /></button></td>
                  </tr>)}
                </tbody></table></div>
                : <div className="empty-note">Сканирайте или добавете продукт, за да започнете преброяването.</div>}
            </>}
            {error && <div className="notice notice-error" role="alert">{error}</div>}
          </div>
          <div className="modal-actions"><button type="button" className="button button-outline" disabled={busy} onClick={() => setInventoryModal(null)}>Отказ</button><button type="submit" className="button button-primary" disabled={busy || (inventoryModal === 'stocktake' && !stocktakeReady)}>{busy ? 'Запазване…' : inventoryModal === 'stocktake' ? 'Запиши и обнови наличностите' : 'Запази'}</button></div>
        </form>
      </section>
    </div>}
    {transferReceipt && createPortal(<div className="modal-backdrop invoice-dialog" onMouseDown={(event) => { if (event.target === event.currentTarget) setTransferReceipt(null) }}>
      <section className="modal invoice-detail-modal" role="dialog" aria-modal="true" aria-labelledby="transfer-document-title">
        <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="transfer-document-title">Протокол за трансфер</h2></div><button className="icon-btn" onClick={() => setTransferReceipt(null)} aria-label="Затвори"><X size={18} /></button></div>
        <div className="invoice-document">
          <div className="invoice-document-head"><div><img className="invoice-logo" src={logo} alt="MARK LIGHT Lighting Trade" /><p>Вътрешен складов документ</p></div><div><h2>ПРОТОКОЛ ЗА ТРАНСФЕР</h2><strong>№ {transferReceipt.id}</strong><p>Дата: {transferDateLabel(transferReceipt.created_at)}</p></div></div>
          <div className="transfer-meta">
            <div><span>Изпращащ обект</span><strong>{transferReceipt.source_location_name}</strong></div>
            <div><span>Получаващ обект</span><strong>{transferReceipt.destination_location_name}</strong></div>
            <div><span>Статус</span><strong>{transferStatusLabels[transferReceipt.status]}</strong></div>
            {transferReceipt.received_at && <div><span>Приет на</span><strong>{transferDateLabel(transferReceipt.received_at)}</strong></div>}
          </div>
          <div className="table-scroll invoice-document-table"><table><thead><tr><th>№</th><th>ПРОДУКТ</th><th>SKU</th><th>КОЛИЧЕСТВО</th></tr></thead><tbody><tr><td>1</td><td>{transferReceipt.product_name}</td><td>{transferReceipt.sku || '—'}</td><td>{transferReceipt.quantity} бр.</td></tr></tbody></table></div>
          <div className="transfer-signatures"><div><span>Предал</span></div><div><span>Приел</span></div></div>
          <p className="invoice-disclaimer">Документът удостоверява вътрешно преместване на стока. Не е данъчна фактура или касов бон.</p>
        </div>
        <div className="modal-actions"><button className="button button-outline" onClick={() => setTransferReceipt(null)}>Затвори</button><button className="button button-primary" onClick={() => window.print()}><Printer size={16} /> Печат</button></div>
      </section>
    </div>, document.body)}
    {stocktakePrint && createPortal(<div className="modal-backdrop invoice-dialog" onMouseDown={(event) => { if (event.target === event.currentTarget) setStocktakePrint(null) }}>
      <section className="modal invoice-detail-modal" role="dialog" aria-modal="true" aria-labelledby="stocktake-document-title">
        <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="stocktake-document-title">Протокол за инвентаризация</h2></div><button className="icon-btn" onClick={() => setStocktakePrint(null)} aria-label="Затвори"><X size={18} /></button></div>
        <div className="invoice-document">
          <div className="invoice-document-head"><div><img className="invoice-logo" src={logo} alt="MARK LIGHT Lighting Trade" /><p>Вътрешен складов документ</p></div><div><h2>ПРОТОКОЛ ЗА ИНВЕНТАРИЗАЦИЯ</h2><strong>№ {stocktakePrint.id}</strong><p>Дата: {transferDateLabel(stocktakePrint.created_at)}</p></div></div>
          <div className="transfer-meta">
            <div><span>Обект</span><strong>{stocktakePrint.location_name}</strong></div>
            <div><span>Съставил</span><strong>{stocktakePrint.created_by_name}</strong></div>
            <div><span>Брой продукти</span><strong>{stocktakePrint.items.length}</strong></div>
          </div>
          <div className="table-scroll invoice-document-table"><table><thead><tr><th>№</th><th>ПРОДУКТ</th><th>SKU</th><th>ПО СИСТЕМА</th><th>ПРЕБРОЕНО</th><th>РАЗЛИКА</th></tr></thead><tbody>
            {stocktakePrint.items.map((item, index) => <tr key={item.product_id}><td>{index + 1}</td><td>{item.product_name}</td><td>{item.sku || '—'}</td><td>{item.system_quantity}</td><td>{item.counted_quantity}</td><td>{item.difference > 0 ? `+${item.difference}` : item.difference}</td></tr>)}
          </tbody></table></div>
          <div className="transfer-signatures"><div><span>Извършил преброяването</span></div><div><span>Проверил</span></div></div>
          <p className="invoice-disclaimer">Документът удостоверява физическо преброяване и корекция на складовите наличности. Не е данъчна фактура или касов бон.</p>
        </div>
        <div className="modal-actions"><button className="button button-outline" onClick={() => setStocktakePrint(null)}>Затвори</button><button className="button button-primary" onClick={() => window.print()}><Printer size={16} /> Печат</button></div>
      </section>
    </div>, document.body)}
    {retailToComplete && <div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="retail-payment-title">
        <div className="modal-header"><div><span className="modal-kicker">{retailToComplete.number}</span><h2 id="retail-payment-title">Завършване на продажба</h2></div><button className="icon-btn" onClick={() => setRetailToComplete(null)} disabled={busy} aria-label="Затвори"><X size={18} /></button></div>
        <form onSubmit={(event) => { event.preventDefault(); const method = new FormData(event.currentTarget).get('payment_method'); if (typeof method === 'string') void completeOrder(retailToComplete, 'sale', method) }}>
          <div className="modal-fields">
            <p className="payment-balance">Общо: <strong>{money(retailToComplete.total)}</strong></p>
            <Select label="Начин на плащане" name="payment_method" required options={ [['cash', 'В брой'], ['card', 'С карта']] } />
            <div className="invoice-note">Потвърдете само след като сте получили цялата сума. Не се издава фактура или касов бон.</div>
            {error && <div className="notice notice-error" role="alert">{error}</div>}
          </div>
          <div className="modal-actions"><button type="button" className="button button-outline" disabled={busy} onClick={() => setRetailToComplete(null)}>Отказ</button><button type="submit" className="button button-primary" disabled={busy}>{busy ? 'Запазване…' : 'Завърши продажбата'}</button></div>
        </form>
      </section>
    </div>}
    {modal && <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) { setModal(false); setEditingSupplier(null); setEditingPurchase(null); setPurchaseFiles([]) } }}>
      <section className="modal operation-modal" role="dialog" aria-modal="true" aria-labelledby="operation-modal-title">
        <div className="modal-header"><div><span className="modal-kicker">MARK LIGHT ERP</span><h2 id="operation-modal-title">{addLabel}</h2></div><button className="icon-btn" disabled={busy} onClick={() => { setModal(false); setEditingSupplier(null); setEditingPurchase(null); setPurchaseFiles([]) }} aria-label="Затвори"><X size={18} /></button></div>
        <form onSubmit={(event) => void submit(event)}>
          <div className="modal-fields">
            {section === 'suppliers' && <>
              <Input label="Име на фирмата" name="company_name" defaultValue={editingSupplier?.company_name ?? ''} />
              <Input label="МОЛ" name="name" required defaultValue={editingSupplier?.name ?? ''} />
              <div className="field-row"><Input label="Имейл" name="email" type="email" defaultValue={editingSupplier?.email ?? ''} /><Input label="Телефон" name="phone" defaultValue={editingSupplier?.phone ?? ''} /></div>
              <div className="field-row"><Input label="ЕИК / ДДС номер" name="vat_number" defaultValue={editingSupplier?.vat_number ?? ''} /><Input label="Адрес" name="address" defaultValue={editingSupplier?.address ?? ''} /></div>
            </>}
            {section === 'inventory' && <>
              <ProductCodeScanner label="Сканирай продукт за корекция" disabled={productScanBusy} onDetected={(code) => void scanInventoryProduct(code, true)} />
              {scanFeedback && <div className={`notice ${scanFeedback.error ? 'notice-error' : ''}`} role={scanFeedback.error ? 'alert' : 'status'}>{scanFeedback.message}</div>}
              <Select label="Продукт" name="product_id" required value={stockProductId} onChange={(event) => setStockProductId(event.target.value)} options={localProducts.map((p) => [String(p.id), `${p.name} · ${p.sku} · ${p.stock} бр.`])} />
              {stockProduct && <div className="invoice-note">Продажна цена от каталога: <strong>{money(stockProduct.price)}</strong>. Само за справка; складовата корекция не записва цена.</div>}
              {!availableProducts.length && <span className="form-hint">Добавете продукт, преди да направите складова корекция.</span>}
              <div className="field-row"><Input label="Промяна в наличността (+/-)" name="quantity_change" type="number" step="1" required /><Input label="Основание" name="reason" placeholder="Инвентаризация, брак…" required /></div>
              <Input label="Референция" name="reference" placeholder="Документ или бележка" />
            </>}
            {section === 'purchases' && <>
              {editingPurchase && <div className="invoice-note">{editingPurchase.status === 'received'
                ? 'Тази доставка вече е приета. Промените в количествата ще коригират наличността с отделни складови движения; намаление няма да се запише, ако наличността стане отрицателна.'
                : 'Доставката още не е приета. Промените в редовете не влияят на наличността, докато не натиснете „Приеми доставка“.'}</div>}
              <Select label="Доставчик" name="supplier_id" required defaultValue={editingPurchase ? String(editingPurchase.supplier_id) : ''} options={suppliers.map((supplier): [string, string] => [String(supplier.id), supplierLabel(supplier)])} />
              {!suppliers.length && <span className="form-hint">Добавете доставчик, преди да създадете доставка.</span>}
              <div className="purchase-document-picker">
                <div className="purchase-document-picker-heading"><strong>Снимки на документа</strong><span>{(editingPurchase?.documents?.length || 0) + purchaseFiles.length} / 20 страници</span></div>
                <div className="purchase-document-actions">
                  <label className="button button-outline file-picker"><Plus size={15} /> Избери от галерия<input type="file" accept="image/*" multiple onChange={addPurchaseFiles} /></label>
                  <label className="button button-outline file-picker"><Camera size={15} /> Снимай страница<input type="file" accept="image/*" capture="environment" onChange={addPurchaseFiles} /></label>
                </div>
                {purchaseFiles.length > 0 && <ul className="purchase-file-list">
                  {purchaseFiles.map((file, index) => <li key={`${file.name}-${file.size}-${file.lastModified}`}>
                    <span>Страница {index + 1}: {file.name}</span>
                    <button className="icon-btn" type="button" onClick={() => setPurchaseFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))} aria-label={`Премахни ${file.name}`}><X size={14} /></button>
                  </li>)}
                </ul>}
                {editingPurchase?.documents?.length ? <small className="image-help">Съществуващите страници се запазват; новите снимки ще се добавят към тях.</small> : null}
                <small className="image-help">Изберете няколко страници от галерията или снимайте по една. Снимките се компресират автоматично; общият размер може да е до 3 MB.</small>
              </div>
              <Input label="Очаквана дата на доставка" name="expected_date" type="date" defaultValue={editingPurchase?.expected_date || ''} />
              <div className="invoice-note">Въведете цената на придобиване от документа на доставчика. Продажната цена в каталога е отделна и не се използва за тази доставка.</div>
              <OrderLines products={localProducts} lines={lines} setLines={setLines} maxRows={maxOrderRows} priceLabel="Цена на придобиване (EUR)" onScan={(code) => void scanOrderProduct(code)} onCreateProduct={canRegisterProducts ? openPurchaseProductForm : undefined} isPurchase locationId={locationId} scanBusy={productScanBusy} scanFeedback={scanFeedback} />
              <Input label="Бележки" name="notes" defaultValue={editingPurchase?.notes || ''} />
            </>}
            {section === 'sales' && <>
              <fieldset className="sales-customer-mode"><legend>Клиент на продажбата</legend>
                <label className={customerMode === 'anonymous' ? 'is-selected' : ''}><input type="radio" name="customer_mode" value="anonymous" checked={customerMode === 'anonymous'} onChange={() => setCustomerMode('anonymous')} /><span><strong>Без име</strong><small>Номерът на продажбата е референция.</small></span></label>
                <label className={customerMode === 'named' ? 'is-selected' : ''}><input type="radio" name="customer_mode" value="named" checked={customerMode === 'named'} onChange={() => setCustomerMode('named')} /><span><strong>Въведи име</strong><small>Без регистрация на клиент.</small></span></label>
                <label className={customerMode === 'registered' ? 'is-selected' : ''}><input type="radio" name="customer_mode" value="registered" checked={customerMode === 'registered'} onChange={() => setCustomerMode('registered')} /><span><strong>Съществуващ клиент</strong><small>Избор от клиентската база.</small></span></label>
              </fieldset>
              {customerMode === 'named' && <Input label="Име на клиента" name="customer_name" maxLength={300} placeholder="Име или описание на клиента" required />}
              {customerMode === 'registered' && <><Select label="Изберете клиент" name="customer_id" required options={customers.map((customer) => [String(customer.id), customer.company || customer.name])} />{!customers.length && <span className="form-hint">Няма регистрирани клиенти. Изберете друг начин или първо добавете клиент.</span>}</>}
              <div className="invoice-note">{customerMode === 'registered' ? 'При изпращане се създава оперативна фактура; плащането се записва отделно.' : 'При завършване продажбата ще намали наличностите и ще запише плащане в брой или с карта, без фактура.'} Системата не издава касов бон.</div>
              <OrderLines products={localProducts} lines={lines} setLines={setLines} maxRows={maxOrderRows} priceLabel="Продажна цена (EUR)" onScan={(code) => void scanOrderProduct(code)} locationId={locationId} scanBusy={productScanBusy} scanFeedback={scanFeedback} />
              <Input label="Бележки" name="notes" />
            </>}
            {section === 'finance' && <>
              <Input label="Описание на разхода" name="description" required />
              <div className="field-row"><Input label="Категория" name="category" placeholder="Наем, транспорт…" required /><Input label="Сума (EUR)" name="amount" type="number" min="0.01" step="0.01" required /></div>
              <div className="field-row"><Input label="Дата" name="expense_date" type="date" /><Select label="Начин на плащане" name="payment_method" options={ [['bank_transfer', 'Банков превод'], ['cash', 'В брой'], ['card', 'Карта']] } /></div>
              <Select label="Доставчик (по избор)" name="supplier_id" options={supplierOptions} />
              <Input label="Бележки" name="notes" />
            </>}
            {error && <div className="notice notice-error" role="alert">{error}</div>}
          </div>
          <div className="modal-actions"><button type="button" className="button button-outline" disabled={busy} onClick={() => { setModal(false); setEditingSupplier(null); setEditingPurchase(null); setPurchaseFiles([]) }}>Отказ</button><button type="submit" className="button button-primary" disabled={busy || missingRequiredChoice}>{busy ? 'Запазване…' : <>{editingSupplier || editingPurchase ? <Check size={15} /> : <Plus size={15} />} {editingSupplier || editingPurchase ? 'Запази промените' : section === 'purchases' ? 'Създай доставка' : 'Създай'}</>}</button></div>
        </form>
      </section>
    </div>}
    {supplierToDelete && <div className="modal-backdrop">
      <section className="modal" role="alertdialog" aria-modal="true" aria-labelledby="delete-supplier-title">
        <div className="modal-header"><div><span className="modal-kicker">ИЗТРИВАНЕ НА ДОСТАВЧИК</span><h2 id="delete-supplier-title">{supplierToDelete.name}</h2></div><button className="icon-btn" disabled={busy} onClick={() => setSupplierToDelete(null)} aria-label="Затвори"><X size={18} /></button></div>
        <div className="modal-fields">
          <p>Доставчикът може да бъде изтрит само ако няма документи за доставка. Връзката към него в историческите разходи ще бъде премахната.</p>
          {error && <div className="notice notice-error" role="alert">{error}</div>}
        </div>
        <div className="modal-actions"><button type="button" className="button button-outline" disabled={busy} onClick={() => { setSupplierToDelete(null); setError('') }}>Отказ</button><button type="button" className="button button-outline" disabled={busy} onClick={() => void deleteSupplier(supplierToDelete)}>{busy ? 'Изтриване…' : <><Trash2 size={15} /> Изтрий доставчика</>}</button></div>
      </section>
    </div>}
    {purchaseDetail && createPortal(<div className="modal-backdrop invoice-dialog" onMouseDown={(event) => { if (event.target === event.currentTarget) setPurchaseDetail(null) }}>
      <section className="modal invoice-detail-modal" role="dialog" aria-modal="true" aria-labelledby="purchase-detail-title">
        <div className="modal-header"><div><span className="modal-kicker">{labels[purchaseDetail.status] || purchaseDetail.status}</span><h2 id="purchase-detail-title">Доставка {purchaseDetail.number}</h2></div><button className="icon-btn" onClick={() => setPurchaseDetail(null)} aria-label="Затвори"><X size={18} /></button></div>
        <div className="invoice-document">
          <div className="invoice-document-head"><div><img className="invoice-logo" src={logo} alt="MARK LIGHT Lighting Trade" /><p>Вътрешен отчет за входяща стока</p></div><div><h2>СПРАВКА ЗА ДОСТАВКА</h2><strong>№ {purchaseDetail.number}</strong><p>Създадена: {dateLabel(purchaseDetail.order_date)}</p></div></div>
          <div className="transfer-meta">
            <div><span>Доставчик</span><strong>{purchaseSupplierLabel(purchaseDetail)}</strong></div>
            <div><span>Обект</span><strong>{purchaseDetail.location_name || 'Неизвестен'}</strong></div>
            <div><span>Статус</span><strong>{labels[purchaseDetail.status] || purchaseDetail.status}</strong></div>
            <div><span>Очаквана доставка</span><strong>{dateLabel(purchaseDetail.expected_date)}</strong></div>
            <div><span>Реално приета</span><strong>{purchaseDetail.received_at ? transferDateLabel(purchaseDetail.received_at) : 'Все още не е приета'}</strong></div>
          </div>
          <div className="table-scroll invoice-document-table"><table><thead><tr><th>№</th><th>ПРОДУКТ</th><th>SKU</th><th>КОЛИЧЕСТВО</th><th>ЦЕНА/БР.</th><th>ОБЩО</th></tr></thead><tbody>
            {purchaseDetail.items.map((item, index) => <tr key={`${item.product_id}-${index}`}><td>{index + 1}</td><td>{item.product_name}</td><td>{item.sku || '—'}</td><td>{item.quantity} бр.</td><td>{money(item.unit_cost ?? 0)}</td><td>{money(item.line_total)}</td></tr>)}
          </tbody></table></div>
          <div className="invoice-document-totals"><span>Обща стойност</span><strong>{money(purchaseDetail.total)}</strong></div>
          {purchaseDetail.notes && <p className="purchase-detail-notes"><strong>Бележки:</strong> {purchaseDetail.notes}</p>}
          <p className="invoice-disclaimer">Вътрешен складов отчет. Не е данъчна фактура или касов бон.</p>
        </div>
        {Boolean(purchaseDetail.documents?.length) && <div className="purchase-detail-attachments">
          <strong>Прикачени страници</strong>
          <div className="purchase-document-list">
            {(purchaseDetail.documents || []).map((document, index) => <a key={document.id} href={document.url} target="_blank" rel="noreferrer" aria-label={`Отвори страница ${index + 1}: ${document.file_name}`}>
              <img src={document.url} alt={`Страница ${index + 1} от документа`} loading="lazy" />
              <span>Страница {index + 1}: {document.file_name}</span>
            </a>)}
          </div>
        </div>}
        <div className="modal-actions">
          <button className="button button-outline" onClick={() => setPurchaseDetail(null)}>Затвори</button>
          {purchaseDetail.status !== 'cancelled' && <button className="button button-outline" onClick={() => editPurchase(purchaseDetail)}><Pencil size={14} /> Редактирай</button>}
          <button className="button button-primary" onClick={() => window.print()}><Printer size={16} /> Печат</button>
        </div>
      </section>
    </div>, document.body)}
    {scannedProductModal && <div className="modal-backdrop">
      <section className="modal product-modal" role="dialog" aria-modal="true" aria-labelledby="scanned-product-title">
        <div className="modal-header"><div><span className="modal-kicker">{catalogProductToAdd ? 'ПРОДУКТ ОТ КАТАЛОГА' : 'НОВ ПРОДУКТ'}</span><h2 id="scanned-product-title">Добавяне на продукт към доставка</h2></div><button className="icon-btn" type="button" disabled={scannedProductBusy} onClick={() => { setScannedProductModal(false); setPendingProductCode(''); setCatalogProductToAdd(null) }} aria-label="Затвори"><X size={18} /></button></div>
        <form onSubmit={(event) => void submitScannedProduct(event)}>
          <div className="modal-fields">
            {!pendingProductCode && !catalogProductToAdd && <ProductCodeScanner label="Сканирай QR/баркод за търсене в каталога" disabled={productScanBusy || scannedProductBusy} autoFocus onDetected={(code) => void scanPurchaseProductForForm(code)} />}
            {scannedProductMessage && <div className="notice" role="status">{scannedProductMessage}</div>}
            {catalogProductToAdd
              ? <>
                <div className="scanned-catalog-product">
                  <ProductImage className="product-thumb table-product-image" imageUrl={catalogProductToAdd.image_url} alt={catalogProductToAdd.name} />
                  <div className="scanned-catalog-product-details">
                    <strong>{catalogProductToAdd.name}</strong>
                    <span>SKU: {catalogProductToAdd.sku || '—'} · Категория: {catalogProductToAdd.category || '—'}</span>
                    <span>Баркод: {catalogProductToAdd.barcode || '—'}</span>
                    <span>Продажна цена: {money(catalogProductToAdd.price)}</span>
                    <span>Наличност в текущия обект: {catalogProductToAdd.locations?.find((location) => String(location.id) === locationId)?.stock ?? 0} бр. · общо: {catalogProductToAdd.stock} бр.</span>
                  </div>
                </div>
                <PurchaseEntryFields />
              </>
              : <ProductFormFields product={null} imageMaxMb={imageMaxMb} locations={locations} stockLocationId={locationId} forceZeroInitialStock initialBarcode={pendingProductCode}
                additionalFields={<PurchaseEntryFields />} />}
            <div className="invoice-note">{catalogProductToAdd ? 'Използват се данните от продуктовия каталог; няма да се създаде дубликат.' : 'SKU се генерира автоматично, ако не въведете собствен.'} Въведеното количество влиза в реда на доставката; наличността се увеличава едва след „Приеми доставка“.</div>
            {scannedProductError && <div className="notice notice-error" role="alert">{scannedProductError}</div>}
          </div>
          <div className="modal-actions"><button type="button" className="button button-outline" disabled={scannedProductBusy} onClick={() => { setScannedProductModal(false); setPendingProductCode(''); setCatalogProductToAdd(null) }}>Отказ</button><button type="submit" className="button button-primary" disabled={scannedProductBusy}>{scannedProductBusy ? 'Запазване…' : catalogProductToAdd ? 'Добави в доставката' : 'Запиши продукт и количество'}</button></div>
        </form>
      </section>
    </div>}
  </section>
}

function SuppliersTable({ suppliers, busy, canManage, onEdit, onDelete }: { suppliers: Supplier[]; busy: boolean; canManage: boolean; onEdit: (supplier: Supplier) => void; onDelete: (supplier: Supplier) => void }) {
  return <DataTable title="Доставчици" rows={suppliers} rowKey={(row) => row.id} empty="Няма доставчици за показване." columns={[
    {
      label: 'Фирма / МОЛ',
      value: (row) => `${row.company_name || 'Фирмата не е въведена'} · МОЛ: ${row.name}`,
      render: (row) => <div className="product-cell-details"><strong>{row.company_name || 'Фирмата не е въведена'}</strong><small>МОЛ: {row.name}</small></div>,
    },
    { label: 'Имейл', value: (row) => row.email }, { label: 'Телефон', value: (row) => row.phone },
    { label: 'ДДС номер', value: (row) => row.vat_number }, { label: 'Адрес', value: (row) => row.address },
  ]} actions={canManage ? (row) => <>
    <button className="button button-outline small-button" disabled={busy} onClick={() => onEdit(row)}><Pencil size={13} /> Редактирай</button>
    <button className="button button-outline small-button" disabled={busy} onClick={() => onDelete(row)}><Trash2 size={13} /> Изтрий</button>
  </> : undefined} />
}

function PurchasesTable({ purchases, busy, onReceive, onDetails }: { purchases: Purchase[]; busy: boolean; onReceive: (order: Purchase) => void; onDetails: (order: Purchase) => void }) {
  return <DataTable title="Доставки и приемане" rows={purchases} rowKey={(row) => row.id} empty="Няма документи за доставка." columns={[
    { label: 'Номер', value: (row) => row.number }, { label: 'Доставчик', value: purchaseSupplierLabel },
    { label: 'Обект', value: (row) => row.location_name || 'Неизвестен' },
    { label: 'Поръчана', value: (row) => dateLabel(row.order_date), sortValue: (row) => row.order_date },
    { label: 'Очаквана', value: (row) => dateLabel(row.expected_date), sortValue: (row) => row.expected_date },
    { label: 'Приета на', value: (row) => row.received_at ? transferDateLabel(row.received_at) : '—', sortValue: (row) => row.received_at },
    { label: 'Стойност (EUR)', value: (row) => Number(row.total), render: (row) => money(row.total) },
    { label: 'Статус', value: (row) => labels[row.status] || row.status, render: (row) => <span className={`status-badge ${row.status === 'received' ? 'paid' : row.status === 'cancelled' ? 'overdue' : 'pending'}`}>{labels[row.status] || row.status}</span> },
  ]} actions={(row) => <>
    <button className="button button-outline small-button" onClick={() => onDetails(row)}><FileText size={13} /> Детайли</button>
    {row.status === 'ordered' && <button className="button button-outline small-button" onClick={() => onReceive(row)} disabled={busy}><Check size={13} /> Приеми доставка</button>}
  </>} />
}

function SalesTable({ sales, busy, onShip }: { sales: SalesOrder[]; busy: boolean; onShip: (order: SalesOrder) => void }) {
  return <DataTable title="Продажби" rows={sales} rowKey={(row) => row.id} empty="Няма поръчки от клиенти." columns={[
    { label: 'Номер', value: (row) => row.number }, { label: 'Клиент', value: (row) => row.customer_name },
    { label: 'Обект', value: (row) => row.location_name || 'Неизвестен' },
    { label: 'Дата', value: (row) => dateLabel(row.order_date), sortValue: (row) => row.order_date },
    { label: 'Стойност (EUR)', value: (row) => Number(row.total), render: (row) => money(row.total) },
    { label: 'Статус', value: (row) => labels[row.status] || row.status, render: (row) => <span className={`status-badge ${row.status === 'shipped' ? 'paid' : row.status === 'cancelled' ? 'overdue' : 'pending'}`}>{labels[row.status] || row.status}</span> },
    { label: 'Фактура', value: (row) => row.invoice_id ? `#${row.invoice_id}` : row.is_retail ? 'Без автоматична фактура' : null },
  ]} actions={(row) => row.status === 'pending' && <button className="button button-outline small-button" onClick={() => onShip(row)} disabled={busy}><Truck size={13} /> Изпрати</button>} />
}

function MovementTable({ movements }: { movements: Movement[] }) {
  return <DataTable title="Складови движения" rows={movements} rowKey={(row) => row.id} empty="Няма складови движения." columns={[
    { label: 'Продукт', value: (row) => row.product_name, render: (row) => <span className="product-cell"><ProductImage className="product-thumb table-product-image" imageUrl={row.image_url} alt={row.product_name} /><strong>{row.product_name}</strong></span> },
    { label: 'SKU', value: (row) => row.sku }, { label: 'Баркод', value: (row) => row.barcode }, { label: 'Дата', value: (row) => dateLabel(row.created_at), sortValue: (row) => row.created_at },
    { label: 'Обект', value: (row) => row.location_name || 'Неизвестен' },
    { label: 'Промяна', value: (row) => row.quantity_change, render: (row) => <span className={row.quantity_change > 0 ? 'stock-in' : 'stock-out'}>{row.quantity_change > 0 ? '+' : ''}{row.quantity_change} бр.</span> },
    { label: 'Основание', value: (row) => row.reason }, { label: 'Референция', value: (row) => row.reference },
  ]} />
}

function TransferTable({ transfers, locationId, busy, onReceive, onPrint }: { transfers: StockTransfer[]; locationId: string; busy: boolean; onReceive: (transfer: StockTransfer) => void; onPrint: (transfer: StockTransfer) => void }) {
  return <DataTable title="Трансфери" rows={transfers} rowKey={(row) => row.id} empty="Няма извършени трансфери." columns={[
    { label: 'Документ', value: (row) => `Трансфер № ${row.id}` },
    { label: 'Дата', value: (row) => transferDateLabel(row.created_at), sortValue: (row) => row.created_at },
    { label: 'От', value: (row) => row.source_location_name },
    { label: 'Към', value: (row) => row.destination_location_name },
    { label: 'Продукт', value: (row) => row.product_name },
    { label: 'Количество', value: (row) => `${row.quantity} бр.` },
    { label: 'Статус', value: (row) => transferStatusLabels[row.status], render: (row) => <span className={'status-badge ' + (row.status === 'received' ? 'paid' : 'pending')}>{transferStatusLabels[row.status]}</span> },
  ]} actions={(row) => <>
    {row.status === 'in_transit' && String(row.destination_location_id) === locationId && <button className="button button-outline small-button" onClick={() => onReceive(row)} disabled={busy} aria-label={'Приемане на трансфер № ' + row.id}><Check size={14} /> Приеми</button>}
    <button className="button button-outline small-button" onClick={() => onPrint(row)} aria-label={`Печат на трансфер № ${row.id}`}><Printer size={14} /> Печат</button>
  </>} />
}

function StocktakeTable({ stocktakes, onPrint }: { stocktakes: Stocktake[]; onPrint: (stocktake: Stocktake) => void }) {
  return <DataTable title="Протоколи за инвентаризация" rows={stocktakes} rowKey={(row) => row.id} empty="Няма записани инвентаризации за този обект." columns={[
    { label: 'Документ', value: (row) => `ИНВ-${row.id}` },
    { label: 'Дата', value: (row) => transferDateLabel(row.created_at), sortValue: (row) => row.created_at },
    { label: 'Продукти', value: (row) => row.items.length },
    { label: 'Съставил', value: (row) => row.created_by_name },
  ]} actions={(row) => <button className="button button-outline small-button" onClick={() => onPrint(row)} aria-label={`Печат на инвентаризация № ${row.id}`}><Printer size={14} /> Печат</button>} />
}

function FinanceView({ finance, search }: { finance: FinanceData; search: string }) {
  const { summary } = finance
  const term = search.trim().toLocaleLowerCase('bg-BG')
  const payments = finance.payments.filter((payment) => !term || `${payment.invoice_number || ''} ${payment.order_number || ''} ${payment.customer_name} ${payment.method}`.toLocaleLowerCase('bg-BG').includes(term))
  const expenses = finance.expenses.filter((expense) => !term || `${expense.description} ${expense.category} ${expense.supplier_name || ''}`.toLocaleLowerCase('bg-BG').includes(term))
  return <>
    <div className="operation-stats">
      <Metric label="Получени този месец" value={money(summary.received_this_month)} />
      <Metric label="Вземания" value={money(summary.receivables)} />
      <Metric label="Доставки този месец" value={money(summary.purchases_this_month)} />
      <Metric label="Разходи този месец" value={money(summary.expenses_this_month)} />
    </div>
    <div className="operation-subheading"><h3>Последни плащания</h3></div>
    <DataTable title="Плащания" rows={payments} rowKey={(row) => row.id} empty="Няма регистрирани плащания." columns={[
      { label: 'Документ', value: (row) => row.invoice_number ? `Фактура ${row.invoice_number}` : `Продажба ${row.order_number}` }, { label: 'Клиент', value: (row) => row.customer_name },
      { label: 'Дата', value: (row) => dateLabel(row.payment_date), sortValue: (row) => row.payment_date }, { label: 'Начин', value: (row) => ({ cash: 'В брой', card: 'С карта', bank_transfer: 'Банков превод' }[row.method] || row.method) },
      { label: 'Сума (EUR)', value: (row) => Number(row.amount), render: (row) => money(row.amount) },
    ]} />
    <div className="operation-subheading"><h3>Последни разходи</h3></div>
    <DataTable title="Разходи" rows={expenses} rowKey={(row) => row.id} empty="Няма регистрирани разходи." columns={[
      { label: 'Описание', value: (row) => row.description }, { label: 'Категория', value: (row) => row.category },
      { label: 'Доставчик', value: (row) => row.supplier_name }, { label: 'Дата', value: (row) => dateLabel(row.expense_date), sortValue: (row) => row.expense_date },
      { label: 'Сума (EUR)', value: (row) => Number(row.amount), render: (row) => money(row.amount) },
    ]} />
  </>
}

function ReportsView({ reports, search }: { reports: ReportData; search: string }) {
  const summary = reports.summary
  const term = search.trim().toLocaleLowerCase('bg-BG')
  const lowStock = reports.low_stock.filter((product) => !term || `${product.name} ${product.sku} ${product.barcode || ''}`.toLocaleLowerCase('bg-BG').includes(term))
  const topProducts = reports.top_products.filter((product) => !term || `${product.name} ${product.sku}`.toLocaleLowerCase('bg-BG').includes(term))
  return <>
    <div className="operation-stats">
      <Metric label="Поръчки този месец" value={String(summary.orders_this_month)} />
      <Metric label="Фактурирано този месец" value={money(summary.invoiced_this_month)} />
      <Metric label="Получено този месец" value={money(summary.received_this_month)} />
      <Metric label="Ниски наличности" value={String(summary.low_stock_count)} />
    </div>
    <div className="operation-subheading"><h3>Месечни резултати</h3><span>Последните 6 месеца</span></div>
    <DataTable title="Месечни резултати" rows={reports.monthly} rowKey={(row) => row.month} empty="Няма данни." columns={[
      { label: 'Месец', value: (row) => row.month },
      { label: 'Фактурирано (EUR)', value: (row) => Number(row.invoiced), render: (row) => money(row.invoiced) },
      { label: 'Получено (EUR)', value: (row) => Number(row.received), render: (row) => money(row.received) },
      { label: 'Разходи (EUR)', value: (row) => Number(row.expenses), render: (row) => money(row.expenses) },
    ]} />
    <div className="operation-report-grid">
      <div><div className="operation-subheading"><h3>Продукти с ниска наличност</h3></div><DataTable title="Ниски наличности" rows={lowStock} rowKey={(row) => `${row.id}-${row.location_id}`} empty="Няма ниски наличности." columns={[
        { label: 'Продукт', value: (row) => row.name, render: (row) => <span className="product-cell"><ProductImage className="product-thumb table-product-image" imageUrl={row.image_url} alt={row.name} /><strong>{row.name}</strong></span> },
        { label: 'SKU', value: (row) => row.sku }, { label: 'Обект', value: (row) => row.location_name }, { label: 'Наличност', value: (row) => Number(row.stock) },
      ]} /></div>
      <div><div className="operation-subheading"><h3>Най-продавани продукти</h3></div><DataTable title="Най-продавани продукти" rows={topProducts} rowKey={(row) => row.id} empty="Няма завършени продажби." columns={[
        { label: 'Продукт', value: (row) => row.name, render: (row) => <span className="product-cell"><ProductImage className="product-thumb table-product-image" imageUrl={row.image_url} alt={row.name} /><strong>{row.name}</strong></span> },
        { label: 'Продадени', value: (row) => Number(row.units_sold) }, { label: 'Оборот (EUR)', value: (row) => Number(row.sales_total), render: (row) => money(row.sales_total) },
      ]} /></div>
    </div>
  </>
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div className="operation-metric"><span>{label}</span><strong>{value}</strong></div>
}

function OrderLineProductPicker({ products, selectedId, selectedName, selectedSku, locationId, onChange }: {
  products: Product[]
  selectedId: string
  selectedName?: string
  selectedSku?: string
  locationId: string
  onChange: (productId: string) => void
}) {
  const [query, setQuery] = useState('')
  const term = query.trim().toLocaleLowerCase('bg-BG')
  const searchTerms = term.split(/\s+/).filter(Boolean)
  const filteredProducts = products.filter((product) =>
    searchTerms.every((searchTerm) =>
      [product.name, product.category, product.sku, product.barcode]
        .some((value) => value?.toLocaleLowerCase('bg-BG').includes(searchTerm)),
    ),
  )
  const selectedProduct = products.find((product) => String(product.id) === selectedId)
  const selectedLocation = selectedProduct?.locations?.find((location) => String(location.id) === locationId)
  const selectedLocationStock = selectedLocation?.stock ?? (selectedProduct?.locations ? 0 : selectedProduct?.stock ?? 0)

  return <div className="order-line-product-fields">
    <label className="form-field"><span>Търси по име, категория или код</span><input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Напр. LED плафон или Аплик…" /></label>
    <label className="form-field"><span>Продукт</span><select required value={selectedId} onChange={(event) => onChange(event.target.value)}>
      {!selectedId && <option value="" disabled>Изберете продукт…</option>}
      {selectedProduct && !filteredProducts.includes(selectedProduct) && <option value={selectedId} hidden>{selectedProduct.name} · {selectedProduct.sku}</option>}
      {selectedId && !selectedProduct && <option value={selectedId} hidden>{selectedName || `Продукт #${selectedId}`} · {selectedSku || 'SKU няма'}</option>}
      {filteredProducts.map((product) => {
        const locationStock = product.locations?.find((location) => String(location.id) === locationId)?.stock ??
          (product.locations ? 0 : product.stock)
        return <option key={product.id} value={product.id}>{product.name}{product.category ? ` · ${product.category}` : ''} · ${product.barcode || product.sku} · {locationStock} бр. в обекта · {product.stock} бр. общо</option>
      })}
    </select></label>
    {selectedProduct
      ? <small className="auth-help">Наличност в {selectedLocation?.name || 'текущия обект'}: {selectedLocationStock} бр. · общо във всички обекти: {selectedProduct.stock} бр.</small>
      : selectedId ? <small className="auth-help">Наличността за този продукт не е заредена. Продуктът и редът от доставката са запазени.</small> : null}
    {term && !filteredProducts.length && <span className="order-product-empty">Няма съвпадащи продукти. Изчистете търсенето или добавете нов продукт.</span>}
  </div>
}

function OrderLines({ products, lines, setLines, maxRows, priceLabel, onScan, onCreateProduct, isPurchase = false, locationId, scanBusy, scanFeedback }: {
  products: Product[]
  lines: LineDraft[]
  setLines: (lines: LineDraft[]) => void
  maxRows: number
  priceLabel: string
  onScan: (code: string) => void
  onCreateProduct?: () => void
  isPurchase?: boolean
  locationId: string
  scanBusy: boolean
  scanFeedback: { message: string; error: boolean } | null
}) {
  return <div className="order-lines">
    <div className="order-lines-heading"><strong>Продукти ({lines.length}/{maxRows})</strong><div className="order-line-actions">
      {onCreateProduct && <button type="button" className="text-button" onClick={onCreateProduct} disabled={lines.length >= maxRows}><Plus size={13} /> Нов продукт</button>}
      <button type="button" className="text-button" onClick={() => setLines([...lines, isPurchase
        ? { product_id: '', quantity: 1, unit_price: 0 }
        : { product_id: String(products[0]?.id ?? ''), quantity: 1, unit_price: Number(products[0]?.price ?? 0) }])} disabled={lines.length >= maxRows || (!products.length && !onCreateProduct)}><Plus size={13} /> Добави ред</button>
    </div></div>
    <ProductCodeScanner label="Сканирай баркод или QR (или използвай скенер)" disabled={scanBusy} autoFocus onDetected={onScan} />
    {scanFeedback && <div className={`notice ${scanFeedback.error ? 'notice-error' : ''}`} role={scanFeedback.error ? 'alert' : 'status'}>{scanFeedback.message}</div>}
    {lines.map((line, index) => <div className="order-line" key={`${line.product_id}-${index}`}>
      <div className="order-line-product"><ProductImage className="product-thumb order-product-image" imageUrl={products.find((product) => String(product.id) === line.product_id)?.image_url} alt="Избран продукт" /><OrderLineProductPicker products={products} selectedId={line.product_id} selectedName={line.product_name} selectedSku={line.sku} locationId={locationId} onChange={(productId) => {
        const selected = products.find((product) => String(product.id) === productId)
        setLines(lines.map((item, row) => row === index ? { ...item, product_id: productId, product_name: selected?.name, sku: selected?.sku, unit_price: isPurchase ? 0 : Number(selected?.price ?? 0) } : item))
      }} /></div>
      <label className="form-field"><span>{isPurchase ? 'Количество от документа (бр.)' : 'Брой'}</span><input type="number" min="1" max="1000000" step="1" required value={line.quantity} onChange={(event) => setLines(lines.map((item, row) => row === index ? { ...item, quantity: Number(event.target.value) } : item))} /></label>
      <label className="form-field"><span>{priceLabel}</span><input type="number" min="0" step="0.01" required value={line.unit_price} onChange={(event) => setLines(lines.map((item, row) => row === index ? { ...item, unit_price: Number(event.target.value) } : item))} /></label>
      <button type="button" className="remove-line" aria-label="Премахни ред" disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, row) => row !== index))}><X size={14} /></button>
    </div>)}
    {!lines.length && <span className="form-hint">{products.length ? 'Добавете ред, потърсете продукт или сканирайте баркода.' : 'Създайте продукт или сканирайте нов баркод, преди да запишете документа.'}</span>}
  </div>
}

function Input({ label, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="form-field"><span>{label}</span><input {...props} /></label>
}

function PurchaseEntryFields() {
  return <div className="field-row">
    <Input label="Количество в тази доставка (бр.)" name="purchase_quantity" type="number" min="1" max="1000000" step="1" defaultValue="1" required />
    <Input label="Цена на придобиване за брой (EUR)" name="purchase_unit_cost" type="number" min="0" max="9999999999.99" step="0.01" placeholder="Цена от документа" required />
  </div>
}

function Select({ label, options, ...props }: React.SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: [string, string][] }) {
  return <label className="form-field"><span>{label}</span><select {...props}><option value="">Изберете…</option>{options.map(([value, name]) => <option key={value || 'none'} value={value}>{name}</option>)}</select></label>
}

function EmptyState({ text }: { text: string }) {
  return <p className="empty-cell">{text}</p>
}
