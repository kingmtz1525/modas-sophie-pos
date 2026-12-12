import { describe, expect, it } from 'vitest'
import { grossUpSurcharge, methodFee } from './fees'

// Comisiones vigentes 2026-12-05 (verificadas en las páginas oficiales):
// Clip 2.99% + $1 + IVA; Stori 2.8% + IVA.
const clip = { fee_percent: 2.99, fee_fixed: 1, fee_iva: true }
const stori = { fee_percent: 2.8, fee_fixed: 0, fee_iva: true }
const sinComision = { fee_percent: null, fee_fixed: 0, fee_iva: true }

describe('methodFee', () => {
  it('Clip sobre $250 cobra $9.83 (2.99% + $1 + IVA)', () => {
    expect(methodFee(250, clip)).toBe(9.83)
  })
  it('Stori sobre $250 cobra $8.12 (2.8% + IVA)', () => {
    expect(methodFee(250, stori)).toBe(8.12)
  })
  it('sin comisión configurada no cobra nada', () => {
    expect(methodFee(250, sinComision)).toBe(0)
    expect(methodFee(250, {})).toBe(0)
  })
  it('sin IVA no suma el 16%', () => {
    expect(methodFee(250, { fee_percent: 3, fee_fixed: 0, fee_iva: false })).toBe(7.5)
  })
})

describe('grossUpSurcharge', () => {
  it('Clip sobre $250: recargo $10.18 y la comisión sobre lo cobrado es el mismo recargo', () => {
    expect(grossUpSurcharge(250, clip)).toBe(10.18)
    expect(methodFee(260.18, clip)).toBe(10.18)
  })
  it('Stori sobre $250: recargo $8.39 y la comisión sobre lo cobrado es el mismo recargo', () => {
    expect(grossUpSurcharge(250, stori)).toBe(8.39)
    expect(methodFee(258.39, stori)).toBe(8.39)
  })
  it('sin comisión no hay recargo', () => {
    expect(grossUpSurcharge(250, sinComision)).toBe(0)
    expect(grossUpSurcharge(250, {})).toBe(0)
  })
  // Flujos de la migración 0026: abono y diferencia de cambio usan el mismo
  // gross-up; el servidor valida estos mismos números.
  it('abono Clip de $5 (saldo de prueba): recargo $1.38, cobrado $6.38, comisión $1.38', () => {
    expect(grossUpSurcharge(5, clip)).toBe(1.38)
    expect(methodFee(6.38, clip)).toBe(1.38)
  })
  it('abono Stori de $5: recargo $0.17, cobrado $5.17', () => {
    expect(grossUpSurcharge(5, stori)).toBe(0.17)
    expect(methodFee(5.17, stori)).toBe(0.17)
  })
  it('diferencia de cambio Clip de $100: recargo $4.80, cobrado $104.80 (la comisión real redondea a $4.79)', () => {
    expect(grossUpSurcharge(100, clip)).toBe(4.8)
    expect(methodFee(104.8, clip)).toBe(4.79)
  })
  it('diferencia de cambio Stori de $100: recargo $3.36, cobrado $103.36', () => {
    expect(grossUpSurcharge(100, stori)).toBe(3.36)
    expect(methodFee(103.36, stori)).toBe(3.36)
  })
})
