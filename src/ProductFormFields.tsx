import { useEffect, useState, type ChangeEvent, type InputHTMLAttributes, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import ProductImage from './ProductImage'
import type { ProductFormLocation, ProductFormRecord } from './ProductFormUtils'

export default function ProductFormFields({
  product,
  imageMaxMb,
  locations = [],
  stockLocationId = '',
  canSelectStockLocation = false,
  canEnterInitialStock = false,
  forceZeroInitialStock = false,
  initialBarcode = '',
  additionalFields,
  onStockLocationChange,
}: {
  product: ProductFormRecord | null
  imageMaxMb: number
  locations?: ProductFormLocation[]
  stockLocationId?: string
  canSelectStockLocation?: boolean
  canEnterInitialStock?: boolean
  forceZeroInitialStock?: boolean
  initialBarcode?: string
  additionalFields?: ReactNode
  onStockLocationChange?: (locationId: string) => void
}) {
  const [previewUrl, setPreviewUrl] = useState(product?.image_url || '')
  const [imageError, setImageError] = useState('')
  useEffect(() => () => {
    if (previewUrl.startsWith('blob:')) URL.revokeObjectURL(previewUrl)
  }, [previewUrl])

  function chooseFile(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const file = input.files?.[0]
    if (!file) return
    if (file.size > imageMaxMb * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      const message = `Изберете PNG, JPEG или WebP файл до ${imageMaxMb} MB.`
      setImageError(message)
      input.setCustomValidity(message)
      input.value = ''
      setPreviewUrl(product?.image_url || '')
      return
    }
    setImageError('')
    input.setCustomValidity('')
    const form = input.form
    const urlInput = form?.elements.namedItem('image_url')
    if (urlInput instanceof HTMLInputElement) urlInput.value = ''
    const removeInput = form?.elements.namedItem('remove_image')
    if (removeInput instanceof HTMLInputElement) removeInput.checked = false
    setPreviewUrl(URL.createObjectURL(file))
  }

  return <div className="product-form-grid">
    <div className="product-form-main">
      <Field label="Име на продукта" name="name" placeholder="Напр. LED панел 60×60" defaultValue={product?.name || ''} required />
      <div className="field-row"><Field label="Номер на продукта (SKU)" name="sku" placeholder="Автоматичен при празно поле" defaultValue={product?.sku || ''} required={Boolean(product)} /><Field label="Категория" name="category" placeholder="Осветление" defaultValue={product?.category || ''} required /></div>
      {!product && <small className="auth-help">Оставете номера празен, за да се генерира автоматично при запазване, или въведете собствен. Номерът е различен от баркода.</small>}
      {additionalFields}
      {!product && !forceZeroInitialStock && locations.length > 0 && <><label className="form-field"><span>Обект за началната наличност</span>{canSelectStockLocation
        ? <select value={stockLocationId} onChange={(event) => onStockLocationChange?.(event.target.value)} required><option value="" disabled>Изберете обект</option>{locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select>
        : <input value={locations.find((location) => String(location.id) === stockLocationId)?.name || 'Назначеният обект'} readOnly />}</label><small className="auth-help">Началното количество ще се запише директно в този обект.</small></>}
      <div className="field-row">{product
        ? <div className="stock-readonly"><span>Наличност</span><strong>{product.stock} бр.</strong><small>Променя се през модула „Склад“.</small></div>
        : forceZeroInitialStock
          ? <div className="stock-readonly"><span>Начална наличност</span><strong>0 бр.</strong><small>Количеството ще се добави при приемане на доставката.</small><input type="hidden" name="stock" value="0" /></div>
          : canEnterInitialStock
            ? <Field label="Начална наличност" name="stock" type="number" min="0" step="1" placeholder="0" required />
            : <div className="stock-readonly"><span>Начална наличност</span><strong>0 бр.</strong><small>Добавете количество при приемане на доставка.</small><input type="hidden" name="stock" value="0" /></div>}
        <Field label="Продажна цена (EUR)" name="price" type="number" min="0" step="0.01" placeholder="0.00" defaultValue={product?.price ?? ''} required /></div>
      <Field label="Праг за ниска наличност (бр.)" name="low_stock_threshold" type="number" min="0" max="2147483647" step="1" defaultValue={product?.low_stock_threshold ?? 5} required />
      <small className="auth-help">Предупреждение при наличност, равна на или по-малка от този праг.</small>
      <Field label="Баркод" name="barcode" placeholder="EAN / UPC" defaultValue={product?.barcode || initialBarcode} readOnly={Boolean(initialBarcode)} />
      <div className="field-row"><Field label="Мощност (W)" name="wattage" type="number" min="0" step="0.01" defaultValue={product?.wattage ?? ''} /><Field label="Напрежение" name="voltage" placeholder="12V / 24V / 230V" defaultValue={product?.voltage || ''} /></div>
      <div className="field-row"><Field label="Цветна температура (K)" name="color_temperature" type="text" maxLength={24} placeholder="Напр. 2700 или 2700-6500" defaultValue={product?.color_temperature ?? ''} /><Field label="Цвят" name="color" placeholder="Черен / бял" defaultValue={product?.color || ''} /></div>
      <Field label="Гаранция (месеци)" name="warranty_months" type="number" min="0" step="1" defaultValue={product?.warranty_months ?? ''} />
    </div>
    <aside className="product-image-editor">
      <ProductImage className="image-preview" imageUrl={previewUrl} alt="Преглед на снимката на продукта" />
      <label className="button button-outline file-picker"><Plus size={15} /> Избери изображение<input type="file" name="image_file" accept="image/png,image/jpeg,image/webp" onChange={chooseFile} /></label>
      <Field label="Или HTTPS адрес на изображение" name="image_url" type="url" placeholder="https://example.com/image.jpg" defaultValue={product?.image_url?.startsWith('https://') ? product.image_url : ''} onChange={(event) => {
        const value = event.currentTarget.value.trim()
        const form = event.currentTarget.form
        const fileInput = form?.elements.namedItem('image_file')
        if (fileInput instanceof HTMLInputElement) {
          fileInput.value = ''
          fileInput.setCustomValidity('')
        }
        setImageError('')
        const removeInput = form?.elements.namedItem('remove_image')
        if (removeInput instanceof HTMLInputElement) removeInput.checked = false
        try {
          setPreviewUrl(value && new URL(value).protocol === 'https:' ? value : product?.image_url || '')
        } catch {
          setPreviewUrl(product?.image_url || '')
        }
      }} />
      <small className="image-help">PNG, JPEG или WebP · максимум {imageMaxMb} MB</small>
      {product?.image_url && <label className="remove-image-control"><input type="checkbox" name="remove_image" /> Премахни текущата снимка</label>}
      {imageError && <span className="image-error" role="alert">{imageError}</span>}
    </aside>
  </div>
}

function Field({ label, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  return <label className="form-field"><span>{label}</span><input {...props} /></label>
}
