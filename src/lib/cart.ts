import type { Cart, CartLine } from '../pos/PayModal'
import { branchKey, readJson, userKey, writeJson } from './storage'

/**
 * Carritos múltiples: Venta puede tener hasta 6 carritos a la vez (un cliente
 * por carrito) y cambiar entre ellos sin perder la venta de nadie. El estado
 * vive en localStorage por empleado y sucursal, y se borra al cambiar de
 * sucursal o cerrar sesión, igual que el carrito único de antes.
 */
export const MAX_CARTS = 6

export interface CartState { version: 1; activeId: string; carts: Cart[] }

export function newNamedCart(name: string): Cart {
  return { lines: [], customerId: null, discount: 0, key: crypto.randomUUID(), name }
}

export function newCartState(): CartState {
  const cart = newNamedCart('Carrito 1')
  return { version: 1, activeId: cart.key, carts: [cart] }
}

/** Siguiente nombre libre ("Carrito 1", "Carrito 2"...): no se reutilizan
 *  los números de carritos con nombre automático que ya se eliminaron. */
export function nextCartName(state: CartState): string {
  let max = 0
  for (const c of state.carts) {
    const m = /^Carrito (\d+)$/.exec(c.name)
    if (m) max = Math.max(max, Number(m[1]))
  }
  return `Carrito ${max + 1}`
}

function isCartState(v: unknown): v is CartState {
  if (!v || typeof v !== 'object') return false
  const s = v as CartState
  return s.version === 1 && typeof s.activeId === 'string' && Array.isArray(s.carts)
    && s.carts.length > 0 && s.carts.every((c) => c && typeof c.key === 'string' && Array.isArray(c.lines))
}

/**
 * Lee el estado multi-carrito. Si todavía existe el carrito único anterior
 * (clave 'cart'), se migra: pasa a ser el primer carrito ("Carrito 1",
 * conservando sus líneas, descuento, cliente y su clave de cobro) y la
 * clave vieja se borra.
 */
export function readCarts(userId: string, branchId: string): CartState {
  const key = branchKey(userId, branchId, 'carts')
  const stored = readJson<CartState>(key)
  if (isCartState(stored)) {
    // Normaliza carritos guardados sin nombre (de un estado anterior).
    if (stored.carts.some((c) => !c.name)) {
      const fixed: CartState = { ...stored, carts: stored.carts.map((c, i) => ({ ...c, name: c.name || `Carrito ${i + 1}` })) }
      writeJson(key, fixed)
      return fixed
    }
    return stored
  }
  const oldKey = branchKey(userId, branchId, 'cart')
  const old = readJson<Cart>(oldKey)
  let state: CartState
  if (old && (old.lines.length > 0 || old.customerId || (old.discount ?? 0) > 0)) {
    const cart: Cart = { lines: old.lines, customerId: old.customerId ?? null, discount: old.discount ?? 0, key: old.key || crypto.randomUUID(), name: 'Carrito 1' }
    state = { version: 1, activeId: cart.key, carts: [cart] }
  } else {
    state = newCartState()
  }
  writeJson(key, state)
  writeJson(oldKey, null)
  return state
}

export function writeCarts(userId: string, branchId: string, state: CartState): boolean {
  return writeJson(branchKey(userId, branchId, 'carts'), state)
}

/** El carrito activo; si el estado no lo trae (nunca debería pasar), el primero. */
export function activeCart(state: CartState): Cart {
  return state.carts.find((c) => c.key === state.activeId) ?? state.carts[0]
}

/** Compatibilidad: el carrito activo (lo que Inventario muestra y a lo que agrega). */
export function readCart(userId: string, branchId: string): Cart | null {
  return activeCart(readCarts(userId, branchId))
}

export function cartItemCount(cart: Cart | null): number {
  return (cart?.lines ?? []).reduce((s, l) => s + l.qty, 0)
}

/** Aplica un cambio solo al carrito activo, sin tocar los demás. */
export function updateActiveCart(state: CartState, updater: Cart | ((c: Cart) => Cart)): CartState {
  const active = activeCart(state)
  const next = typeof updater === 'function' ? updater(active) : updater
  if (next === active) return state
  return { ...state, carts: state.carts.map((c) => (c.key === active.key ? next : c)) }
}

/** Crea un carrito nuevo y lo activa. Si ya hay 6, no hace nada. */
export function addCart(state: CartState): CartState {
  if (state.carts.length >= MAX_CARTS) return state
  const cart = newNamedCart(nextCartName(state))
  return { ...state, activeId: cart.key, carts: [...state.carts, cart] }
}

/** Elimina un carrito; si era el activo, se activa el primero que queda.
 *  Si no queda ninguno, se crea un "Carrito 1" vacío. */
export function removeCart(state: CartState, key: string): CartState {
  const remaining = state.carts.filter((c) => c.key !== key)
  if (remaining.length === 0) return newCartState()
  return { ...state, activeId: state.activeId === key ? remaining[0].key : state.activeId, carts: remaining }
}

export function renameCart(state: CartState, key: string, name: string): CartState {
  const clean = name.trim().slice(0, 40)
  if (!clean) return state
  return { ...state, carts: state.carts.map((c) => (c.key === key ? { ...c, name: clean } : c)) }
}

export function setActiveCart(state: CartState, key: string): CartState {
  if (state.activeId === key || !state.carts.some((c) => c.key === key)) return state
  return { ...state, activeId: key }
}

/** Agrega una unidad de la variante (o suma 1 si ya está) al carrito ACTIVO y lo guarda.
 *  Si se pasa `stock` y ya no hay más, no agrega nada y devuelve el carrito sin cambios. */
export function addToCart(userId: string, branchId: string, line: { variantId: string; description: string; unitPrice: number }, stock?: number | null): Cart {
  const state = readCarts(userId, branchId)
  const cart = activeCart(state)
  const i = cart.lines.findIndex((l) => l.variantId === line.variantId)
  if (i >= 0) {
    if (stock != null && cart.lines[i].qty + 1 > stock) return cart
    const lines = [...cart.lines]
    lines[i] = { ...lines[i], qty: lines[i].qty + 1 }
    const next = { ...cart, lines }
    writeCarts(userId, branchId, updateActiveCart(state, next))
    return next
  }
  if (stock != null && stock < 1) return cart
  const l: CartLine = { id: crypto.randomUUID(), variantId: line.variantId, description: line.description, unitPrice: line.unitPrice, qty: 1, discount: 0 }
  const next = { ...cart, lines: [...cart.lines, l] }
  writeCarts(userId, branchId, updateActiveCart(state, next))
  return next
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
/** Con varios carritos, la clave ambigua solo se limpia si es la del carrito
 *  que se está vaciando o cobrando: borrarla sin comprobar quitaría el aviso
 *  de otro carrito. */
export function clearAmbiguousKeyIf(userId: string, branchId: string, key: string) {
  if (readAmbiguousKey(userId, branchId) === key) clearAmbiguousKey(userId, branchId)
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
export function clearAmbiguousKeyAnyIf(userId: string, key: string) {
  if (readAmbiguousKeyAny(userId) === key) clearAmbiguousKeyAny(userId)
}
