import { useEffect, useRef, useState } from 'react'
import type { IScannerControls } from '@zxing/browser'
import type { BarcodeFormat as BarcodeFormatType, DecodeHintType as DecodeHintTypeType } from '@zxing/library'
import { Camera, Search, X } from 'lucide-react'

type NativeBarcodeDetector = {
  detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue: string }>>
}

type NativeBarcodeDetectorConstructor = {
  new(options: { formats: string[] }): NativeBarcodeDetector
  getSupportedFormats: () => Promise<string[]>
}

type CameraTrackCapabilities = MediaTrackCapabilities & {
  focusMode?: string[]
  zoom?: { min: number; max: number }
}

type CameraTrackConstraint = MediaTrackConstraintSet & {
  focusMode?: string
  zoom?: number
}

const nativeBarcodeFormats = [
  'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'code_93', 'itf', 'qr_code', 'data_matrix',
]

function cameraErrorMessage(error: unknown) {
  if (error instanceof Error && error.name === 'NotAllowedError') return 'Разрешете достъп до камерата в настройките на браузъра.'
  if (error instanceof Error && error.name === 'NotFoundError') return 'Не е намерена камера на устройството.'
  return 'Камерата не стартира. Проверете разрешението за камера и опитайте отново.'
}

function cameraDecodeErrorMessage(error: unknown) {
  if (error instanceof Error && error.name === 'NotReadableError') return 'Камерата се използва от друго приложение. Затворете го и опитайте отново.'
  if (error instanceof Error) return `Скенерът спря при обработката на кадъра (${error.name}). Затворете и отворете камерата отново.`
  return 'Скенерът спря при обработката на кадъра. Затворете и отворете камерата отново.'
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
  const [cameraStatus, setCameraStatus] = useState('')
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
    let videoStream: MediaStream | null = null
    let scanTimer: number | null = null
    let photoTimer: number | null = null
    let fallbackTimer: number | null = null
    const videoRefElement = videoRef.current
    const constraints: MediaStreamConstraints = {
      audio: false,
      video: {
        facingMode: { ideal: 'environment' },
        width: { ideal: 1920 },
        height: { ideal: 1080 },
      },
    }

    if (!videoRefElement) {
      setCameraError('Видео прозорецът не е наличен.')
      return
    }
    const video: HTMLVideoElement = videoRefElement

    function stopVideoStream(stream: MediaStream) {
      stream.getTracks().forEach((track) => track.stop())
      if (video.srcObject === stream) video.srcObject = null
    }

    async function configureCameraTrack(stream: MediaStream | null) {
      const track = stream?.getVideoTracks()[0]
      if (!track || typeof track.getCapabilities !== 'function') return

      try {
        const capabilities = track.getCapabilities() as CameraTrackCapabilities
        const trackConstraints: CameraTrackConstraint = {}
        if (capabilities.focusMode?.includes('continuous')) trackConstraints.focusMode = 'continuous'
        if (capabilities.zoom && capabilities.zoom.max > Math.max(capabilities.zoom.min, 1)) {
          trackConstraints.zoom = Math.min(capabilities.zoom.max, Math.max(capabilities.zoom.min, 2))
        }
        if (Object.keys(trackConstraints).length) await track.applyConstraints({ advanced: [trackConstraints] })
      } catch (error) {
        console.warn('Could not apply optional camera focus or zoom for barcode scanning.', error)
      }
    }

    async function startZxing(stream?: MediaStream) {
      const [{ BrowserMultiFormatReader, BrowserQRCodeReader }, {
        BarcodeFormat, ChecksumException, DecodeHintType, FormatException, NotFoundException,
      }] = await Promise.all([import('@zxing/browser'), import('@zxing/library')])
      if (!active) {
        stream?.getTracks().forEach((track) => track.stop())
        return
      }
      const scanStream = stream ?? await navigator.mediaDevices.getUserMedia(constraints)
      videoStream = scanStream
      if (!active) {
        stopVideoStream(scanStream)
        return
      }
      if (!stream) {
        await configureCameraTrack(scanStream)
        video.srcObject = scanStream
        await video.play()
      }
      if (!active) {
        stopVideoStream(scanStream)
        return
      }

      const hints = new Map<DecodeHintTypeType, boolean | BarcodeFormatType[]>([
        [DecodeHintType.POSSIBLE_FORMATS, [
          BarcodeFormat.EAN_13,
          BarcodeFormat.EAN_8,
          BarcodeFormat.UPC_A,
          BarcodeFormat.UPC_E,
          BarcodeFormat.CODE_128,
          BarcodeFormat.CODE_39,
          BarcodeFormat.CODE_93,
          BarcodeFormat.ITF,
          BarcodeFormat.QR_CODE,
          BarcodeFormat.DATA_MATRIX,
        ]],
        [DecodeHintType.TRY_HARDER, true],
      ])
      const reader = new BrowserMultiFormatReader(hints)
      const qrReader = new BrowserQRCodeReader(new Map([[DecodeHintType.TRY_HARDER, true]]))
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (context === null) throw new Error('Не може да се подготви сканирането на кадъра.')
      const canvasContext = context
      const videoTrack = scanStream.getVideoTracks()[0]
      let photoCapture = videoTrack && typeof ImageCapture !== 'undefined' ? new ImageCapture(videoTrack) : null

      setCameraStatus(photoCapture
        ? 'Резервният скенер търси QR в центъра и проверява снимка с висока резолюция...'
        : 'Резервният скенер търси QR код и баркод в центъра на кадъра...')
      const zxingControls: IScannerControls = {
        stop: () => {
          if (scanTimer !== null) window.clearTimeout(scanTimer)
          if (photoTimer !== null) window.clearTimeout(photoTimer)
          stopVideoStream(scanStream)
        },
      }
      cameraControls = zxingControls
      controlsRef.current = zxingControls
      let scanAttempt = 0
      let photoCaptureInProgress = false

      function decodeCanvasFrame(source: HTMLCanvasElement) {
        let result
        try {
          result = qrReader.decodeFromCanvas(source)
        } catch (error) {
          if (!(error instanceof NotFoundException) &&
            !(error instanceof FormatException) &&
            !(error instanceof ChecksumException)) throw error
        }
        scanAttempt += 1
        if (!result && scanAttempt % 3 === 0) {
          try {
            result = reader.decodeFromCanvas(source)
          } catch (error) {
            if (!(error instanceof NotFoundException) &&
              !(error instanceof FormatException) &&
              !(error instanceof ChecksumException)) throw error
          }
        }
        return result?.getText().trim() || ''
      }

      function handleDetectedCode(detectedCode: string) {
        if (!detectedCode || !active) return false
        active = false
        zxingControls.stop()
        setCameraOpen(false)
        onDetectedRef.current(detectedCode)
        return true
      }

      function scanFrame() {
        if (!active) return
        try {
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight) {
            const cropWidth = Math.round(video.videoWidth * 0.85)
            const cropHeight = Math.round(video.videoHeight * 0.6)
            const cropX = Math.round((video.videoWidth - cropWidth) / 2)
            const cropY = Math.round((video.videoHeight - cropHeight) / 2)
            const scale = Math.min(2, 1920 / cropWidth, 1200 / cropHeight)
            const outputWidth = Math.round(cropWidth * scale)
            const outputHeight = Math.round(cropHeight * scale)
            canvas.width = outputWidth
            canvas.height = outputHeight
            canvasContext.imageSmoothingEnabled = true
            canvasContext.imageSmoothingQuality = 'high'
            canvasContext.drawImage(video, cropX, cropY, cropWidth, cropHeight, 0, 0, outputWidth, outputHeight)
            if (handleDetectedCode(decodeCanvasFrame(canvas))) return
          }
          scanTimer = window.setTimeout(scanFrame, 200)
        } catch (error) {
          active = false
          setCameraError(cameraDecodeErrorMessage(error))
          zxingControls.stop()
        }
      }

      async function scanPhoto() {
        if (!active || !photoCapture || photoCaptureInProgress) return
        photoCaptureInProgress = true
        const capture = photoCapture
        try {
          const bitmap = await createImageBitmap(await capture.takePhoto())
          try {
            const cropWidth = Math.round(bitmap.width * 0.85)
            const cropHeight = Math.round(bitmap.height * 0.6)
            const cropX = Math.round((bitmap.width - cropWidth) / 2)
            const cropY = Math.round((bitmap.height - cropHeight) / 2)
            const scale = Math.min(2, 1920 / cropWidth, 1200 / cropHeight)
            const outputWidth = Math.round(cropWidth * scale)
            const outputHeight = Math.round(cropHeight * scale)
            canvas.width = outputWidth
            canvas.height = outputHeight
            canvasContext.drawImage(bitmap, cropX, cropY, cropWidth, cropHeight, 0, 0, outputWidth, outputHeight)
            handleDetectedCode(decodeCanvasFrame(canvas))
          } finally {
            bitmap.close()
          }
        } catch (error) {
          console.warn('High-resolution camera capture is unavailable; continuing video scanning.', error)
          photoCapture = null
          if (active) setCameraStatus('Снимката с висока резолюция не е налична; продължава видео сканирането...')
        } finally {
          photoCaptureInProgress = false
          if (active && photoCapture) photoTimer = window.setTimeout(() => void scanPhoto(), 1500)
        }
      }

      scanFrame()
      if (photoCapture) void scanPhoto()
    }

    async function startNative(detectorConstructor: NativeBarcodeDetectorConstructor) {
      const supportedFormats = await detectorConstructor.getSupportedFormats()
      const formats = nativeBarcodeFormats.filter((format) => supportedFormats.includes(format))
      if (!formats.length) {
        await startZxing()
        return
      }

      videoStream = await navigator.mediaDevices.getUserMedia(constraints)
      if (!active) {
        videoStream.getTracks().forEach((track) => track.stop())
        return
      }
      await configureCameraTrack(videoStream)
      video.srcObject = videoStream
      await video.play()
      if (!active) {
        videoStream.getTracks().forEach((track) => track.stop())
        return
      }

      setCameraStatus('Търсене на QR или баркод...')
      const detector = new detectorConstructor({ formats })
      let nativeScanning = true
      const nativeControls: IScannerControls = {
        stop: () => {
          if (scanTimer !== null) window.clearTimeout(scanTimer)
          if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
          if (videoStream) stopVideoStream(videoStream)
        },
      }
      cameraControls = nativeControls
      controlsRef.current = nativeControls

      function startZxingFallback() {
        if (!active || !nativeScanning) return
        nativeScanning = false
        if (scanTimer !== null) window.clearTimeout(scanTimer)
        if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
        setCameraStatus('QR/баркодът още не е открит. Опитва се резервният скенер...')
        cameraControls = null
        controlsRef.current = null
        void startZxing(videoStream ?? undefined).catch((error: unknown) => {
          if (active) setCameraError(cameraDecodeErrorMessage(error))
          if (videoStream) stopVideoStream(videoStream)
        })
      }

      fallbackTimer = window.setTimeout(startZxingFallback, 4000)

      async function scanFrame() {
        if (!active || !nativeScanning) return
        try {
          const results = await detector.detect(video)
          if (!active || !nativeScanning) return
          const detectedCode = results.find((result) => result.rawValue.trim())?.rawValue.trim()
          if (detectedCode) {
            active = false
            nativeScanning = false
            nativeControls.stop()
            setCameraOpen(false)
            onDetectedRef.current(detectedCode)
            return
          }
          scanTimer = window.setTimeout(() => void scanFrame(), 200)
        } catch {
          startZxingFallback()
        }
      }

      void scanFrame()
    }

    const detectorConstructor = (window as Window & { BarcodeDetector?: NativeBarcodeDetectorConstructor }).BarcodeDetector
    void (async () => {
      if (detectorConstructor) {
        try {
          await startNative(detectorConstructor)
          return
        } catch {
          if (!active) return
          await startZxing(videoStream ?? undefined)
          return
        }
      }
      await startZxing()
    })().catch((error: unknown) => {
      if (active) {
        setCameraError(cameraErrorMessage(error))
        cameraControls?.stop()
        if (videoStream) stopVideoStream(videoStream)
      }
    })

    return () => {
      active = false
      if (scanTimer !== null) window.clearTimeout(scanTimer)
      if (photoTimer !== null) window.clearTimeout(photoTimer)
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer)
      cameraControls?.stop()
      controlsRef.current?.stop()
      if (videoStream) stopVideoStream(videoStream)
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
      <button type="button" className="button button-outline small-button" disabled={disabled} onClick={() => { setCameraError(''); setCameraStatus('Стартиране на камерата...'); setCameraOpen(true) }}><Camera size={15} /> Камера</button>
    </div>
    {cameraOpen && <div className="modal-backdrop barcode-camera-backdrop">
      <section className="modal barcode-camera-modal" role="dialog" aria-modal="true" aria-labelledby="barcode-camera-title">
        <div className="modal-header"><h2 id="barcode-camera-title">Сканиране на QR или баркод</h2><button className="icon-btn" type="button" onClick={() => setCameraOpen(false)} aria-label="Затвори камерата"><X size={18} /></button></div>
        <div className="modal-fields">
          <div className="barcode-camera-view">
            <video ref={videoRef} className="barcode-camera-preview" autoPlay muted playsInline />
            <div className="barcode-camera-target" aria-hidden="true" />
          </div>
          <p>Поставете целия код в рамката, дръжте телефона неподвижно и осигурете добра светлина. Ако баркодът е вертикален, завъртете телефона на 90°.</p>
          {cameraStatus && <p aria-live="polite">{cameraStatus}</p>}
          {cameraError && <div className="notice notice-error" role="alert">{cameraError}</div>}
        </div>
      </section>
    </div>}
  </>
}
