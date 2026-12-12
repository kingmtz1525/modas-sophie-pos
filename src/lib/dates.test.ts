import { describe, expect, it } from 'vitest'
import { exchangeWindowExpired, mexicoCityDate, monthLocal, todayLocal } from './dates'

describe('todayLocal / monthLocal', () => {
  it('devuelve la fecha local de hoy en formato YYYY-MM-DD', () => {
    const d = new Date()
    const pad = (n: number) => String(n).padStart(2, '0')
    expect(todayLocal()).toBe(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })

  it('monthLocal es el mes de hoy en formato YYYY-MM', () => {
    expect(monthLocal()).toBe(todayLocal().slice(0, 7))
    expect(monthLocal()).toMatch(/^\d{4}-\d{2}$/)
  })
})

describe('exchangeWindowExpired (7 días calendario, America/Mexico_City)', () => {
  // Compra: 2026-12-01 10:00 hora de México (UTC-6) = 16:00Z.
  const sale = '2026-12-01T16:00:00Z'
  it('el mismo día y hasta el día 7 después sigue vigente', () => {
    expect(exchangeWindowExpired(sale, new Date('2026-12-01T20:00:00Z'))).toBe(false)
    expect(exchangeWindowExpired(sale, new Date('2026-12-08T23:00:00Z'))).toBe(false) // 8 dic 17:00 MX
    expect(exchangeWindowExpired(sale, new Date('2026-12-09T05:59:00Z'))).toBe(false) // 8 dic 23:59 MX
  })
  it('al día 8 después ya pasaron los 7 días', () => {
    expect(exchangeWindowExpired(sale, new Date('2026-12-09T06:00:00Z'))).toBe(true) // 9 dic 00:00 MX
    expect(exchangeWindowExpired(sale, new Date('2027-01-15T16:00:00Z'))).toBe(true)
  })
  it('mexicoCityDate usa la fecha de México, no UTC', () => {
    expect(mexicoCityDate(new Date('2026-12-09T05:59:00Z'))).toBe('2026-12-08')
    expect(mexicoCityDate(new Date('2026-12-09T06:00:00Z'))).toBe('2026-12-09')
  })
})
