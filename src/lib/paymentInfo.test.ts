import { describe, expect, it } from 'vitest'
import {
  emptyPaymentInfo, groupDigits, hasPublicPaymentInfo, isValidCardNumber,
  isValidClabe, isValidPaymentLink, parsePaymentInfo, paymentInfoError,
  paymentInfoLines, type PaymentInfo,
} from './paymentInfo'

const info = (patch: Partial<PaymentInfo> = {}): PaymentInfo => ({
  ...emptyPaymentInfo(), ...patch,
})

describe('validación de datos de pago', () => {
  it('CLABE vacía o de 18 dígitos, con espacios', () => {
    expect(isValidClabe('')).toBe(true)
    expect(isValidClabe('012345678901234567')).toBe(true)
    expect(isValidClabe('0123 4567 8901 2345 67')).toBe(true)
    expect(isValidClabe('01234567890123456')).toBe(false)
    expect(isValidClabe('0123456789012345678')).toBe(false)
  })
  it('tarjeta vacía o de 16 dígitos', () => {
    expect(isValidCardNumber('')).toBe(true)
    expect(isValidCardNumber('4152 3132 1234 5678')).toBe(true)
    expect(isValidCardNumber('415231321234567')).toBe(false)
  })
  it('link vacío o https sin espacios', () => {
    expect(isValidPaymentLink('')).toBe(true)
    expect(isValidPaymentLink('https://link.mercadopago.com.mx/modassophie')).toBe(true)
    expect(isValidPaymentLink('http://ejemplo.com')).toBe(false)
    expect(isValidPaymentLink('https://ejemplo.com/con espacio')).toBe(false)
    expect(isValidPaymentLink('mercadopago.com')).toBe(false)
  })
  it('paymentInfoError reporta el primer problema', () => {
    expect(paymentInfoError(info())).toBeNull()
    expect(paymentInfoError(info({ clabe: '123' }))).toContain('CLABE')
    expect(paymentInfoError(info({ card_number: '123' }))).toContain('tarjeta')
    expect(paymentInfoError(info({ payment_link: 'http://x.com' }))).toContain('https')
  })
})

describe('parseo y presencia de datos públicos', () => {
  it('normaliza dígitos y recorta textos', () => {
    const parsed = parsePaymentInfo({
      bank_name: ' BBVA ', clabe: '0123 4567 8901 2345 67', card_number: null,
    })
    expect(parsed.bank_name).toBe('BBVA')
    expect(parsed.clabe).toBe('012345678901234567')
    expect(parsed.card_number).toBe('')
  })
  it('sin datos útiles no hay info pública (solo banco no basta)', () => {
    expect(hasPublicPaymentInfo(null)).toBe(false)
    expect(hasPublicPaymentInfo(info())).toBe(false)
    expect(hasPublicPaymentInfo(info({ bank_name: 'BBVA' }))).toBe(false)
    expect(hasPublicPaymentInfo(info({ clabe: '012345678901234567' }))).toBe(true)
    expect(hasPublicPaymentInfo(info({ payment_link: 'https://x.com' }))).toBe(true)
  })
})

describe('renglones para WhatsApp', () => {
  it('agrupa dígitos de 4 en 4', () => {
    expect(groupDigits('012345678901234567')).toBe('0123 4567 8901 2345 67')
    expect(groupDigits('4152313212345678')).toBe('4152 3132 1234 5678')
  })
  it('solo campos capturados, en orden', () => {
    const lines = paymentInfoLines(info({
      bank_name: 'BBVA', account_holder: 'César Martínez',
      clabe: '012345678901234567', instructions: 'Concepto: tu folio',
    }))
    expect(lines).toEqual([
      'Banco: BBVA',
      'Titular: César Martínez',
      'CLABE: 0123 4567 8901 2345 67',
      'Concepto: tu folio',
    ])
    expect(paymentInfoLines(info())).toEqual([])
    expect(paymentInfoLines(null)).toEqual([])
  })
})
