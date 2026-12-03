import { describe, expect, it } from 'vitest'
import { monthLocal, todayLocal } from './dates'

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
