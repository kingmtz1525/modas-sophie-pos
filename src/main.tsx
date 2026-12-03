import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { registerSW } from 'virtual:pwa-register'
import { initKeyboardAware } from './lib/keyboard'
import { ErrorBoundary } from './lib/ErrorBoundary'
import { logAppError } from './lib/errorLog'

initKeyboardAware()
// AUD-61: los errores no capturados quedan en un diario local (ver Auditoría).
window.addEventListener('error', (e) => logAppError(e.message || 'Error desconocido', 'window'))
window.addEventListener('unhandledrejection', (e) => logAppError(String((e as PromiseRejectionEvent).reason?.message ?? (e as PromiseRejectionEvent).reason ?? 'Promesa rechazada'), 'promise'))
registerSW({ immediate: true })
createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>)
