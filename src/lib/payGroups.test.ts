import { describe, expect, it } from 'vitest'
import { cardMethods, cardProviders, methodSelection, payGroups, primarySelection } from './payGroups'
import type { PayMethod } from '../types'

const efectivo: PayMethod = { id: 'ef', name: 'Efectivo', kind: 'cash' }
const clip: PayMethod = { id: 'cl', name: 'Clip', kind: 'card', fee_percent: 2.99, fee_fixed: 1, fee_iva: true }
const stori: PayMethod = { id: 'st', name: 'Stori', kind: 'card', fee_percent: 2.8, fee_fixed: 0, fee_iva: true }
const tarjeta: PayMethod = { id: 'tj', name: 'Tarjeta', kind: 'card', fee_percent: null }
const transferencia: PayMethod = { id: 'tr', name: 'Transferencia', kind: 'transfer' }
const otro: PayMethod = { id: 'ot', name: 'Otro', kind: 'other' }
const all = [clip, efectivo, stori, tarjeta, transferencia]

describe('payGroups', () => {
  it('agrupa en orden Efectivo, Tarjeta, Transferencia', () => {
    expect(payGroups(all).map((g) => g.kind)).toEqual(['cash', 'card', 'transfer'])
    expect(payGroups(all).find((g) => g.kind === 'card')?.methods.map((m) => m.name))
      .toEqual(['Clip', 'Stori', 'Tarjeta'])
  })
  it('omite los grupos sin métodos', () => {
    expect(payGroups([clip, efectivo]).map((g) => g.kind)).toEqual(['cash', 'card'])
    expect(payGroups([])).toEqual([])
  })
})

describe('cardProviders', () => {
  it('solo Clip y Stori (con comisión); la Tarjeta genérica no va', () => {
    expect(cardProviders(all).map((m) => m.name)).toEqual(['Clip', 'Stori'])
    expect(cardProviders([tarjeta, efectivo])).toEqual([])
  })
})

describe('cardMethods', () => {
  it('todos los métodos de tarjeta, incluida la genérica', () => {
    expect(cardMethods(all).map((m) => m.name)).toEqual(['Clip', 'Stori', 'Tarjeta'])
    expect(cardMethods([tarjeta, efectivo])).toEqual([tarjeta])
    expect(cardMethods([efectivo, transferencia])).toEqual([])
  })
})

describe('methodSelection', () => {
  it('sin método no marca nada', () => {
    expect(methodSelection('', all)).toEqual({ group: null, providerId: null })
  })
  it('Efectivo y Transferencia marcan su grupo', () => {
    expect(methodSelection('ef', all)).toEqual({ group: 'cash', providerId: null })
    expect(methodSelection('tr', all)).toEqual({ group: 'transfer', providerId: null })
  })
  it('Clip y Stori marcan Tarjeta y al proveedor', () => {
    expect(methodSelection('cl', all)).toEqual({ group: 'card', providerId: 'cl' })
    expect(methodSelection('st', all)).toEqual({ group: 'card', providerId: 'st' })
  })
  it('Tarjeta genérica marca Tarjeta sin proveedor', () => {
    expect(methodSelection('tj', all)).toEqual({ group: 'card', providerId: null })
  })
  it('método desconocido o sin grupo no marca nada', () => {
    expect(methodSelection('xx', all)).toEqual({ group: null, providerId: null })
    expect(methodSelection('ot', [...all, otro])).toEqual({ group: null, providerId: null })
  })
})

describe('primarySelection', () => {
  it('sin filas es Crédito', () => {
    expect(primarySelection([], all)).toEqual({ group: 'credit', providerId: null })
  })
  it('Efectivo marca el grupo de efectivo', () => {
    expect(primarySelection([{ methodId: 'ef' }], all)).toEqual({ group: 'cash', providerId: null })
  })
  it('Clip marca Tarjeta y al proveedor Clip', () => {
    expect(primarySelection([{ methodId: 'cl' }], all)).toEqual({ group: 'card', providerId: 'cl' })
  })
  it('Stori marca Tarjeta y al proveedor Stori', () => {
    expect(primarySelection([{ methodId: 'st' }], all)).toEqual({ group: 'card', providerId: 'st' })
  })
  it('Tarjeta genérica marca Tarjeta sin proveedor', () => {
    expect(primarySelection([{ methodId: 'tj' }], all)).toEqual({ group: 'card', providerId: null })
  })
  it('Transferencia marca su grupo', () => {
    expect(primarySelection([{ methodId: 'tr' }], all)).toEqual({ group: 'transfer', providerId: null })
  })
  it('método desconocido o sin grupo no marca nada', () => {
    expect(primarySelection([{ methodId: 'xx' }], all)).toEqual({ group: null, providerId: null })
    expect(primarySelection([{ methodId: 'ot' }], [...all, otro])).toEqual({ group: null, providerId: null })
  })
})
