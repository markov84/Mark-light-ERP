export type ProductFormRecord = {
  id?: string | number
  name?: string
  sku?: string
  category?: string
  stock?: number
  low_stock_threshold?: number
  price?: number
  barcode?: string | null
  wattage?: number | null
  voltage?: string | null
  color_temperature?: string | number | null
  color?: string | null
  warranty_months?: number | null
  image_url?: string | null
}

export type ProductFormLocation = { id: string | number; name: string }

type ProductFormSubmission = {
  body: Record<string, unknown>
  threshold: number
  temperature: string
  imageFile: File | null
  imageUrl: string
  removeImage: boolean
}

export function readProductForm(form: FormData, imageMaxMb: number): ProductFormSubmission {
  const fileValue = form.get('image_file')
  const imageFile = fileValue instanceof File && fileValue.size > 0 ? fileValue : null
  const imageUrl = String(form.get('image_url') || '').trim()
  const removeImage = form.get('remove_image') === 'on'
  const rawThreshold = String(form.get('low_stock_threshold') || '').trim()
  const threshold = Number(rawThreshold)
  if (!rawThreshold || !Number.isInteger(threshold) || threshold < 0 || threshold > 2147483647) {
    throw new Error('Прагът за ниска наличност трябва да е неотрицателно цяло число.')
  }

  const temperature = String(form.get('color_temperature') || '').trim()
  if (temperature) {
    const match = /^(\d{1,10})(?:\s*[-–—]\s*(\d{1,10}))?$/.exec(temperature)
    if (!match || Number(match[1]) > 2147483647 ||
        (match[2] !== undefined && (Number(match[2]) > 2147483647 || Number(match[1]) > Number(match[2])))) {
      throw new Error('Въведете валидна цветна температура или нарастващ диапазон, например 2700-6500.')
    }
  }
  if (imageFile && (imageFile.size > imageMaxMb * 1024 * 1024 || !['image/png', 'image/jpeg', 'image/webp'].includes(imageFile.type))) {
    throw new Error(`Изберете PNG, JPEG или WebP изображение с размер до ${imageMaxMb} MB.`)
  }

  const body: Record<string, unknown> = {
    name: form.get('name'),
    sku: form.get('sku'),
    category: form.get('category'),
    low_stock_threshold: threshold,
    price: Number(form.get('price')),
    barcode: form.get('barcode'),
    wattage: form.get('wattage') ? Number(form.get('wattage')) : null,
    voltage: form.get('voltage'),
    color_temperature: temperature || null,
    color: form.get('color'),
    warranty_months: form.get('warranty_months') ? Number(form.get('warranty_months')) : null,
  }
  const stock = form.get('stock')
  if (stock !== null) body.stock = Number(stock)
  return { body, threshold, temperature, imageFile, imageUrl, removeImage }
}

export async function addProductImageToPayload(submission: ProductFormSubmission) {
  if (submission.imageFile) submission.body.image_data_url = await imageFileAsDataUrl(submission.imageFile)
  else if (submission.removeImage) submission.body.remove_image = true
  else if (submission.imageUrl) submission.body.image_url = submission.imageUrl
}

function imageFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Файлът не може да бъде прочетен.'))
    reader.onerror = () => reject(new Error('Файлът не може да бъде прочетен.'))
    reader.readAsDataURL(file)
  })
}
