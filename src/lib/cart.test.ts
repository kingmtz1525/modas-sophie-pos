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

import { addCart, addToCart, cartItemCount, clearAmbiguousKey, clearAmbiguousKeyAny, clearAmbiguousKeyAnyIf, clearAmbiguousKeyIf, MAX_CARTS, newCartState, readAmbiguousKey, readAmbiguousKeyAny, readCart, readCarts, removeCart, renameCart, setActiveCart, updateActiveCart, writeAmbiguousKey, writeAmbiguousKeyAny, writeCarts } from './cart'
import { branchKey } from './storage'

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

  it('la clave ambigua solo se limpia cuando coincide con el carrito', () => {
    writeAmbiguousKey('u1', 'b1', 'k-otro')
    writeAmbiguousKeyAny('u1', 'k-otro')
    clearAmbiguousKeyIf('u1', 'b1', 'k-mio')
    clearAmbiguousKeyAnyIf('u1', 'k-mio')
    expect(readAmbiguousKey('u1', 'b1')).toBe('k-otro')
    expect(readAmbiguousKeyAny('u1')).toBe('k-otro')
    clearAmbiguousKeyIf('u1', 'b1', 'k-otro')
    clearAmbiguousKeyAnyIf('u1', 'k-otro')
    expect(readAmbiguousKey('u1', 'b1')).toBeNull()
    expect(readAmbiguousKeyAny('u1')).toBeNull()
  })
})

describe('carritos múltiples', () => {
  beforeEach(() => store.clear())

  it('migra el carrito viejo a "Carrito 1" conservando todo', () => {
    const old = {
      lines: [{ id: 'l1', variantId: 'v1', description: 'Blusa · M · Rosa', unitPrice: 199, qty: 2, discount: 0 }],
      customerId: 'c9', discount: 10, key: 'k-vieja',
    }
    store.set(branchKey('u1', 'b1', 'cart'), JSON.stringify(old))
    const state = readCarts('u1', 'b1')
    expect(state.carts).toHaveLength(1)
    expect(state.carts[0].name).toBe('Carrito 1')
    expect(state.carts[0].key).toBe('k-vieja')
    expect(state.carts[0].lines).toHaveLength(1)
    expect(state.carts[0].customerId).toBe('c9')
    expect(state.carts[0].discount).toBe(10)
    expect(state.activeId).toBe('k-vieja')
    expect(store.get(branchKey('u1', 'b1', 'cart'))).toBe('null')
    expect(readCarts('u1', 'b1').carts).toHaveLength(1)
  })

  it('sin carrito viejo empieza con un "Carrito 1" vacío', () => {
    const state = readCarts('u1', 'b1')
    expect(state.carts).toHaveLength(1)
    expect(state.carts[0].name).toBe('Carrito 1')
    expect(state.carts[0].lines).toHaveLength(0)
    expect(state.activeId).toBe(state.carts[0].key)
  })

  it('crear cambia al nuevo y los nombres no se repiten', () => {
    let s = newCartState()
    s = addCart(s)
    expect(s.carts).toHaveLength(2)
    expect(s.carts[1].name).toBe('Carrito 2')
    expect(s.activeId).toBe(s.carts[1].key)
    s = addCart(s)
    expect(s.carts[2].name).toBe('Carrito 3')
  })

  it('no crea más de 6 carritos', () => {
    let s = newCartState()
    for (let i = 0; i < 10; i++) s = addCart(s)
    expect(s.carts).toHaveLength(MAX_CARTS)
    expect(s.carts.map((c) => c.name)).toEqual(['Carrito 1', 'Carrito 2', 'Carrito 3', 'Carrito 4', 'Carrito 5', 'Carrito 6'])
  })

  it('cambiar de carrito activo y renombrar', () => {
    let s = addCart(addCart(newCartState()))
    const second = s.carts[1]
    s = setActiveCart(s, second.key)
    expect(s.activeId).toBe(second.key)
    s = renameCart(s, second.key, 'María')
    expect(s.carts[1].name).toBe('María')
    expect(s.carts[0].name).toBe('Carrito 1')
    expect(s.carts[2].name).toBe('Carrito 3')
  })

  it('eliminar el activo activa el primero que queda; eliminar el último crea uno vacío', () => {
    let s = addCart(addCart(newCartState()))
    s = removeCart(s, s.carts[2].key)
    expect(s.carts).toHaveLength(2)
    expect(s.activeId).toBe(s.carts[0].key)
    s = removeCart(s, s.carts[0].key)
    s = removeCart(s, s.carts[0].key)
    expect(s.carts).toHaveLength(1)
    expect(s.carts[0].name).toBe('Carrito 1')
    expect(s.carts[0].lines).toHaveLength(0)
  })

  it('addToCart agrega al activo y no toca los demás', () => {
    writeCarts('u1', 'b1', newCartState())
    addToCart('u1', 'b1', line, 5)
    let s = addCart(readCarts('u1', 'b1'))
    writeCarts('u1', 'b1', s)
    addToCart('u1', 'b1', { ...line, variantId: 'v2', description: 'Pantalón · G · Azul' }, 5)
    s = readCarts('u1', 'b1')
    expect(s.carts[0].lines).toHaveLength(1)
    expect(s.carts[0].lines[0].variantId).toBe('v1')
    expect(s.carts[1].lines).toHaveLength(1)
    expect(s.carts[1].lines[0].variantId).toBe('v2')
    expect(readCart('u1', 'b1')?.lines[0].variantId).toBe('v2')
    expect(cartItemCount(s.carts[0])).toBe(1)
  })

  it('vaciar solo el activo deja los demás intactos', () => {
    let s = newCartState()
    s = updateActiveCart(s, (c) => ({ ...c, lines: [{ id: 'l1', variantId: 'v1', description: 'Blusa', unitPrice: 100, qty: 1, discount: 0 }] }))
    s = addCart(s)
    s = updateActiveCart(s, (c) => ({ ...c, lines: [{ id: 'l2', variantId: 'v2', description: 'Pantalón', unitPrice: 200, qty: 1, discount: 0 }] }))
    s = updateActiveCart(s, (c) => ({ ...c, lines: [], discount: 0, customerId: null }))
    expect(s.carts[1].lines).toHaveLength(0)
    expect(s.carts[0].lines).toHaveLength(1)
  })
})
