import { describe, expect, it } from 'vitest'
import { emptyPaymentInfo } from './paymentInfo'
import {
  adminWhatsappMessage, allowedOrderActions, customerWhatsappUrl,
  holdRemainingLabel, isValidCustomerName, isValidMxPhone, normalizeMxPhone,
  orderBalance, orderProgressIndex, orderTrackingUrl, parseOnlineOrders,
  parseOrderTracking, statusAfterPayment, suggestedDeposit,
  whatsappConfirmedOrderMessage, type OnlineOrder,
} from './onlineOrders'

const order = (patch: Partial<OnlineOrder> = {}): OnlineOrder => ({
  id: 'o1', folio: 'MS-ABC234', customer_name: 'Ana María', customer_phone: '7711234567',
  status: 'nuevo', subtotal: 500, coupon_code: '', discount: 0, delivery_method: 'punto', delivery_zone_id: null,
  delivery_zone_name: 'Punto acordado', delivery_fee: 0, delivery_address: '',
  delivery_reference: '', carrier: '', tracking_number: '',
  customer_orders_count: 1, customer_total_spent: 0, has_preorder: false,
  total: 500, paid: 0, balance: 500, expires_at: null,
  sale_id: null, notes: '', created_at: '2026-12-18T12:00:00Z',
  items: [{ product_name: 'Blusa', variant_label: 'M · ROSA', qty: 1, unit_price: 500, is_preorder: false }],
  payments: [], ...patch,
})

describe('teléfono y nombre del cliente', () => {
  it('normaliza espacios, guiones y lada 52', () => {
    expect(normalizeMxPhone('771 123-4567')).toBe('7711234567')
    expect(normalizeMxPhone('+52 771 123 4567')).toBe('7711234567')
    expect(isValidMxPhone('7711234567')).toBe(true)
    expect(isValidMxPhone('771123456')).toBe(false)
    expect(isValidMxPhone('')).toBe(false)
  })
  it('nombre entre 2 y 80 caracteres', () => {
    expect(isValidCustomerName(' Ana ')).toBe(true)
    expect(isValidCustomerName('A')).toBe(false)
    expect(isValidCustomerName('')).toBe(false)
  })
})

describe('saldo y anticipo sugerido', () => {
  it('saldo = total − pagado', () => {
    expect(orderBalance({ total: 500, paid: 250 })).toBe(250)
    expect(orderBalance({ total: 99.99, paid: 50 })).toBe(49.99)
  })
  it('anticipo 50% redondeado hacia arriba a pesos', () => {
    expect(suggestedDeposit(500)).toBe(250)
    expect(suggestedDeposit(499)).toBe(250)
    expect(suggestedDeposit(0)).toBe(0)
  })
})

describe('estados y transiciones', () => {
  it('pedido abierto acepta abono, envío, entrega y cancelación', () => {
    expect(allowedOrderActions('nuevo')).toEqual({ pay: true, ship: true, deliver: true, cancel: true })
    expect(allowedOrderActions('enviado').ship).toBe(false)
    expect(allowedOrderActions('enviado').deliver).toBe(true)
  })
  it('entregado y cancelado ya no se mueven', () => {
    expect(allowedOrderActions('entregado')).toEqual({ pay: false, ship: false, deliver: false, cancel: false })
    expect(allowedOrderActions('cancelado').pay).toBe(false)
  })
  it('tras abono: apartado, pagado al saldar, enviado se conserva', () => {
    expect(statusAfterPayment('nuevo', 500, 100)).toBe('apartado')
    expect(statusAfterPayment('apartado', 500, 500)).toBe('pagado')
    expect(statusAfterPayment('enviado', 500, 500)).toBe('enviado')
  })
})

describe('tiempo restante del apartado', () => {
  const now = new Date('2026-12-18T12:00:00Z')
  it('horas y minutos sin anticipo', () => {
    expect(holdRemainingLabel('2026-12-19T12:00:00Z', 0, now)).toContain('24 h')
    expect(holdRemainingLabel('2026-12-18T17:30:00Z', 0, now)).toBe('Se guarda 5 h 30 min más sin anticipo')
    expect(holdRemainingLabel('2026-12-18T12:40:00Z', 0, now)).toBe('Se guarda 40 min más sin anticipo')
  })
  it('con anticipo o sin vencimiento no aplica', () => {
    expect(holdRemainingLabel('2026-12-19T12:00:00Z', 100, now)).toBeNull()
    expect(holdRemainingLabel(null, 0, now)).toBeNull()
  })
  it('vencido avisa que se liberará', () => {
    expect(holdRemainingLabel('2026-12-18T11:00:00Z', 0, now)).toContain('vencido')
  })
})

describe('parseo de list_online_orders', () => {
  it('normaliza montos, saldo y estados raros', () => {
    const rows = parseOnlineOrders([{
      id: 'o1', folio: 'MS-ABC234', customer_name: 'Ana', customer_phone: '7711234567',
      status: 'raro', total: '500.00', paid: '250.00', expires_at: null,
      items: [{ product_name: 'Blusa', variant_label: 'M · ROSA', qty: '2', unit_price: '250' }],
      payments: [{ id: 'p1', amount: '250', method: 'transferencia', note: '', created_at: 'x' }],
    }, { sin: 'id' }, null])
    expect(rows).toHaveLength(1)
    expect(rows[0].status).toBe('nuevo')
    expect(rows[0].balance).toBe(250)
    expect(rows[0].items[0].qty).toBe(2)
    expect(rows[0].payments[0].method).toBe('transferencia')
  })
  it('entrada no arreglo devuelve vacío', () => {
    expect(parseOnlineOrders(null)).toEqual([])
    expect(parseOnlineOrders({})).toEqual([])
  })
})

