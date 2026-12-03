import { beforeEach, describe, expect, it } from 'vitest'

// localStorage no existe en Node: se simula con un mapa en memoria.
const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size },
} as Storage

import { addToCart, clearAmbiguousKey, clearAmbiguousKeyAny, readAmbiguousKey, readAmbiguousKeyAny, readCart, writeAmbiguousKey, writeAmbiguousKeyAny } from './cart'

const line = { variantId: 'v1', description: 'Blusa · M · Rosa', unitPrice: 199 }

describe('addToCart con tope de existencias (AUD-05)', () => {
  beforeEach(() => store.clear())

  it('agrega hasta el stock y no pasa de ahí', () => {
    addToCart('u1', 'b1', line, 2)
    addToCart('u1', 'b1', line, 2)
    const cart = addToCart('u1', 'b1', line, 2)
    expect(cart.lines[0].qty).toBe(2)
  })

  it('no agrega una variante agotada', () => {
    const cart = addToCart('u1', 'b1', line, 0)
    expect(cart.lines).toHaveLength(0)
  })

  it('sin stock informado agrega sin tope (el servidor valida al cobrar)', () => {
    const cart = addToCart('u1', 'b1', line)
    expect(cart.lines[0].qty).toBe(1)
  })
})

describe('cobro ambiguo (AUD-07)', () => {
  beforeEach(() => store.clear())

  it('guarda, lee y limpia la clave del cobro sin confirmar', () => {
    expect(readAmbiguousKey('u1', 'b1')).toBeNull()
    const cart = readCart('u1', 'b1') ?? addToCart('u1', 'b1', line)
    writeAmbiguousKey('u1', 'b1', cart.key)
    expect(readAmbiguousKey('u1', 'b1')).toBe(cart.key)
    clearAmbiguousKey('u1', 'b1')
    expect(readAmbiguousKey('u1', 'b1')).toBeNull()
  })

  it('la clave a nivel de empleado sobrevive al cambio de sucursal', () => {
    expect(readAmbiguousKeyAny('u1')).toBeNull()
    writeAmbiguousKeyAny('u1', 'k-123')
    expect(readAmbiguousKeyAny('u1')).toBe('k-123')
    expect(readAmbiguousKey('u1', 'b2')).toBeNull()
    clearAmbiguousKeyAny('u1')
    expect(readAmbiguousKeyAny('u1')).toBeNull()
  })
})
