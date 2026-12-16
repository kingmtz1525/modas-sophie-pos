import { useEffect, useRef, useState } from 'react'
import { Capacitor } from '@capacitor/core'
import { Icon, useBodyScrollLock } from './ui'
import { registerBackAction } from '../lib/backStack'
import { cleanScannedCode, shouldAcceptScan, type LastScan } from '../lib/barcode'
import type { DecodeHintType as DecodeHintTypeT } from '@zxing/library'

/**
 * Lector de código de barras con la cámara del teléfono (solo SOPHIE PHONE;
 * quien lo monta decide si el negocio es de accesorios).
 *
 * Detección: BarcodeDetector nativo cuando el navegador lo trae (Chrome en
 * Android: rápido y sin costo), y si no, ZXing cargado con import() en ese
 * momento, para no engordar el paquete inicial de nadie.
 *
 * Quien lo usa decide qué hacer con cada código en onScan y puede mostrar
 * el resultado en `status` sin cerrar: en Venta se sigue escaneando artículo
 * tras artículo hasta tocar "Listo"; en Catálogo se cierra al primer código.
 */
export interface ScanStatus { kind: 'ok' | 'err'; text: string }

const FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code']

// BarcodeDetector aún no está en los tipos de TypeScript: forma mínima.
interface DetectedBarcode { rawValue: string }
interface BarcodeDetectorLike { detect: (source: CanvasImageSource) => Promise<DetectedBarcode[]> }
interface BarcodeDetectorCtor {
  new (options?: { formats?: string[] }): BarcodeDetectorLike
  getSupportedFormats?: () => Promise<string[]>
}

