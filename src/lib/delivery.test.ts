import { describe, expect, it } from 'vitest'
import {
  breakdownLines, customerHistoryLabel, deliveryError, deliveryFeeLabel,
  deliveryNeedsAddress, deliverySummary, emptyDeliveryChoice, orderBreakdown,
  parseDeliveryZones, trackingLabel, type DeliveryChoice,
} from './delivery'

const choice = (patch: Partial<DeliveryChoice>): DeliveryChoice =>
  ({ ...emptyDeliveryChoice(), zoneId: 'z1', zoneName: 'Zona', ...patch })

describe('zonas de entrega', () => {
  it('parsea, ordena por sort_order y descarta basura', () => {
    const zones = parseDeliveryZones([
      { id: 'b', name: 'Paquetería (costo por confirmar)', method: 'paqueteria', fee: 0, sort_order: 4 },
      { id: 'a', name: 'Punto acordado', method: 'punto', fee: '0', sort_order: 1 },
      { id: 'x', name: '', method: 'punto', fee: 10 },
      'nope',
      { id: 'c', name: 'Domicilio Tulancingo', method: 'raro', fee: -5, sort_order: 2 },
    ])
    expect(zones.map((z) => z.id)).toEqual(['a', 'c', 'b'])
    expect(zones[1].method).toBe('domicilio')
    expect(zones[1].fee).toBe(0)
    expect(zones[0].is_active).toBe(true)
  })

  it('sin zonas devuelve lista vacía', () => {
    expect(parseDeliveryZones(null)).toEqual([])
    expect(parseDeliveryZones({})).toEqual([])
  })
})

describe('validación de dirección por método', () => {
  it('punto acordado no pide dirección', () => {
    expect(deliveryNeedsAddress('punto')).toBe(false)
    expect(deliveryError(choice({ method: 'punto' }))).toBeNull()
  })

  it('domicilio y paquetería exigen dirección de al menos 10 caracteres', () => {
    expect(deliveryNeedsAddress('domicilio')).toBe(true)
    expect(deliveryNeedsAddress('paqueteria')).toBe(true)
    expect(deliveryError(choice({ method: 'domicilio', address: 'Centro' })))
      .toMatch(/dirección completa/)
    expect(deliveryError(choice({ method: 'paqueteria', address: '  Calle Juárez 12, Centro  ' })))
      .toBeNull()
  })

  it('sin zona elegida pide elegir entrega', () => {
    expect(deliveryError(emptyDeliveryChoice())).toMatch(/Elige cómo/)
  })
})

describe('desglose subtotal + envío', () => {
  it('suma y redondea a centavos', () => {
    expect(orderBreakdown(199.999, 50)).toEqual({ subtotal: 200, discount: 0, deliveryFee: 50, total: 250 })
    expect(orderBreakdown(100, 0).total).toBe(100)
    expect(orderBreakdown(-5, -1)).toEqual({ subtotal: 0, discount: 0, deliveryFee: 0, total: 0 })
  })

  it('líneas de desglose con envío por confirmar en paquetería', () => {
    const lines = breakdownLines(orderBreakdown(300, 0), 'paqueteria')
    expect(lines[0]).toContain('Productos:')
    expect(lines[1]).toBe('Envío: Costo por confirmar')
    expect(lines[2]).toContain('Total:')
    expect(breakdownLines(orderBreakdown(300, 0), 'punto')[1]).toBe('Envío: Sin costo')
  })

  it('descuento de cupón en el desglose, topado al subtotal', () => {
    expect(orderBreakdown(300, 50, 30)).toEqual({ subtotal: 300, discount: 30, deliveryFee: 50, total: 320 })
    expect(orderBreakdown(100, 0, 500).total).toBe(0)
    const lines = breakdownLines(orderBreakdown(300, 50, 30), 'domicilio', 'BIENVENIDA')
    expect(lines[1]).toContain('cupón BIENVENIDA')
    expect(lines[3]).toContain('Total:')
  })
})

describe('textos de entrega y guía', () => {
  it('costo: monto, sin costo o por confirmar', () => {
    expect(deliveryFeeLabel('domicilio', 50)).toContain('50')
    expect(deliveryFeeLabel('domicilio', 0)).toBe('Sin costo')
    expect(deliveryFeeLabel('paqueteria', 0)).toBe('Costo por confirmar')
    expect(deliveryFeeLabel('paqueteria', 120)).toContain('120')
  })

  it('resumen usa nombre de zona o etiqueta del método', () => {
    expect(deliverySummary({ method: 'domicilio', zoneName: 'Domicilio Tulancingo', fee: 50 }))
      .toContain('Domicilio Tulancingo ·')
    expect(deliverySummary({ method: 'punto', fee: 0 })).toBe('Punto acordado · Sin costo')
  })

  it('guía con paquetería, solo guía o vacío', () => {
    expect(trackingLabel('Estafeta', '123456')).toBe('Paquetería: Estafeta · Guía: 123456')
    expect(trackingLabel('', ' 123 ')).toBe('Guía: 123')
    expect(trackingLabel('', '')).toBe('')
  })

  it('historial solo desde el segundo pedido', () => {
    expect(customerHistoryLabel(1, 500)).toBeNull()
    expect(customerHistoryLabel(3, 1250)).toContain('Cliente frecuente · 3 pedidos ·')
    expect(customerHistoryLabel(3, 1250)).toContain('en compras')
  })
})
