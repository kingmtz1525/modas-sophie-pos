import { money, round2 } from './money'

/**
 * Lógica pura de entregas y envíos en línea (fase 3): zonas configurables
 * por el dueño, validación de dirección según método, desglose
 * subtotal + envío = total y textos de entrega/guía para WhatsApp y admin.
 * Sin React ni red. Los costos los fija César en la app; nacen en $0.
 */

export type DeliveryMethod = 'punto' | 'domicilio' | 'paqueteria'

export const DELIVERY_METHODS: DeliveryMethod[] = ['punto', 'domicilio', 'paqueteria']

export const DELIVERY_METHOD_LABEL: Record<DeliveryMethod, string> = {
  punto: 'Punto acordado',
  domicilio: 'Entrega a domicilio',
  paqueteria: 'Paquetería',
}

export interface DeliveryZone {
  id: string
  name: string
  method: DeliveryMethod
  fee: number
  is_active: boolean
  sort_order: number
}

export interface DeliveryChoice {
  method: DeliveryMethod
  zoneId: string | null
  zoneName: string
  fee: number
  address: string
  reference: string
}

export const emptyDeliveryChoice = (): DeliveryChoice => ({
  method: 'punto', zoneId: null, zoneName: '', fee: 0, address: '', reference: '',
})

const asMethod = (raw: unknown): DeliveryMethod =>
  DELIVERY_METHODS.includes(raw as DeliveryMethod) ? (raw as DeliveryMethod) : 'domicilio'

/** Valida y normaliza zonas (de get_public_catalog o de la tabla admin). */
export function parseDeliveryZones(raw: unknown): DeliveryZone[] {
  if (!Array.isArray(raw)) return []
  const out: DeliveryZone[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const z = item as Record<string, unknown>
    if (typeof z.id !== 'string' || typeof z.name !== 'string' || z.name.trim() === '') continue
    out.push({
      id: z.id,
      name: z.name,
      method: asMethod(z.method),
      fee: Math.max(0, round2(Number(z.fee) || 0)),
      is_active: z.is_active !== false,
      sort_order: Math.floor(Number(z.sort_order) || 0),
    })
  }
  return out.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name, 'es'))
}

/** Domicilio y paquetería necesitan dirección; punto acordado no. */
export const deliveryNeedsAddress = (method: DeliveryMethod) => method !== 'punto'

export const MIN_ADDRESS_LENGTH = 10

/** Error de validación de la entrega elegida, o null si está completa. */
export function deliveryError(choice: DeliveryChoice): string | null {
  if (!choice.zoneId) return 'Elige cómo quieres recibir tu pedido.'
  if (deliveryNeedsAddress(choice.method)
    && choice.address.trim().length < MIN_ADDRESS_LENGTH) {
    return 'Escribe tu dirección completa (calle, número y colonia) para la entrega.'
  }
  return null
}

export interface OrderBreakdown {
  subtotal: number
  /** Descuento de cupón (fase 5); 0 sin cupón. */
  discount: number
  deliveryFee: number
  total: number
}

/** Desglose del pedido: productos - descuento + envío = total. */
export function orderBreakdown(
  subtotal: number, deliveryFee: number, discount = 0,
): OrderBreakdown {
  const sub = round2(Math.max(0, subtotal))
  const disc = Math.min(sub, round2(Math.max(0, discount)))
  const fee = round2(Math.max(0, deliveryFee))
  return { subtotal: sub, discount: disc, deliveryFee: fee, total: round2(sub - disc + fee) }
}

/** Texto del costo de envío: paquetería en $0 es "por confirmar", no gratis. */
export function deliveryFeeLabel(method: DeliveryMethod, fee: number): string {
  if (fee > 0) return money(fee)
  return method === 'paqueteria' ? 'Costo por confirmar' : 'Sin costo'
}

/** Resumen corto de la entrega para tarjeta/mensaje: "Domicilio Tulancingo · $50". */
export function deliverySummary(opts: {
  method: DeliveryMethod
  zoneName?: string
  fee: number
}): string {
  const name = opts.zoneName?.trim() || DELIVERY_METHOD_LABEL[opts.method]
  return `${name} · ${deliveryFeeLabel(opts.method, opts.fee)}`
}

/** Líneas de desglose para WhatsApp/confirmado. */
export function breakdownLines(
  b: OrderBreakdown, method: DeliveryMethod, couponCode = '',
): string[] {
  return [
    `Productos: ${money(b.subtotal)}`,
    ...(b.discount > 0
      ? [`Descuento${couponCode ? ` (cupón ${couponCode})` : ''}: -${money(b.discount)}`]
      : []),
    `Envío: ${deliveryFeeLabel(method, b.deliveryFee)}`,
    `Total: ${money(b.total)}`,
  ]
}

/** "Paquetería: Estafeta · Guía 123456" o vacío si aún no hay datos. */
export function trackingLabel(carrier: string, trackingNumber: string): string {
  const parts: string[] = []
  if (carrier.trim()) parts.push(`Paquetería: ${carrier.trim()}`)
  if (trackingNumber.trim()) parts.push(`Guía: ${trackingNumber.trim()}`)
  return parts.join(' · ')
}

/** Historial del cliente para admin; null si es su primer pedido. */
export function customerHistoryLabel(count: number, totalSpent: number): string | null {
  if (!Number.isFinite(count) || count <= 1) return null
  return `Cliente frecuente · ${Math.floor(count)} pedidos · ${money(Math.max(0, totalSpent))} en compras`
}
