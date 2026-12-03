/** AUD-61: registro de los últimos errores de la app (fallos de render,
 *  promesas sin capturar). Diario local en este teléfono + cola que se envía
 *  a la tabla `error_reports` cuando hay internet y se sabe quién está
 *  usando la app. El envío nunca bloquea ni rompe nada: si falla, la cola
 *  queda para el siguiente intento. */
import { supabase } from './supabase'

export interface AppError { at: string; message: string; where: string }
const KEY = 'msp.errors'
const MAX = 20

export const logAppError = (message: string, where: string, stack?: string) => {
  try {
    const prev = JSON.parse(localStorage.getItem(KEY) ?? '[]') as AppError[]
    const next = [{ at: new Date().toISOString(), message: message.slice(0, 300), where }, ...prev].slice(0, MAX)
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch { /* almacenamiento no disponible: se ignora */ }
  queueErrorReport({ message: message.slice(0, 300), stack: stack?.slice(0, 2000) ?? null, url: typeof location !== 'undefined' ? location.href.slice(0, 300) : '', source: where })
}

export const readAppErrors = (): AppError[] => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as AppError[] } catch { return [] }
}

export const clearAppErrors = () => {
  try { localStorage.removeItem(KEY) } catch { /* ignorar */ }
}

// --- Cola de reporte remoto ---

interface QueuedReport { id: string; message: string; stack: string | null; url: string; source: string }
const QUEUE_KEY = 'msp.error-queue'
const QUEUE_MAX = 20
const CONTEXT_KEY = 'msp.error-context'

/** Contexto del teléfono (lo escribe AuthProvider al cargar la sesión): de
 *  qué negocio, sucursal y empleado es cada error reportado. */
export const writeErrorContext = (ctx: { userId: string | null; businessId: string | null; branchId: string | null }) => {
  try { localStorage.setItem(CONTEXT_KEY, JSON.stringify(ctx)) } catch { /* ignorar */ }
}
const readErrorContext = (): { userId: string | null; businessId: string | null; branchId: string | null } | null => {
  try { return JSON.parse(localStorage.getItem(CONTEXT_KEY) ?? 'null') } catch { return null }
}

const readQueue = (): QueuedReport[] => {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? '[]') as QueuedReport[] } catch { return [] }
}

export const queueErrorReport = (r: Omit<QueuedReport, 'id'>) => {
  try {
    const next = [{ ...r, id: crypto.randomUUID() }, ...readQueue()].slice(0, QUEUE_MAX)
    localStorage.setItem(QUEUE_KEY, JSON.stringify(next))
  } catch { /* ignorar */ }
}

let flushing = false
/** Envía los errores en cola a `error_reports`. Sin contexto de sesión aún,
 *  no se envía nada (se reintenta luego); sin internet, la cola queda. */
export const flushErrorReports = async (): Promise<void> => {
  if (flushing || (typeof navigator !== 'undefined' && !navigator.onLine)) return
  const queue = readQueue()
  if (queue.length === 0) return
  const ctx = readErrorContext()
  if (!ctx?.userId) return
  flushing = true
  try {
    const { error } = await supabase.from('error_reports').insert(
      queue.map((r) => ({
        message: r.message, stack: r.stack, url: r.url, source: r.source,
        business_id: ctx.businessId, branch_id: ctx.branchId, user_id: ctx.userId,
      })),
    )
    if (error) return
    const sent = new Set(queue.map((r) => r.id))
    try { localStorage.setItem(QUEUE_KEY, JSON.stringify(readQueue().filter((r) => !sent.has(r.id)))) } catch { /* ignorar */ }
  } catch { /* red caída a mitad del envío: la cola queda para luego */ } finally { flushing = false }
}
