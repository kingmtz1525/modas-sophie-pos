import { money, round2 } from './money'
import { publicVariantLabel, type ShopCartLine } from './publicCatalog'
import {
  breakdownLines, deliverySummary, orderBreakdown, trackingLabel,
  type DeliveryChoice, type DeliveryMethod,
} from './delivery'
import { hasPublicPaymentInfo, paymentInfoLines, type PaymentInfo } from './paymentInfo'

/**
 * Lógica pura de pedidos y apartados en línea (fase 2): estados, saldo,
 * anticipo sugerido, validación de teléfono, mensajes de WhatsApp y
 * tiempo restante del apartado. Sin React ni red, para probarla sola.
 * Las constantes espejan las de la migración 0030.
 */

/** Horas que se guarda un pedido sin anticipo antes de liberarse solo. */
export const ONLINE_HOLD_HOURS = 24
/** Anticipo sugerido (solo sugerencia; se puede registrar cualquier monto). */
export const ONLINE_DEPOSIT_RATE = 0.5

export type OnlineOrderStatus =
  | 'nuevo' | 'apartado' | 'pagado' | 'enviado' | 'entregado' | 'cancelado'

export const ONLINE_ORDER_STATUSES: OnlineOrderStatus[] = [
  'nuevo', 'apartado', 'pagado', 'enviado', 'entregado', 'cancelado',
]

export const ONLINE_STATUS_LABEL: Record<OnlineOrderStatus, string> = {
  nuevo: 'Nuevo',
  apartado: 'Apartado',
  pagado: 'Pagado',
  enviado: 'Enviado',
  entregado: 'Entregado',
  cancelado: 'Cancelado',
}

export type OnlinePaymentMethod = 'transferencia' | 'efectivo' | 'tarjeta'

export const ONLINE_METHOD_LABEL: Record<OnlinePaymentMethod, string> = {
  transferencia: 'Transferencia',
  efectivo: 'Efectivo',
  tarjeta: 'Tarjeta',
}

export interface OnlineOrderItem {
  product_name: string
  variant_label: string
  qty: number
  unit_price: number
  /** true si el renglón es de preventa (se entrega al llegar el pedido). */
  is_preorder: boolean
}

export interface OnlineOrderPayment {
  id: string
  amount: number
  method: OnlinePaymentMethod
  note: string
  created_at: string
}

export interface OnlineOrder {
  id: string
  folio: string
  customer_name: string
  customer_phone: string
  status: OnlineOrderStatus
  subtotal: number
  coupon_code: string
  discount: number
  delivery_method: DeliveryMethod
  delivery_zone_id: string | null
  delivery_zone_name: string
  delivery_fee: number
  delivery_address: string
  delivery_reference: string
  carrier: string
  tracking_number: string
  customer_orders_count: number
  customer_total_spent: number
  /** true si el pedido trae al menos un producto de preventa. */
  has_preorder: boolean
  total: number
  paid: number
  balance: number
  expires_at: string | null
  sale_id: string | null
  notes: string
  created_at: string
  items: OnlineOrderItem[]
  payments: OnlineOrderPayment[]
}

