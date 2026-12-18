import { money, round2 } from './money'
import type { DeliveryMethod } from './delivery'

/**
 * Lógica pura de crecimiento en línea (fase 5): cupones de descuento,
 * envío gratis desde un monto, clientes en línea para reactivar y enlace
 * directo para compartir un producto. Sin React ni red. Espeja la
 * migración 0035: el servidor revalida todo al crear el pedido.
 */

export type CouponKind = 'percent' | 'fixed'

export interface Coupon {
  id: string
  code: string
  kind: CouponKind
  value: number
  min_subtotal: number
  max_uses: number | null
  used_count: number
  expires_at: string | null
  is_active: boolean
}

/** Código como lo guarda el servidor: mayúsculas y sin espacios. */
export const normalizeCouponCode = (raw: string) =>
  (raw ?? '').trim().toUpperCase()

export const isValidCouponCode = (raw: string) =>
  /^[A-Z0-9][A-Z0-9_-]{2,23}$/.test(normalizeCouponCode(raw))

/**
 * Descuento sobre el subtotal de productos: porcentaje redondeado a
 * centavos o monto fijo, nunca más que el subtotal.
 */
export function couponDiscount(kind: CouponKind, value: number, subtotal: number): number {
  const sub = round2(Math.max(0, subtotal))
  const raw = kind === 'percent' ? round2(sub * Math.max(0, value) / 100) : round2(Math.max(0, value))
  return Math.min(sub, raw)
}

/** "10% de descuento" / "$50 de descuento" para admin y tienda. */
export const couponValueLabel = (kind: CouponKind, value: number) =>
  kind === 'percent' ? `${round2(value)}% de descuento` : `${money(value)} de descuento`

/** Valida cupones de la tabla admin. */
export function parseCoupons(raw: unknown): Coupon[] {
  if (!Array.isArray(raw)) return []
  const out: Coupon[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const c = item as Record<string, unknown>
    if (typeof c.id !== 'string' || typeof c.code !== 'string') continue
    out.push({
      id: c.id,
      code: normalizeCouponCode(c.code),
      kind: c.kind === 'percent' ? 'percent' : 'fixed',
      value: Math.max(0, round2(Number(c.value) || 0)),
      min_subtotal: Math.max(0, round2(Number(c.min_subtotal) || 0)),
      max_uses: c.max_uses == null ? null : Math.max(1, Math.floor(Number(c.max_uses) || 1)),
      used_count: Math.max(0, Math.floor(Number(c.used_count) || 0)),
      expires_at: typeof c.expires_at === 'string' ? c.expires_at : null,
      is_active: c.is_active !== false,
    })
  }
  return out.sort((a, b) => a.code.localeCompare(b.code, 'es'))
}

export interface CouponValidation {
  valid: boolean
  code: string
  kind: CouponKind | null
  value: number
  discount: number
  message: string
}

/** Valida lo que devuelve validate_coupon; inválido si no se entiende. */
export function parseCouponValidation(raw: unknown): CouponValidation {
  const bad: CouponValidation = {
    valid: false, code: '', kind: null, value: 0, discount: 0,
    message: 'Ese cupón no existe. Revisa el código.',
  }
  if (!raw || typeof raw !== 'object') return bad
  const r = raw as Record<string, unknown>
  return {
    valid: r.valid === true,
    code: typeof r.code === 'string' ? normalizeCouponCode(r.code) : '',
    kind: r.kind === 'percent' || r.kind === 'fixed' ? r.kind : null,
    value: Math.max(0, round2(Number(r.value) || 0)),
    discount: Math.max(0, round2(Number(r.discount) || 0)),
    message: typeof r.message === 'string' && r.message !== '' ? r.message : bad.message,
  }
}

// --- Envío gratis desde un monto -------------------------------------------

