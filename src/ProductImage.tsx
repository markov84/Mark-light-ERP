import { useState } from 'react'
import { Package } from 'lucide-react'

export default function ProductImage({ imageUrl, alt, className = '' }: { imageUrl?: string | null; alt: string; className?: string }) {
  const [failedImageUrl, setFailedImageUrl] = useState('')
  const failed = Boolean(imageUrl) && failedImageUrl === imageUrl

  return <span className={`product-image ${className}`} aria-label={alt}>
    {imageUrl && !failed
      ? <img src={imageUrl} alt={alt} loading="lazy" onError={() => setFailedImageUrl(imageUrl)} />
      : <Package size={18} aria-hidden="true" />}
  </span>
}
