/**
 * Regresar del teléfono (gesto o botón) con modales y cajón abiertos.
 *
 * El botón de regresar del sistema recorre el historial del WebView. Los
 * modales y el cajón no son rutas, así que sin esto el regreso saltaba la
 * ruta (a Inicio) en vez de cerrar lo que estaba abierto. Cada modal/cajón
 * registra aquí su cierre y empuja una entrada de historial con el mismo
 * URL: al pulsar atrás, el `popstate` cierra solo lo de arriba y la pantalla
 * queda donde estaba. Al cerrar con la X o un botón, la entrada empujada se
 * borra con un `history.back()` diferido para no dejar toques muertos.
 *
 * El historial es inyectable para poder probar el módulo con uno falso
 * (`setBackHistoryForTests`) y el `popstate` se simula con
 * `simulatePopstateForTests`. En la app real se usa `window.history`.
 */

import { useEffect, useRef } from 'react'

export interface BackHistoryLike {
  readonly state: unknown
  pushState(state: unknown, url: string): void
  replaceState(state: unknown, url: string): void
  back(): void
}

const noopHistory: BackHistoryLike = {
  state: null,
  pushState: () => {},
  replaceState: () => {},
  back: () => {},
}

function defaultHistory(): BackHistoryLike {
  return typeof window !== 'undefined' && window.history ? window.history : noopHistory
}

interface BackEntry { id: string; close: () => void }

let hist: BackHistoryLike = defaultHistory()
let listenerOn = false
let suppressNextPop = false
let nextId = 1
const stack: BackEntry[] = []

function readBackId(state: unknown): string | null {
  if (state && typeof state === 'object' && 'backId' in state) {
    const id = (state as { backId?: unknown }).backId
    return typeof id === 'string' ? id : null
  }
  return null
}

function onPopState() {
  // Este popstate lo provocó nuestro propio `history.back()` de limpieza:
  // se traga y no cierra nada.
  if (suppressNextPop) { suppressNextPop = false; return }
  const top = stack.pop()
  if (top) top.close()
  // Pila vacía: no hay modal ni cajón; el router maneja el cambio de ruta.
}

function ensureListener() {
  if (listenerOn || typeof window === 'undefined') return
  listenerOn = true
  window.addEventListener('popstate', onPopState)
}

/**
 * Registra el cierre de un modal o del cajón. Devuelve `release()`, que debe
 * llamarse al desmontar (o al cerrarse por X/botón). El `close` se llama tal
 * cual se pasó; quien registra debe resolverlo por referencia actualizada
 * (como el `onCloseRef` de Modal) si el cierre puede cambiar.
 */
export function registerBackAction(close: () => void): () => void {
  ensureListener()
  const id = `back-${nextId++}`
  const h = hist
  if (stack.length > 0) {
    // Otro modal/cajón ya abierto: apilar una entrada más.
    h.pushState({ backId: id }, '')
  } else if (readBackId(h.state) !== null) {
    // La entrada actual ya es de un modal: este lo reemplaza en el mismo
    // commit (caso Cobrar -> Ticket). No se empuja otra entrada.
    h.replaceState({ backId: id }, '')
  } else {
    h.pushState({ backId: id }, '')
  }
  const entry: BackEntry = { id, close }
  stack.push(entry)
  let released = false
  return () => {
    if (released) return
    released = true
    const i = stack.indexOf(entry)
    if (i >= 0) stack.splice(i, 1)
    // Diferido: si en este mismo commit otro modal reemplazó mi entrada
    // (Cobrar -> Ticket), mi entrada ya no es la actual y no se toca el
    // historial; si sigue siendo la actual, se borra para no dejar una
    // entrada fantasma que el siguiente regreso recorrería en vano.
    setTimeout(() => {
      if (readBackId(h.state) === id) {
        suppressNextPop = true
        h.back()
      }
    }, 0)
  }
}

/** Solo para tests: inyecta un historial falso y limpia la pila. */
export function setBackHistoryForTests(history: BackHistoryLike) {
  stack.length = 0
  suppressNextPop = false
  hist = history
}

/** Solo para tests: dispara el manejador de `popstate` como si el usuario pulsara atrás. */
export function simulatePopstateForTests() {
  onPopState()
}

/**
 * Regresar del teléfono para una vista interna (no modal): mientras `open`
 * sea true, el regreso cierra la vista con `onClose` en vez de cambiar de
 * ruta. Al cerrarse por su botón o enlace, la entrada se libera igual y no
 * deja entradas fantasma. El `onClose` se resuelve por referencia
 * actualizada (como el `onCloseRef` de Modal), no con el cierre capturado
 * al registrar, para no cerrar con un estado viejo.
 */
export function useBackToClose(open: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })
  useEffect(() => {
    if (!open) return
    return registerBackAction(() => onCloseRef.current())
  }, [open])
}
