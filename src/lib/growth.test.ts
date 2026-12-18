import { describe, expect, it } from 'vitest'
import {
  couponDiscount, couponValueLabel, freeShippingLabel, freeShippingState,
  isValidCouponCode, normalizeCouponCode, parseCouponValidation,
  parseCoupons, parseOnlineCustomers, productShareUrl, reactivationMessage,
  shareProductMessage,
} from './growth'

describe('cupones', () => {
  it('normaliza el código a mayúsculas sin espacios', () => {
    expect(normalizeCouponCode('  bienvenida10 ')).toBe('BIENVENIDA10')
    expect(isValidCouponCode('bienvenida10')).toBe(true)
    expect(isValidCouponCode('AB')).toBe(false)
    expect(isValidCouponCode('con espacios')).toBe(false)
    expect(isValidCouponCode('¡OFERTA!')).toBe(false)
  })

  it('porcentaje redondeado a centavos', () => {
    expect(couponDiscount('percent', 10, 299)).toBe(29.9)
    expect(couponDiscount('percent', 15, 333.33)).toBe(50)
  })

  it('monto fijo topado al subtotal', () => {
    expect(couponDiscount('fixed', 50, 300)).toBe(50)
    expect(couponDiscount('fixed', 500, 300)).toBe(300)
    expect(couponDiscount('percent', 100, 300)).toBe(300)
    expect(couponDiscount('fixed', 50, 0)).toBe(0)
  })

  it('etiqueta del descuento', () => {
    expect(couponValueLabel('percent', 10)).toBe('10% de descuento')
    expect(couponValueLabel('fixed', 50)).toContain('de descuento')
  })

  it('parsea cupones admin y descarta basura', () => {
    const parsed = parseCoupons([
      { id: '1', code: 'b10', kind: 'percent', value: '10', min_subtotal: 200, max_uses: null, used_count: 3, expires_at: null, is_active: true },
      { id: '2', code: 'A50', kind: 'otro', value: 50, max_uses: 5, used_count: 5, is_active: false },
      { code: 'sin id' }, null, 'x',
    ])
    expect(parsed).toHaveLength(2)
    expect(parsed[0].code).toBe('A50')
    expect(parsed[0].kind).toBe('fixed')
    expect(parsed[1]).toMatchObject({ code: 'B10', kind: 'percent', value: 10, used_count: 3 })
    expect(parseCoupons(null)).toEqual([])
  })

  it('parsea la validación pública', () => {
    expect(parseCouponValidation({ valid: true, code: 'b10', kind: 'percent', value: 10, discount: 30, message: 'Cupón B10 aplicado.' }))
      .toEqual({ valid: true, code: 'B10', kind: 'percent', value: 10, discount: 30, message: 'Cupón B10 aplicado.' })
    const bad = parseCouponValidation(null)
    expect(bad.valid).toBe(false)
    expect(bad.discount).toBe(0)
    expect(parseCouponValidation({ valid: false, message: 'Ese cupón ya venció.' }).message)
      .toBe('Ese cupón ya venció.')
  })
})

describe('envío gratis', () => {
  it('sin umbral queda apagado', () => {
    expect(freeShippingState(null, 1000, 'domicilio'))
      .toEqual({ threshold: null, free: false, missing: 0 })
    expect(freeShippingLabel(freeShippingState(null, 1000, 'domicilio'))).toBeNull()
  })

  it('alcanzado solo a domicilio', () => {
    expect(freeShippingState(500, 500, 'domicilio').free).toBe(true)
    expect(freeShippingState(500, 650, 'paqueteria').free).toBe(false)
    expect(freeShippingState(500, 650, 'punto').free).toBe(false)
  })

  it('cuánto falta sobre productos con descuento', () => {
    const state = freeShippingState(500, 430, 'domicilio')
    expect(state.free).toBe(false)
    expect(state.missing).toBe(70)
    expect(freeShippingLabel(state)).toContain('Te faltan')
    expect(freeShippingLabel(freeShippingState(500, 520, 'domicilio')))
      .toContain('gratis')
  })
})

describe('clientes en línea y compartir', () => {
  it('parsea clientes agrupados', () => {
    const parsed = parseOnlineCustomers([
      { customer_name: 'Ana', customer_phone: '7711234567', orders_count: 3, delivered_count: 2, total_spent: 850, pending_balance: 100, last_order_at: '2026-12-18T00:00:00Z', last_folio: 'MS-ABC123' },
      { customer_name: 'Sin teléfono' }, null,
    ])
    expect(parsed).toHaveLength(1)
    expect(parsed[0]).toMatchObject({ customer_name: 'Ana', orders_count: 3, total_spent: 850 })
    expect(parseOnlineCustomers(undefined)).toEqual([])
  })

  it('mensaje de reactivación con nombre y link', () => {
    const msg = reactivationMessage('Modas Sophie', 'Ana María', 'https://x/tienda/modas-sophie')
    expect(msg).toContain('Hola, Ana.')
    expect(msg).toContain('https://x/tienda/modas-sophie')
  })

  it('link directo al producto y texto para compartir', () => {
    expect(productShareUrl('https://x/', 'modas-sophie', 'abc 123'))
      .toBe('https://x/tienda/modas-sophie?p=abc%20123')
    const msg = shareProductMessage('Modas Sophie', 'Blusa rosa', 299, 'https://x/tienda/modas-sophie?p=1')
    expect(msg).toContain('Blusa rosa')
    expect(msg).toContain('https://x/tienda/modas-sophie?p=1')
  })
})