/** Valida y normaliza lo que devuelve list_online_orders. */
export function parseOnlineOrders(raw: unknown): OnlineOrder[] {
  if (!Array.isArray(raw)) return []
  const out: OnlineOrder[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const o = item as Record<string, unknown>
    if (typeof o.id !== 'string' || typeof o.folio !== 'string') continue
    const status = ONLINE_ORDER_STATUSES.includes(o.status as OnlineOrderStatus)
      ? (o.status as OnlineOrderStatus) : 'nuevo'
    const total = round2(Number(o.total) || 0)
    const paid = round2(Number(o.paid) || 0)
    const items: OnlineOrderItem[] = []
    for (const iItem of Array.isArray(o.items) ? o.items : []) {
      if (!iItem || typeof iItem !== 'object') continue
      const i = iItem as Record<string, unknown>
      if (typeof i.product_name !== 'string') continue
      items.push({
        product_name: i.product_name,
        variant_label: typeof i.variant_label === 'string' ? i.variant_label : '',
        qty: Math.max(1, Math.floor(Number(i.qty) || 1)),
        unit_price: round2(Number(i.unit_price) || 0),
        is_preorder: i.is_preorder === true,
      })
    }
    const payments: OnlineOrderPayment[] = []
    for (const pItem of Array.isArray(o.payments) ? o.payments : []) {
      if (!pItem || typeof pItem !== 'object') continue
      const p = pItem as Record<string, unknown>
      if (typeof p.id !== 'string') continue
      payments.push({
        id: p.id,
        amount: round2(Number(p.amount) || 0),
        method: (['transferencia', 'efectivo', 'tarjeta'].includes(p.method as string)
          ? p.method : 'transferencia') as OnlinePaymentMethod,
        note: typeof p.note === 'string' ? p.note : '',
        created_at: typeof p.created_at === 'string' ? p.created_at : '',
      })
    }
    const deliveryFee = Math.max(0, round2(Number(o.delivery_fee) || 0))
    out.push({
      id: o.id,
      folio: o.folio,
      customer_name: typeof o.customer_name === 'string' ? o.customer_name : '',
      customer_phone: typeof o.customer_phone === 'string' ? o.customer_phone : '',
      status,
      subtotal: round2(Number(o.subtotal) || total - deliveryFee),
      coupon_code: typeof o.coupon_code === 'string' ? o.coupon_code : '',
      discount: Math.max(0, round2(Number(o.discount) || 0)),
      delivery_method: (['punto', 'domicilio', 'paqueteria'].includes(o.delivery_method as string)
        ? o.delivery_method : 'punto') as DeliveryMethod,
      delivery_zone_id: typeof o.delivery_zone_id === 'string' ? o.delivery_zone_id : null,
      delivery_zone_name: typeof o.delivery_zone_name === 'string' ? o.delivery_zone_name : '',
      delivery_fee: deliveryFee,
      delivery_address: typeof o.delivery_address === 'string' ? o.delivery_address : '',
      delivery_reference: typeof o.delivery_reference === 'string' ? o.delivery_reference : '',
      carrier: typeof o.carrier === 'string' ? o.carrier : '',
      tracking_number: typeof o.tracking_number === 'string' ? o.tracking_number : '',
      customer_orders_count: Math.max(0, Math.floor(Number(o.customer_orders_count) || 0)),
      customer_total_spent: Math.max(0, round2(Number(o.customer_total_spent) || 0)),
      has_preorder: o.has_preorder === true || items.some((i) => i.is_preorder),
      total,
      paid,
      balance: round2(total - paid),
      expires_at: typeof o.expires_at === 'string' ? o.expires_at : null,
      sale_id: typeof o.sale_id === 'string' ? o.sale_id : null,
      notes: typeof o.notes === 'string' ? o.notes : '',
      created_at: typeof o.created_at === 'string' ? o.created_at : '',
      items,
      payments,
    })
  }
  return out
}

export const orderBalance = (o: Pick<OnlineOrder, 'total' | 'paid'>) =>
  round2(o.total - o.paid)

/** Anticipo sugerido del total, redondeado a pesos completos hacia arriba. */
export const suggestedDeposit = (total: number) =>
  Math.ceil(round2(total * ONLINE_DEPOSIT_RATE))

/** Teléfono MX a 10 dígitos: quita espacios/guiones y la lada 52 si viene. */
export function normalizeMxPhone(raw: string): string {
  const digits = (raw ?? '').replace(/[^0-9]/g, '')
  return digits.length === 12 && digits.startsWith('52') ? digits.slice(2) : digits
}

export const isValidMxPhone = (raw: string) => /^[0-9]{10}$/.test(normalizeMxPhone(raw))

export const isValidCustomerName = (raw: string) => {
  const name = (raw ?? '').trim()
  return name.length >= 2 && name.length <= 80
}

/** Transiciones que el dueño puede pedir desde la app. */
export function allowedOrderActions(status: OnlineOrderStatus): {
  pay: boolean; ship: boolean; deliver: boolean; cancel: boolean
} {
  const open = status !== 'entregado' && status !== 'cancelado'
  return {
    pay: open,
    ship: open && status !== 'enviado',
    deliver: open,
    cancel: open,
  }
}

/** Estado que sigue tras registrar un abono (espeja register_online_payment). */
export function statusAfterPayment(
  status: OnlineOrderStatus, total: number, paid: number,
): OnlineOrderStatus {
  if (status === 'enviado') return 'enviado'
  if (paid >= total) return 'pagado'
  return 'apartado'
}

/** "Vence en 5 h" / "Vence en 40 min" / null si ya no aplica. */
export function holdRemainingLabel(
  expiresAt: string | null, paid: number, now: Date = new Date(),
): string | null {
  if (!expiresAt || paid > 0) return null
  const ms = new Date(expiresAt).getTime() - now.getTime()
  if (!Number.isFinite(ms)) return null
  if (ms <= 0) return 'Apartado vencido, se liberará al actualizar'
  const minutes = Math.ceil(ms / 60000)
  if (minutes < 60) return `Se guarda ${minutes} min más sin anticipo`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest > 0
    ? `Se guarda ${hours} h ${rest} min más sin anticipo`
    : `Se guarda ${hours} h más sin anticipo`
}

// --- Mensajes de WhatsApp ---------------------------------------------------

/** Enlace público de seguimiento del pedido (/pedido/:folio). */
export const orderTrackingUrl = (origin: string, folio: string) =>
  `${origin.replace(/\/$/, '')}/pedido/${encodeURIComponent(folio)}`

