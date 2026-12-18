import { money, round2 } from './money'

/**
 * Lógica pura de la PREVENTA por pedido (compra colectiva): el producto
 * se publica con meta de piezas y fecha de cierre; los apartados cuentan
 * para la meta y, si se alcanza, César compra el lote y entrega al
 * llegar. Sin React ni red, para poder probarla sola.
 */

export type SaleMode = 'normal' | 'preventa'

/** Datos de preventa de un producto tal como los manda el catálogo. */
export interface PreorderInfo {
  sale_mode: SaleMode
  /** Meta de piezas que fijó César; null en venta normal. */
  goal: number | null
  /** Piezas apartadas en pedidos no cancelados. */
  reserved: number
  /** Fecha/hora de cierre ISO; null en venta normal. */
  closes_at: string | null
  goal_reached: boolean
  closed: boolean
}

export const NORMAL_PREORDER: PreorderInfo = {
  sale_mode: 'normal', goal: null, reserved: 0,
  closes_at: null, goal_reached: false, closed: false,
}

const posInt = (v: unknown): number | null => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Lee los campos de preventa de un producto de get_public_catalog. */
export function parsePreorderInfo(p: Record<string, unknown>): PreorderInfo {
  if (p.sale_mode !== 'preventa') return { ...NORMAL_PREORDER }
  const goal = posInt(p.preorder_goal)
  const reserved = Math.max(0, Math.floor(Number(p.preorder_reserved) || 0))
  const closesAt = typeof p.preorder_closes_at === 'string' && p.preorder_closes_at
    ? p.preorder_closes_at : null
  return {
    sale_mode: 'preventa',
    goal,
    reserved,
    closes_at: closesAt,
    goal_reached: p.preorder_goal_reached === true
      || (goal !== null && reserved >= goal),
    closed: p.preorder_closed === true
      || (closesAt !== null && new Date(closesAt).getTime() <= Date.now()),
  }
}

export type PreorderState =
  | 'normal' | 'en-curso' | 'meta-alcanzada' | 'cerrada' | 'cerrada-sin-meta'

/** Estado de la preventa en este momento (now inyectable para pruebas). */
export function preorderState(
  info: PreorderInfo, now: Date = new Date(),
): PreorderState {
  if (info.sale_mode !== 'preventa') return 'normal'
  const closed = info.closed
    || (info.closes_at !== null && new Date(info.closes_at).getTime() <= now.getTime())
  const reached = info.goal !== null && info.reserved >= info.goal
  if (closed) return reached ? 'cerrada' : 'cerrada-sin-meta'
  return reached ? 'meta-alcanzada' : 'en-curso'
}

/** ¿Todavía se puede apartar? Cerrada por fecha ya no, meta alcanzada sí. */
export const canPreorder = (info: PreorderInfo, now: Date = new Date()) => {
  const s = preorderState(info, now)
  return s === 'en-curso' || s === 'meta-alcanzada'
}

/** Porcentaje de la barra de progreso, topado a 100. */
export function preorderProgress(info: PreorderInfo): number {
  if (!info.goal || info.goal <= 0) return 0
  return Math.min(100, Math.round((info.reserved / info.goal) * 100))
}

/** "Van 7 de 10 piezas" / "¡Meta alcanzada! Van 12 de 10 piezas". */
export function preorderProgressLabel(info: PreorderInfo): string {
  if (!info.goal) return ''
  const base = `Van ${info.reserved} de ${info.goal} piezas`
  return info.reserved >= info.goal ? `¡Meta alcanzada! ${base}` : base
}

/** "Faltan 3 piezas para la meta" / "Falta 1 pieza…" / '' si ya se alcanzó. */
export function preorderMissingLabel(info: PreorderInfo): string {
  if (!info.goal || info.reserved >= info.goal) return ''
  const missing = info.goal - info.reserved
  return missing === 1
    ? 'Falta 1 pieza para la meta'
    : `Faltan ${missing} piezas para la meta`
}

/** "vie 20 dic" en horario de México, sin puntos de abreviatura. */
export function preorderDateLabel(iso: string): string {
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('es-MX', {
    weekday: 'short', day: 'numeric', month: 'short',
    timeZone: 'America/Mexico_City',
  }).formatToParts(d)
  const get = (t: string) => (parts.find((x) => x.type === t)?.value ?? '').replace(/\./g, '')
  return `${get('weekday')} ${get('day')} ${get('month')}`.trim()
}

/** "Cierra el vie 20 dic" / "Cerró el vie 20 dic" / '' sin fecha. */
export function preorderClosesLabel(
  info: PreorderInfo, now: Date = new Date(),
): string {
  if (!info.closes_at) return ''
  const label = preorderDateLabel(info.closes_at)
  if (!label) return ''
  const closed = new Date(info.closes_at).getTime() <= now.getTime()
  return closed ? `Cerró el ${label}` : `Cierra el ${label}`
}