export default function BarcodeScanner({ title = 'Escanear código', hint, status, doneLabel = 'Listo', onScan, onClose }: {
  title?: string
  hint?: string
  status?: ScanStatus | null
  doneLabel?: string
  onScan: (code: string) => void
  onClose: () => void
}) {
  useBodyScrollLock(true)
  const videoRef = useRef<HTMLVideoElement>(null)
  const onScanRef = useRef(onScan)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onScanRef.current = onScan; onCloseRef.current = onClose })
  const [error, setError] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  // Cada "Reintentar" sube el intento y relanza el arranque de la cámara
  // sin cerrar el lector (p. ej. tras dar el permiso en Ajustes).
  const [attempt, setAttempt] = useState(0)
  const [torchOn, setTorchOn] = useState(false)
  const [hasTorch, setHasTorch] = useState(false)
  const trackRef = useRef<MediaStreamTrack | null>(null)

  // Gesto/botón de regresar: cierra el lector, no cambia de pantalla.
  useEffect(() => registerBackAction(() => onCloseRef.current()), [])

  useEffect(() => {
    let alive = true
    let stream: MediaStream | null = null
    let raf = 0
    let stopZxing: (() => void) | null = null
    let last: LastScan | null = null
    let audio: AudioContext | null = null

    const beep = () => {
      try {
        audio ??= new AudioContext()
        void audio.resume()
        const osc = audio.createOscillator()
        const gain = audio.createGain()
        osc.frequency.value = 1560
        gain.gain.setValueAtTime(0.12, audio.currentTime)
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.09)
        osc.connect(gain).connect(audio.destination)
        osc.start()
        osc.stop(audio.currentTime + 0.1)
      } catch { /* sin sonido no pasa nada: la vibración avisa igual */ }
    }
    const accept = (raw: string) => {
      const code = cleanScannedCode(raw)
      const now = Date.now()
      if (!shouldAcceptScan(last, code, now)) return
      last = { code, at: now }
      try { navigator.vibrate?.(60) } catch { /* ignorar */ }
      beep()
      onScanRef.current(code)
    }

    const startNative = async (video: HTMLVideoElement): Promise<boolean> => {
      const Ctor = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector
      if (!Ctor) return false
      let formats = FORMATS
      try {
        const supported = await Ctor.getSupportedFormats?.()
        if (supported) formats = FORMATS.filter((f) => supported.includes(f))
      } catch { /* se intenta con la lista completa */ }
      if (formats.length === 0) return false
      let detector: BarcodeDetectorLike
      try { detector = new Ctor({ formats }) } catch { return false }
      let busy = false
      const loop = () => {
        if (!alive) return
        raf = requestAnimationFrame(loop)
        if (busy || video.readyState < 2) return
        busy = true
        detector.detect(video)
          .then((found) => { if (alive && found.length > 0) accept(found[0].rawValue) })
          .catch(() => { /* un cuadro borroso no es error: se sigue */ })
          .finally(() => { busy = false })
      }
      loop()
      return true
    }

    const startZxing = async (video: HTMLVideoElement, media: MediaStream) => {
      const [{ BrowserMultiFormatReader }, { BarcodeFormat, DecodeHintType }] = await Promise.all([
        import('@zxing/browser'),
        import('@zxing/library'),
      ])
      if (!alive) return
      const hints = new Map<DecodeHintTypeT, unknown>()
      hints.set(DecodeHintType.POSSIBLE_FORMATS, [
        BarcodeFormat.EAN_13, BarcodeFormat.EAN_8, BarcodeFormat.UPC_A, BarcodeFormat.UPC_E,
        BarcodeFormat.CODE_128, BarcodeFormat.CODE_39, BarcodeFormat.ITF, BarcodeFormat.QR_CODE,
      ])
      const reader = new BrowserMultiFormatReader(hints, { delayBetweenScanAttempts: 60, delayBetweenScanSuccess: 0 })
      const controls = await reader.decodeFromStream(media, video, (result) => {
        if (alive && result) accept(result.getText())
      })
      stopZxing = () => controls.stop()
      if (!alive) stopZxing()
    }

    const permissionError = Capacitor.isNativePlatform()
      ? 'No diste permiso para usar la cámara. Actívalo en Ajustes del teléfono > Apps > Sophie POS > Permisos > Cámara y toca Reintentar.'
      : 'No diste permiso para usar la cámara. Actívalo en los ajustes del navegador (permiso de cámara para este sitio) y toca Reintentar.'

    const start = async () => {
      setError(null)
      setReady(false)
      setTorchOn(false)
      setHasTorch(false)
      // En la APK el WebView niega getUserMedia (NotAllowedError) aunque el
      // permiso de Android ya esté activado en Ajustes, si la app nunca lo
      // pidió en tiempo de ejecución. Se pide primero con el plugin de
      // Capacitor; Reintentar relanza este arranque y repite la petición.
      // Si el plugin no existe (APK vieja) o falla, se cae al intento de
      // siempre con getUserMedia para no romper nada.
      // Detalle técnico corto al final del aviso, para diagnosticar con la
      // captura de Cesar qué paso está negando la cámara.
      let permDetail = 'n/a'
      const withDetail = (msg: string, cameraDetail: string) =>
        `${msg} (detalle: permiso=${permDetail}, cámara=${cameraDetail})`
      if (Capacitor.isNativePlatform()) {
        try {
          const { Camera } = await import('@capacitor/camera')
          const perm = await Camera.requestPermissions({ permissions: ['camera'] })
          permDetail = perm.camera
          if (!alive) return
          if (perm.camera !== 'granted') {
            setError(withDetail(permissionError, 'sin intentar'))
            return
          }
        } catch { permDetail = 'error' /* sin plugin: se intenta getUserMedia igual */ }
        if (!alive) return
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(withDetail('Este navegador no permite usar la cámara. Escribe el código a mano o usa el lector físico.', 'no disponible'))
        return
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        })
      } catch (e) {
        if (!alive) return
        const name = e instanceof Error ? e.name : ''
        setError(withDetail(name === 'NotAllowedError' || name === 'SecurityError'
          ? permissionError
          : name === 'NotFoundError' || name === 'OverconstrainedError'
            ? 'No se encontró una cámara en este teléfono. Escribe el código a mano.'
            : 'No se pudo abrir la cámara. Cierra otras apps que la estén usando y vuelve a intentar.',
        name || 'error desconocido'))
        return
      }
      if (!alive) { stream.getTracks().forEach((t) => t.stop()); return }
      const video = videoRef.current
      if (!video) return
      video.srcObject = stream
      try { await video.play() } catch { /* el atributo autoPlay lo intenta igual */ }
      const track = stream.getVideoTracks()[0] ?? null
      trackRef.current = track
      const caps = track?.getCapabilities?.() as (MediaTrackCapabilities & { torch?: boolean }) | undefined
      if (caps?.torch) setHasTorch(true)
      setReady(true)
      if (!(await startNative(video))) {
        try { await startZxing(video, stream) } catch {
          if (alive) setError(withDetail('No se pudo iniciar el lector en este navegador. Escribe el código a mano.', 'lector no inició'))
        }
      }
    }
    void start()

    return () => {
      alive = false
      cancelAnimationFrame(raf)
      stopZxing?.()
      stream?.getTracks().forEach((t) => t.stop())
      trackRef.current = null
      if (audio) void audio.close().catch(() => undefined)
    }
  }, [attempt])

  const toggleTorch = async () => {
    const track = trackRef.current
    if (!track) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn } as MediaTrackConstraintSet] })
      setTorchOn(!torchOn)
    } catch { setHasTorch(false) }
  }

  return (
    <div className="scan-overlay" role="dialog" aria-modal="true" aria-label={title}>
      {/* Oculto hasta que haya stream: sin él, el WebView pinta un botón
          de play gigante sobre el video vacío. */}
      <video ref={videoRef} className={ready && !error ? 'scan-video' : 'scan-video scan-video-hidden'} autoPlay playsInline muted />
      <div className="scan-top">
        <strong>{title}</strong>
        <button type="button" className="scan-close" aria-label="Cerrar lector" onClick={onClose}><Icon name="x" size={24} /></button>
      </div>
      {!error && (
        <div className="scan-frame" aria-hidden="true">
          <span className="scan-corner tl" /><span className="scan-corner tr" />
          <span className="scan-corner bl" /><span className="scan-corner br" />
          <span className="scan-line" />
        </div>
      )}
      <div className="scan-bottom">
        {error ? (
          <div className="scan-error" role="alert">
            <p>{error}</p>
            <div className="scan-actions">
              <button type="button" className="btn btn-ghost scan-done" onClick={onClose}>Cerrar</button>
              <button type="button" className="btn btn-primary scan-done" onClick={() => setAttempt((a) => a + 1)}>Reintentar</button>
            </div>
          </div>
        ) : (
          <>
            {status
              ? <p className={`scan-status scan-status-${status.kind}`} role="status">{status.text}</p>
              : <p className="scan-hint">{ready ? (hint ?? 'Apunta la cámara al código de barras') : 'Abriendo la cámara…'}</p>}
            <div className="scan-actions">
              {hasTorch && (
                <button type="button" className={torchOn ? 'scan-torch on' : 'scan-torch'} aria-pressed={torchOn} onClick={() => void toggleTorch()}>
                  {torchOn ? 'Apagar linterna' : 'Linterna'}
                </button>
              )}
              <button type="button" className="btn btn-primary scan-done" onClick={onClose}>{doneLabel}</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
