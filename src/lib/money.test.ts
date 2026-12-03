import { describe, expect, it } from 'vitest'
import { cleanAmountInput, money, parseMoney, round2 } from './money'

describe('parseMoney', () => {
  it('acepta importes normales', () => {
    expect(parseMoney('100')).toBe(100)
    expect(parseMoney('12.34')).toBe(12.34)
    expect(parseMoney('  50.5 ')).toBe(50.5)
  })
  it('acepta miles con coma', () => {
    expect(parseMoney('1,000.50')).toBe(1000.5)
    expect(parseMoney('12,345')).toBe(12345)
  })
  it('acepta coma decimal', () => {
    expect(parseMoney('12,34')).toBe(12.34)
  })
  it('rechaza valores no válidos en vez de convertirlos en 0 (AUD-06)', () => {
    expect(parseMoney('12.34.56')).toBeNaN()
    expect(parseMoney('abc')).toBeNaN()
    expect(parseMoney('12.345')).toBeNaN()
    expect(parseMoney('-5')).toBeNaN()
    expect(parseMoney('')).toBeNaN()
  })
})

describe('cleanAmountInput', () => {
  it('deja un solo punto decimal', () => {
    expect(cleanAmountInput('12.34.56')).toBe('12.3456')
    expect(cleanAmountInput('1,000.50')).toBe('1,000.50')
  })
  it('quita letras y símbolos', () => {
    expect(cleanAmountInput('$12a.5')).toBe('12.5')
  })
})

describe('round2 y money', () => {
  it('redondea a dos decimales', () => {
    expect(round2(10.005)).toBe(10.01)
    expect(round2(0.1 + 0.2)).toBe(0.3)
  })
  it('da formato con pesos', () => {
    expect(money(1234.5)).toBe('$1,234.50')
    expect(money(null)).toBe('$0.00')
  })
})