/** Texto corto de preventa para tarjeta/carrito/seguimiento. */
export const PREORDER_NOTE =
  'Preventa: se aparta con el 50% de anticipo y se entrega al llegar el pedido.'

/**
 * Validación del formulario de Catálogo al publicar una preventa:
 * meta mayor que 0 y fecha de cierre futura. Devuelve el error o ''.
 */
export function preorderFormError(opts: {
  published: boolean
  mode: SaleMode
  goal: string
  closesAt: string
  now?: Date
}): string {
  if (!opts.published || opts.mode !== 'preventa') return ''
  const goal = Math.floor(Number(opts.goal))
  if (!Number.isFinite(goal) || goal <= 0) {
    return 'En preventa, escribe la meta de piezas (mayor que 0).'
  }
  if (!opts.closesAt) return 'En preventa, elige la fecha de cierre.'
  const closes = new Date(opts.closesAt).getTime()
  if (!Number.isFinite(closes)) return 'La fecha de cierre de la preventa no es válida.'
  if (closes <= (opts.now ?? new Date()).getTime()) {
    return 'La fecha de cierre de la preventa debe ser futura.'
  }
  return ''
}

/** ISO → valor para <input type="datetime-local"> en hora local. */
export function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (!Number.isFinite(d.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// --- Resumen de preventas para el admin (list_preorder_summary) ------------

export interface PreorderRefund {
  order_id: string
  folio: string
  customer_name: string
  customer_phone: string
  paid: number
  total: number
}

export interface PreorderSummary {
  product_id: string
  product_name: string
  image_url: string
  published: boolean
  goal: number | null
  reserved: number
  closes_at: string | null
  goal_reached: boolean
  closed: boolean
  state: Exclude<PreorderState, 'normal'>
  /** Pedidos con anticipo por devolver (solo cerrada sin meta). */
  refunds: PreorderRefund[]
}

export const PREORDER_STATE_LABEL: Record<PreorderSummary['state'], string> = {
  'en-curso': 'En curso',
  'meta-alcanzada': '¡Meta alcanzada!',
  cerrada: 'Cerrada · meta alcanzada',
  'cerrada-sin-meta': 'Cerrada sin meta',
}

/** Valida lo que devuelve list_preorder_summary. */
export function parsePreorderSummary(raw: unknown): PreorderSummary[] {
  if (!Array.isArray(raw)) return []
  const out: PreorderSummary[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    if (typeof p.product_id !== 'string' || typeof p.product_name !== 'string') continue
    const refunds: PreorderRefund[] = []
    for (const rItem of Array.isArray(p.refunds) ? p.refunds : []) {
      if (!rItem || typeof rItem !== 'object') continue
      const r = rItem as Record<string, unknown>
      if (typeof r.order_id !== 'string' || typeof r.folio !== 'string') continue
      const paid = round2(Number(r.paid) || 0)
      if (paid <= 0) continue
      refunds.push({
        order_id: r.order_id,
        folio: r.folio,
        customer_name: typeof r.customer_name === 'string' ? r.customer_name : '',
        customer_phone: typeof r.customer_phone === 'string' ? r.customer_phone : '',
        paid,
        total: round2(Number(r.total) || 0),
      })
    }
    const info: PreorderInfo = {
      sale_mode: 'preventa',
      goal: posInt(p.goal),
      reserved: Math.max(0, Math.floor(Number(p.reserved) || 0)),
      closes_at: typeof p.closes_at === 'string' && p.closes_at ? p.closes_at : null,
      goal_reached: p.goal_reached === true,
      closed: p.closed === true,
    }
    const state = preorderState(info)
    out.push({
      product_id: p.product_id,
      product_name: p.product_name,
      image_url: typeof p.image_url === 'string' ? p.image_url : '',
      published: p.published === true,
      goal: info.goal,
      reserved: info.reserved,
      closes_at: info.closes_at,
      goal_reached: info.goal_reached,
      closed: info.closed,
      state: state === 'normal' ? 'en-curso' : state,
      refunds,
    })
  }
  return out
}

/** Mensaje de WhatsApp para devolver el anticipo si no se alcanzó la meta. */
export function preorderRefundMessage(
  businessName: string, productName: string, refund: PreorderRefund,
): string {
  const first = refund.customer_name.trim().split(/\s+/)[0] || ''
  return `Hola${first ? `, ${first}` : ''}. Soy de ${businessName}. ` +
    `La preventa de ${productName} (tu pedido ${refund.folio}) cerró y no se ` +
    `alcanzó la meta, así que no se hará el pedido. Te devuelvo tu anticipo ` +
    `de ${money(refund.paid)}. ¿Me pasas tu CLABE o prefieres que te lo ` +
    'entregue en efectivo? Una disculpa y gracias por apartar.'
}
