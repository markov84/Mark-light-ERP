import { useEffect, useRef, useState } from 'react'
import type { IScannerControls } from '@zxing/browser'
import { Camera, Search, X } from 'lucide-react'

const expectedDecodeErrors = new Set(['NotFoundException', 'FormatException', 'ChecksumException'])

function cameraErrorMessage(error: unknown) {
  if (error instanceof Error && error.name === 'NotAllowedError') return 'Разрешете достъп до камерата в настройките на браузъра.'
  if (error instanceof Error && error.name === 'NotFoundError') return 'Не е намерена камера на устройството.'
  return 'Камерата не стартира. Проверете разрешението за камера и опитайте отново.'
}

export default function ProductCodeScanner({ label, onDetected, disabled = false, autoFocus = false }: {
  label: string
  onDetected: (code: string) => void
  disabled?: boolean
  autoFocus?: boolean
}) {
  const [code, setCode] = useState('')
  const [cameraOpen, setCameraOpen] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const videoRef = useRef<HTMLVideoElement>(null)
  const controlsRef = useRef<IScannerControls | null>(null)
  const onDetectedRef = useRef(onDetected)

  useEffect(() => {
    onDetectedRef.current = onDetected
  }, [onDetected])

  useEffect(() => {
    if (!cameraOpen) return
    let active = true
    let cameraControls: IScannerControls | null = null
    void import('@zxing/browser').then(({ BrowserMultiFormatReader }) => {
      if (!active) return
      const video = videoRef.current
      if (!video) {
        setCameraError('Видео прозорецът не е наличен.')
        return
      }
      const reader = new BrowserMultiFormatReader()
      return reader.decodeFromVideoDevice(undefined, video, (result, error, controls) => {
        if (result && active) {
          active = false
          controls.stop()
          setCameraOpen(false)
          const detectedCode = result.getText().trim()
          if (detectedCode) onDetectedRef.current(detectedCode)
        } else if (error && !expectedDecodeErrors.has(error.name)) {
          setCameraError('Скенерът не можа да прочете кода. Опитайте отново.')
        }
      })
    }).then((controls) => {
      if (!controls) return
      if (active) {
        cameraControls = controls
        controlsRef.current = controls
      } else controls.stop()
    }).catch((error: unknown) => {
      if (active) setCameraError(cameraErrorMessage(error))
    })

    return () => {
      active = false
      cameraControls?.stop()
      controlsRef.current?.stop()
      controlsRef.current = null
    }
  }, [cameraOpen])

  function submitCode() {
    const normalizedCode = code.trim()
    if (!normalizedCode) return
    setCode('')
    onDetectedRef.current(normalizedCode)
  }

  return <>
    <div className="product-code-scanner">
      <label className="form-field"><span>{label}</span><input autoFocus={autoFocus} disabled={disabled} value={code} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault()
          submitCode()
        }
      }} autoComplete="off" placeholder="Сканирайте или въведете код" /></label>
      <button type="button" className="button button-outline small-button" disabled={disabled || !code.trim()} onClick={submitCode}><Search size={15} /> Намери</button>
      <button type="button" className="button button-outline small-button" disabled={disabled} onClick={() => { setCameraError(''); setCameraOpen(true) }}><Camera size={15} /> Камера</button>
    </div>
    {cameraOpen && <div className="modal-backdrop barcode-camera-backdrop">
      <section className="modal barcode-camera-modal" role="dialog" aria-modal="true" aria-labelledby="barcode-camera-title">
        <div className="modal-header"><h2 id="barcode-camera-title">Сканиране на QR или баркод</h2><button className="icon-btn" type="button" onClick={() => setCameraOpen(false)} aria-label="Затвори камерата"><X size={18} /></button></div>
        <div className="modal-fields">
          <video ref={videoRef} className="barcode-camera-preview" autoPlay muted playsInline />
          <p>Насочете задната камера към кода.</p>
          {cameraError && <div className="notice notice-error" role="alert">{cameraError}</div>}
        </div>
      </section>
    </div>}
  </>
}