// --- Seguimiento público del pedido (fase 4) --------------------------------

/** Lo que devuelve get_order_status(folio, teléfono); sin dirección. */
export interface OrderTracking {
  business_name: string
  business_slug: string
  folio: string
  status: OnlineOrderStatus
  items: OnlineOrderItem[]
  has_preorder: boolean
  subtotal: number
  coupon_code: string
  discount: number
  delivery_fee: number
  total: number
  paid: number
  balance: number
  delivery_method: DeliveryMethod
  delivery_zone_name: string
  carrier: string
  tracking_number: string
  expires_at: string | null
  created_at: string
}

/** Valida lo que devuelve get_order_status; null si no hubo coincidencia. */
export function parseOrderTracking(raw: unknown): OrderTracking | null {
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  if (typeof o.folio !== 'string' || typeof o.business_name !== 'string') return null
  const items: OnlineOrderItem[] = []
  for (const iItem of Array.isArray(o.items) ? o.items : []) {
    if (!iItem || typeof iItem !== 'object') continue
    const i = iItem as Record<string, unknown>
    if (typeof i.product_name !== 'string') continue
    items.push({
      product_name: i.product_name,
      variant_label: typeof i.variant_label === 'string' ? i.variant_label : '',
      qty: Math.max(1, Math.floor(Number(i.qty) || 1)),
      unit_price: round2(Number(i.unit_price) || 0),
      is_preorder: i.is_preorder === true,
    })
  }
  const total = round2(Number(o.total) || 0)
  const paid = round2(Number(o.paid) || 0)
  return {
    business_name: o.business_name,
    business_slug: typeof o.business_slug === 'string' ? o.business_slug : '',
    folio: o.folio,
    status: ONLINE_ORDER_STATUSES.includes(o.status as OnlineOrderStatus)
      ? (o.status as OnlineOrderStatus) : 'nuevo',
    items,
    has_preorder: o.has_preorder === true || items.some((i) => i.is_preorder),
    subtotal: round2(Number(o.subtotal) || 0),
    coupon_code: typeof o.coupon_code === 'string' ? o.coupon_code : '',
    discount: Math.max(0, round2(Number(o.discount) || 0)),
    delivery_fee: Math.max(0, round2(Number(o.delivery_fee) || 0)),
    total,
    paid,
    balance: round2(Number(o.balance ?? total - paid) || 0),
    delivery_method: (['punto', 'domicilio', 'paqueteria'].includes(o.delivery_method as string)
      ? o.delivery_method : 'punto') as DeliveryMethod,
    delivery_zone_name: typeof o.delivery_zone_name === 'string' ? o.delivery_zone_name : '',
    carrier: typeof o.carrier === 'string' ? o.carrier : '',
    tracking_number: typeof o.tracking_number === 'string' ? o.tracking_number : '',
    expires_at: typeof o.expires_at === 'string' ? o.expires_at : null,
    created_at: typeof o.created_at === 'string' ? o.created_at : '',
  }
}

/** Pasos de la línea de progreso del seguimiento, en orden. */
export const ORDER_PROGRESS_STEPS: { status: OnlineOrderStatus; label: string }[] = [
  { status: 'nuevo', label: 'Recibido' },
  { status: 'apartado', label: 'Apartado' },
  { status: 'pagado', label: 'Pagado' },
  { status: 'enviado', label: 'Enviado' },
  { status: 'entregado', label: 'Entregado' },
]

/**
 * Índice del paso alcanzado (0-4) para pintar la línea de progreso.
 * Cancelado devuelve -1: se muestra aparte, sin progreso.
 */
export function orderProgressIndex(status: OnlineOrderStatus): number {
  if (status === 'cancelado') return -1
  return ORDER_PROGRESS_STEPS.findIndex((s) => s.status === status)
}