export interface FreeShippingState {
  /** Umbral configurado por el dueño; null = apagado. */
  threshold: number | null
  /** true si este pedido ya alcanzó envío gratis a domicilio. */
  free: boolean
  /** Cuánto falta de productos (ya con descuento) para alcanzarlo. */
  missing: number
}

/**
 * Estado del envío gratis: solo aplica a domicilio y sobre productos
 * menos descuento, igual que en el servidor.
 */
export function freeShippingState(
  threshold: number | null | undefined,
  amountAfterDiscount: number,
  method: DeliveryMethod,
): FreeShippingState {
  const t = threshold != null && Number.isFinite(threshold) && threshold > 0
    ? round2(threshold) : null
  if (t === null) return { threshold: null, free: false, missing: 0 }
  const amount = round2(Math.max(0, amountAfterDiscount))
  const reached = amount >= t
  return {
    threshold: t,
    free: reached && method === 'domicilio',
    missing: reached ? 0 : round2(t - amount),
  }
}

/** Aviso para la tienda/carrito; null si no hay umbral configurado. */
export function freeShippingLabel(state: FreeShippingState): string | null {
  if (state.threshold === null) return null
  if (state.free) return '¡Tu envío a domicilio es gratis en este pedido!'
  if (state.missing > 0) {
    return `Envío gratis a domicilio en compras desde ${money(state.threshold)} de productos. ` +
      `Te faltan ${money(state.missing)}.`
  }
  return `Envío gratis a domicilio en compras desde ${money(state.threshold)} de productos.`
}

// --- Clientes en línea ------------------------------------------------------

export interface OnlineCustomer {
  customer_name: string
  customer_phone: string
  orders_count: number
  delivered_count: number
  total_spent: number
  pending_balance: number
  last_order_at: string
  last_folio: string
}

/** Valida lo que devuelve list_online_customers. */
export function parseOnlineCustomers(raw: unknown): OnlineCustomer[] {
  if (!Array.isArray(raw)) return []
  const out: OnlineCustomer[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const c = item as Record<string, unknown>
    if (typeof c.customer_phone !== 'string' || c.customer_phone === '') continue
    out.push({
      customer_name: typeof c.customer_name === 'string' ? c.customer_name : '',
      customer_phone: c.customer_phone,
      orders_count: Math.max(0, Math.floor(Number(c.orders_count) || 0)),
      delivered_count: Math.max(0, Math.floor(Number(c.delivered_count) || 0)),
      total_spent: Math.max(0, round2(Number(c.total_spent) || 0)),
      pending_balance: Math.max(0, round2(Number(c.pending_balance) || 0)),
      last_order_at: typeof c.last_order_at === 'string' ? c.last_order_at : '',
      last_folio: typeof c.last_folio === 'string' ? c.last_folio : '',
    })
  }
  return out
}

/** Mensaje de reactivación por WhatsApp con el link de la tienda. */
export function reactivationMessage(
  businessName: string, customerName: string, shopLink: string,
): string {
  const first = (customerName ?? '').trim().split(/\s+/)[0] || ''
  return `Hola${first ? `, ${first}` : ''}. Soy de ${businessName}. ` +
    'Tenemos productos nuevos en la tienda en línea, por si quieres verlos: ' +
    `${shopLink} Puedes apartar tu pedido ahí mismo y te lo guardamos 24 horas. ¡Gracias por tu compra anterior!`
}

// --- Compartir un producto --------------------------------------------------

/** Link directo a un producto de la tienda: /tienda/<slug>?p=<id>. */
export const productShareUrl = (origin: string, slug: string, productId: string) =>
  `${origin.replace(/\/$/, '')}/tienda/${slug}?p=${encodeURIComponent(productId)}`

/** Texto para compartir el producto por WhatsApp. */
export function shareProductMessage(
  businessName: string, productName: string, price: number, url: string,
): string {
  return `Mira este producto de ${businessName}: ${productName} — ${money(price)}. ` +
    `Pídelo en línea aquí: ${url}`
}
