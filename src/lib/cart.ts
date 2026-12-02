import type { Cart, CartLine } from '../pos/PayModal'
import { branchKey, readJson, writeJson } from './storage'

/**
 * El carrito de Venta vive en localStorage por empleado y sucursal; Venta lo lee al entrar.
 * Inventario usa estas funciones para agregar productos al carrito sin pasar por Venta.
 */
export function readCart(userId: string, branchId: string): Cart | null {
  return readJson<Cart>(branchKey(userId, branchId, 'cart'))
}

export function cartItemCount(cart: Cart | null): number {
  return (cart?.lines ?? []).reduce((s, l) => s + l.qty, 0)
}

/** Agrega una unidad de la variante (o suma 1 si ya está en el carrito) y lo guarda. */
export function addToCart(userId: string, branchId: string, line: { variantId: string; description: string; unitPrice: number }): Cart {
  const key = branchKey(userId, branchId, 'cart')
  const cart: Cart = readJson<Cart>(key) ?? { lines: [], customerId: null, note: '', discount: 0, key: crypto.randomUUID() }
  const i = cart.lines.findIndex((l) => l.variantId === line.variantId)
  if (i >= 0) {
    const lines = [...cart.lines]
    lines[i] = { ...lines[i], qty: lines[i].qty + 1 }
    cart.lines = lines
  } else {
    const l: CartLine = { id: crypto.randomUUID(), variantId: line.variantId, description: line.description, unitPrice: line.unitPrice, qty: 1, discount: 0 }
    cart.lines = [...cart.lines, l]
  }
  writeJson(key, cart)
  return cart
}
