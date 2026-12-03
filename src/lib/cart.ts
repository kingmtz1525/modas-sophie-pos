import type { Cart, CartLine } from '../pos/PayModal'
import { branchKey, readJson, userKey, writeJson } from './storage'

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

/** Agrega una unidad de la variante (o suma 1 si ya está en el carrito) y lo guarda.
 *  Si se pasa `stock` y ya no hay más, no agrega nada y devuelve el carrito sin cambios. */
export function addToCart(userId: string, branchId: string, line: { variantId: string; description: string; unitPrice: number }, stock?: number | null): Cart {
  const key = branchKey(userId, branchId, 'cart')
  const cart: Cart = readJson<Cart>(key) ?? { lines: [], customerId: null, discount: 0, key: crypto.randomUUID() }
  const i = cart.lines.findIndex((l) => l.variantId === line.variantId)
  if (i >= 0) {
    if (stock != null && cart.lines[i].qty + 1 > stock) return cart
    const lines = [...cart.lines]
    lines[i] = { ...lines[i], qty: lines[i].qty + 1 }
    cart.lines = lines
  } else {
    if (stock != null && stock < 1) return cart
    const l: CartLine = { id: crypto.randomUUID(), variantId: line.variantId, description: line.description, unitPrice: line.unitPrice, qty: 1, discount: 0 }
    cart.lines = [...cart.lines, l]
  }
  writeJson(key, cart)
  return cart
}

/**
 * Cobro ambiguo (AUD-07): la clave del carrito cuyo cobro falló por un error de
 * red. La venta pudo haberse registrado en el servidor aunque el teléfono no
 * lo sepa, así que "Vaciar" no debe descartar esa clave sin avisar: reintentar
 * el cobro con la misma clave es seguro (la idempotencia del servidor evita
 * duplicarla), pero reconstruir la venta con una clave nueva no lo es.
 */
export function readAmbiguousKey(userId: string, branchId: string): string | null {
  return readJson<string>(branchKey(userId, branchId, 'ambiguous-checkout'))
}
export function writeAmbiguousKey(userId: string, branchId: string, key: string) {
  writeJson(branchKey(userId, branchId, 'ambiguous-checkout'), key)
}
export function clearAmbiguousKey(userId: string, branchId: string) {
  writeJson(branchKey(userId, branchId, 'ambiguous-checkout'), null)
}

/**
 * Cobro ambiguo a nivel de empleado (AUD-07, resto): la clave por sucursal
 * no protege si el cajero cambia de sucursal tras un cobro sin confirmar y
 * vuelve a cobrar la misma venta ahí. Esta clave vive por empleado, sin
 * sucursal, y se escribe y se consulta junto a la de la sucursal.
 */
export function readAmbiguousKeyAny(userId: string): string | null {
  return readJson<string>(userKey(userId, 'ambiguous-checkout'))
}
export function writeAmbiguousKeyAny(userId: string, key: string) {
  writeJson(userKey(userId, 'ambiguous-checkout'), key)
}
export function clearAmbiguousKeyAny(userId: string) {
  writeJson(userKey(userId, 'ambiguous-checkout'), null)
}
