import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import './index.css'
import { registerSW } from 'virtual:pwa-register'
import { initKeyboardAware } from './lib/keyboard'
import { ErrorBoundary } from './lib/ErrorBoundary'
import { flushErrorReports, logAppError } from './lib/errorLog'

initKeyboardAware()
// Que la app se sienta app y no navegador: sin el menú de mantener
// presionado (el de "Abrir en Chrome", "Copiar vínculo"...). En los campos
// de texto no se bloquea, para que pegar siga funcionando.
document.addEventListener('contextmenu', (e) => {
  const t = e.target as HTMLElement | null
  if (t?.closest('input, textarea, select, [contenteditable]')) return
  e.preventDefault()
})
// AUD-61: los errores no capturados quedan en un diario local (ver Auditoría)
// y se reportan a la base para que el dueño los vea desde cualquier teléfono.
window.addEventListener('error', (e) => {
  logAppError(e.message || 'Error desconocido', 'window', e.error instanceof Error ? e.error.stack : undefined)
  void flushErrorReports()
})
window.addEventListener('unhandledrejection', (e) => {
  const reason = (e as PromiseRejectionEvent).reason
  logAppError(String(reason?.message ?? reason ?? 'Promesa rechazada'), 'promise', reason instanceof Error ? reason.stack : undefined)
  void flushErrorReports()
})
window.addEventListener('online', () => { void flushErrorReports() })
setTimeout(() => { void flushErrorReports() }, 5000)
setInterval(() => { void flushErrorReports() }, 60000)
registerSW({ immediate: true })
createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary><App /></ErrorBoundary></StrictMode>)