describe('mensajes de WhatsApp', () => {
  it('confirmación del cliente con folio real y anticipo sugerido', () => {
    const msg = whatsappConfirmedOrderMessage({
      businessName: 'MODAS SOPHIE', folio: 'MS-ABC234', total: 500, customerName: 'Ana',
      lines: [{ variantId: 'v1', productId: 'p1', productName: 'Blusa', size: 'M', color: 'ROSA', price: 500, qty: 1, maxQty: 3, imageUrl: '', isPreorder: false }],
    })
    expect(msg).toContain('folio MS-ABC234')
    expect(msg).toContain('Blusa (M · ROSA) x1')
    expect(msg).toContain('Anticipo sugerido (50%): $250')
    expect(msg).toContain('Mi nombre es Ana')
  })
  it('mensajes del negocio según el momento', () => {
    expect(adminWhatsappMessage('confirmar', 'MODAS SOPHIE', order())).toContain('Te lo guardo 24 horas')
    expect(adminWhatsappMessage('anticipo', 'MODAS SOPHIE', order({ paid: 250 }))).toContain('saldo es $250')
    expect(adminWhatsappMessage('envio', 'MODAS SOPHIE', order({ paid: 500 }))).toContain('ya va en camino')
    expect(adminWhatsappMessage('entrega', 'MODAS SOPHIE', order({ paid: 500 }))).toContain('pagado completo')
  })
  it('enlace al cliente con lada 52', () => {
    expect(customerWhatsappUrl(order(), 'Hola Ana')).toBe('https://wa.me/527711234567?text=Hola%20Ana')
  })
})

describe('seguimiento público del pedido (fase 4)', () => {
  it('enlace de seguimiento sin doble diagonal', () => {
    expect(orderTrackingUrl('https://modas-sophie-pos.pages.dev', 'MS-ABC234'))
      .toBe('https://modas-sophie-pos.pages.dev/pedido/MS-ABC234')
    expect(orderTrackingUrl('https://x.com/', 'SP-ABC234'))
      .toBe('https://x.com/pedido/SP-ABC234')
  })
  it('progreso: pasos en orden y cancelado aparte', () => {
    expect(orderProgressIndex('nuevo')).toBe(0)
    expect(orderProgressIndex('apartado')).toBe(1)
    expect(orderProgressIndex('pagado')).toBe(2)
    expect(orderProgressIndex('enviado')).toBe(3)
    expect(orderProgressIndex('entregado')).toBe(4)
    expect(orderProgressIndex('cancelado')).toBe(-1)
  })
  it('parsea la respuesta de get_order_status y rechaza null', () => {
    expect(parseOrderTracking(null)).toBeNull()
    const t = parseOrderTracking({
      business_name: 'MODAS SOPHIE', business_slug: 'modas-sophie',
      folio: 'MS-ABC234', status: 'enviado',
      items: [{ product_name: 'Blusa', variant_label: 'M · ROSA', qty: 1, unit_price: 500 }],
      subtotal: 500, delivery_fee: 30, total: 530, paid: 265, balance: 265,
      delivery_method: 'paqueteria', delivery_zone_name: 'Paquetería',
      carrier: 'Estafeta', tracking_number: 'GUIA123',
      expires_at: null, created_at: '2026-12-18T12:00:00Z',
    })
    expect(t?.status).toBe('enviado')
    expect(t?.balance).toBe(265)
    expect(t?.tracking_number).toBe('GUIA123')
    expect(t?.items[0].product_name).toBe('Blusa')
  })
  it('confirmación pide datos solo si la tienda no los mostró', () => {
    const base = {
      businessName: 'MODAS SOPHIE', folio: 'MS-ABC234', total: 500,
      customerName: 'Ana',
      lines: [{ variantId: 'v1', productId: 'p1', productName: 'Blusa', size: 'M', color: 'ROSA', price: 500, qty: 1, maxQty: 3, imageUrl: '', isPreorder: false }],
      trackingUrl: 'https://x.com/pedido/MS-ABC234',
    }
    expect(whatsappConfirmedOrderMessage(base)).toContain('Quiero los datos para mi anticipo')
    const conDatos = whatsappConfirmedOrderMessage({ ...base, hasPaymentInfo: true })
    expect(conDatos).not.toContain('Quiero los datos')
    expect(conDatos).toContain('Seguimiento de mi pedido: https://x.com/pedido/MS-ABC234')
  })
  it('mensajes del admin incluyen datos de pago y seguimiento', () => {
    const paymentInfo = {
      ...emptyPaymentInfo(), bank_name: 'BBVA', clabe: '012345678901234567',
    }
    const opts = { paymentInfo, trackingUrl: 'https://x.com/pedido/MS-ABC234' }
    const confirmar = adminWhatsappMessage('confirmar', 'MODAS SOPHIE', order(), opts)
    expect(confirmar).toContain('CLABE: 0123 4567 8901 2345 67')
    expect(confirmar).toContain('https://x.com/pedido/MS-ABC234')
    expect(adminWhatsappMessage('anticipo', 'MODAS SOPHIE', order({ paid: 250 }), opts))
      .toContain('Datos para tu anticipo')
    expect(adminWhatsappMessage('envio', 'MODAS SOPHIE', order({ paid: 500 }), opts))
      .toContain('Puedes seguir tu pedido aquí')
    expect(adminWhatsappMessage('entrega', 'MODAS SOPHIE', order({ paid: 500 }), opts))
      .toContain('Puedes seguir tu pedido aquí')
    // Sin datos capturados, confirmar pregunta si manda los datos.
    expect(adminWhatsappMessage('confirmar', 'MODAS SOPHIE', order()))
      .toContain('¿Te mando los datos para la transferencia?')
  })
})