/** Mensaje del cliente tras confirmar el pedido en la tienda (folio real). */
export function whatsappConfirmedOrderMessage(opts: {
  businessName: string
  folio: string
  lines: ShopCartLine[]
  total: number
  customerName: string
  delivery?: DeliveryChoice
  subtotal?: number
  couponCode?: string
  discount?: number
  /** true si la tienda ya mostró los datos de pago: no se piden otra vez. */
  hasPaymentInfo?: boolean
  /** Enlace de seguimiento para incluir en el mensaje. */
  trackingUrl?: string
}): string {
  const rows = opts.lines.map((l) => {
    const label = publicVariantLabel(l.size, l.color)
    return `• ${l.productName}${label ? ` (${label})` : ''}${l.isPreorder ? ' (preventa)' : ''} x${l.qty} — ${money(l.price * l.qty)}`
  })
  const preorderNote = opts.lines.some((l) => l.isPreorder)
    ? 'Sé que es preventa y se entrega al llegar el pedido.'
    : ''
  const deliveryRows = opts.delivery ? [
    '',
    `Entrega: ${deliverySummary({ method: opts.delivery.method, zoneName: opts.delivery.zoneName, fee: opts.delivery.fee })}`,
    ...(opts.delivery.address.trim()
      ? [`Dirección: ${opts.delivery.address.trim()}${opts.delivery.reference.trim() ? ` (${opts.delivery.reference.trim()})` : ''}`]
      : []),
    ...breakdownLines(
      orderBreakdown(
        opts.subtotal ?? opts.total - opts.delivery.fee + (opts.discount ?? 0),
        opts.delivery.fee, opts.discount ?? 0),
      opts.delivery.method, opts.couponCode ?? ''),
  ] : [`Total: ${money(opts.total)}`]
  return [
    `Hola, ${opts.businessName}. Acabo de hacer este pedido en línea (folio ${opts.folio}):`,
    '',
    ...rows,
    '',
    ...deliveryRows,
    `Anticipo sugerido (50%): ${money(suggestedDeposit(opts.total))}`,
    '',
    `Mi nombre es ${opts.customerName.trim()}. ¿Me confirmas el pedido?` +
      (opts.hasPaymentInfo ? ' Ya vi los datos para el anticipo.' : ' Quiero los datos para mi anticipo.') +
      ' Gracias.',
    ...(preorderNote ? ['', preorderNote] : []),
    ...(opts.trackingUrl ? ['', `Seguimiento de mi pedido: ${opts.trackingUrl}`] : []),
  ].join('\n')
}

export type AdminWhatsAppKind = 'confirmar' | 'anticipo' | 'envio' | 'entrega'

/**
 * Mensajes prearmados del negocio al cliente, según el momento del pedido.
 * Si César ya capturó datos de pago, los de anticipo los incluyen; el
 * enlace de seguimiento va en confirmación, envío y entrega.
 */
export function adminWhatsappMessage(
  kind: AdminWhatsAppKind, businessName: string, order: OnlineOrder,
  opts?: { paymentInfo?: PaymentInfo | null; trackingUrl?: string },
): string {
  const first = order.customer_name.trim().split(/\s+/)[0] || ''
  const hi = `Hola${first ? `, ${first}` : ''}. Soy de ${businessName}.`
  const saldo = money(orderBalance(order))
  const payLines = paymentInfoLines(opts?.paymentInfo)
  const payBlock = payLines.length > 0
    ? `\n\nDatos para tu anticipo:\n${payLines.join('\n')}\nMándame el comprobante por aquí, por favor.`
    : ''
  const trackBlock = opts?.trackingUrl
    ? `\n\nPuedes seguir tu pedido aquí: ${opts.trackingUrl}`
    : ''
  const preorderBlock = order.has_preorder
    ? ' Es preventa: se entrega al llegar el pedido, te aviso en cuanto llegue.'
    : ''
  switch (kind) {
    case 'confirmar':
      return `${hi} Recibí tu pedido en línea ${order.folio} por ${money(order.total)}. ` +
        `Te lo guardo ${ONLINE_HOLD_HOURS} horas; con el anticipo sugerido de ` +
        `${money(suggestedDeposit(order.total))} (50%) queda apartado.` +
        (hasPublicPaymentInfo(opts?.paymentInfo)
          ? payBlock
          : ' ¿Te mando los datos para la transferencia?') +
        preorderBlock +
        trackBlock
    case 'anticipo':
      return `${hi} De tu pedido ${order.folio} llevas abonado ${money(order.paid)} ` +
        `y el saldo es ${saldo}. ¿Me mandas el comprobante cuando hagas el siguiente abono? Gracias.` +
        payBlock
    case 'envio': {
      const tracking = trackingLabel(order.carrier, order.tracking_number)
      return `${hi} Tu pedido ${order.folio} ya va en camino. ` +
        (tracking ? `${tracking}. ` : '') +
        (orderBalance(order) > 0
          ? `Al recibirlo quedaría un saldo de ${saldo}.`
          : 'Ya está pagado completo.') +
        ' Cualquier duda me escribes por aquí.' +
        trackBlock
    }
    case 'entrega':
      return `${hi} Tu pedido ${order.folio} ya está listo para entrega. ` +
        (orderBalance(order) > 0
          ? `El saldo a pagar es ${saldo}.`
          : 'Ya está pagado completo.') +
        ' ¿A qué hora te queda bien?' +
        trackBlock
  }
}

/** Enlace de WhatsApp al cliente del pedido (10 dígitos + lada 52). */
export const customerWhatsappUrl = (order: Pick<OnlineOrder, 'customer_phone'>, message: string) =>
  `https://wa.me/52${normalizeMxPhone(order.customer_phone)}?text=${encodeURIComponent(message)}`
