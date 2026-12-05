import { supabase } from './supabase'
import { branchKey, readJson, writeJson } from './storage'

/**
 * Ventas sin internet (AUD-31): cuando el cobro falla por falta de conexión,
 * la venta NO se pierde: queda guardada en este teléfono y se envía sola
 * cuando vuelve internet. La clave del carrito (p_key) es la misma, así que
 * si la venta ya se había registrado en el servidor sin que el teléfono lo
 * supiera, el reintento no la duplica: create_sale devuelve la venta que ya
 * existe en vez de crear otra.
 *
 * Límites honestos: el stock que se ve sin internet es el último guardado
 * (puede estar desactualizado); al sincronizar, el servidor revisa las
 * existencias y si ya no alcanzan, la venta queda pendiente con el error a la
 * vista para que el dueño la resuelva. La venta también queda pendiente si la
 * caja con la que se cobró ya se cerró: en ese caso se puede descartar desde
 * la lista de pendientes y volver a cobrarla.
 */

export interface QueuedSaleItem {
  variant_id?: string | null
  quantity: number
  discount: number
  description?: string
  unit_price?: number
}

export interface QueuedSalePayment {
  method_id: string
  amount: number
}

export interface QueuedSale {
  /** La clave de idempotencia del carrito: la misma que se mandó al cobrar. */
  key: string
  branchId: string
  sessionId: string
  items: QueuedSaleItem[]
  payments: QueuedSalePayment[]
  customerId: string | null
  discount: number
  received: number | null
  change: number | null
  smsPhone: string | null
  total: number
  /** Recargo por pago con tarjeta que el cliente aceptó pagar (0 si no hubo). */
  surcharge?: number
  createdAt: string
  /** Último error al intentar enviarla (null si nunca se ha intentado). */
  lastError: string | null
}

const queueKey = (userId: string, branchId: string) => branchKey(userId, branchId, 'offline-sales')

export function readQueue(userId: string, branchId: string): QueuedSale[] {
  return readJson<QueuedSale[]>(queueKey(userId, branchId)) ?? []
}

/** Guarda una venta en la cola. Devuelve false si el teléfono no deja guardarla. */
export function queueSale(userId: string, branchId: string, sale: QueuedSale): boolean {
  const list = readQueue(userId, branchId)
  if (list.some((s) => s.key === sale.key)) return true // ya estaba en cola
  return writeJson(queueKey(userId, branchId), [...list, sale])
}

export function removeQueued(userId: string, branchId: string, key: string) {
  writeJson(queueKey(userId, branchId), readQueue(userId, branchId).filter((s) => s.key !== key))
}

export function setQueuedError(userId: string, branchId: string, key: string, message: string) {
  writeJson(
    queueKey(userId, branchId),
    readQueue(userId, branchId).map((s) => (s.key === key ? { ...s, lastError: message } : s)),
  )
}

/**
 * Envía las ventas pendientes, en el orden en que se cobraron. Devuelve
 * cuántas se enviaron y cuántas quedaron. Un error de red detiene el envío
 * (sigue sin internet); un error de datos deja esa venta pendiente con su
 * mensaje y sigue con las demás.
 */
export async function syncQueue(userId: string, branchId: string): Promise<{ sent: number; failed: number; stoppedOffline: boolean }> {
  let sent = 0
  let failed = 0
  let stoppedOffline = false
  for (const sale of readQueue(userId, branchId)) {
    const { data, error } = await supabase.rpc('create_sale', {
      p_branch: sale.branchId,
      p_session: sale.sessionId,
      p_items: sale.items,
      p_payments: sale.payments,
      p_customer: sale.customerId,
      p_discount: sale.discount,
      p_key: sale.key,
      p_received: sale.received,
      p_change: sale.change,
      p_surcharge: sale.surcharge ?? 0,
    })
    if (!error && data) {
      removeQueued(userId, branchId, sale.key)
      sent += 1
      continue
    }
    const msg = error && typeof error === 'object' && 'message' in error
      ? String((error as { message: unknown }).message)
      : 'Error al enviar la venta'
    if (/Failed to fetch|NetworkError|Load failed|tardó demasiado/i.test(msg)) {
      stoppedOffline = true
      break
    }
    setQueuedError(userId, branchId, sale.key, msg)
    failed += 1
  }
  return { sent, failed, stoppedOffline }
}
