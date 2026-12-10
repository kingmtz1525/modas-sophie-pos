/**
 * Regresar del teléfono (gesto o botón) con modales y cajón abiertos.
 *
 * El botón de regresar del sistema recorre el historial del WebView. Los
 * modales y el cajón no son rutas, así que sin esto el regreso saltaba la
 * ruta (a Inicio) en vez de cerrar lo que estaba abierto. Cada modal/cajón
 * registra aquí su cierre y empuja una entrada de historial con el mismo
 * URL: al pulsar atrás, el `popstate` cierra solo lo de arriba y la pantalla
 * queda donde estaba. Al cerrar con la X o un botón, la entrada empujada se
 * borra de inmediato con un `history.back()` (y el `popstate` que provoca se
 * traga): si la limpieza fuera diferida, un regreso real justo después de
 * cerrar con la X recorrería una entrada ya muerta y no haría nada.
 *
 * Salir solo con dos regresos en Inicio: con la pila vacía y en la ruta `/`,
 * Shell arma una entrada de guardia. El primer regreso la consume y solo
 * muestra el aviso "Pulsa de nuevo para salir" (no se re-empuja nada, así
 * el segundo regreso no tiene nada que recorrer y el WebView/TWA sale de
 * la app). Si no hay segundo regreso, la guardia se vuelve a armar al
 * expirar la ventana, para que un regreso mucho después no saque de la app
 * sin avisar. El regreso normal entre rutas sigue funcionando con una sola
 * pulsación, y con un modal abierto el regreso lo cierra sin mostrar el aviso.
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

export interface ExitGuardConfig {
  /** ¿Estamos en Inicio (ruta `/`)? Se lee en vivo en cada uso. */
  isRoot: () => boolean
  /** Se llama en el primer regreso en Inicio (para mostrar el aviso). */
  onFirstBack: () => void
  /** Ventana en ms para el segundo regreso (defecto 3000). */
  windowMs?: number
}

let hist: BackHistoryLike = defaultHistory()
let listenerOn = false
let suppressNextPop = false
let nextId = 1
const stack: BackEntry[] = []
let exitGuard: ExitGuardConfig | null = null
let guardArmed = false
let guardTimer: ReturnType<typeof setTimeout> | null = null

function readBackId(state: unknown): string | null {
  if (state && typeof state === 'object' && 'backId' in state) {
    const id = (state as { backId?: unknown }).backId
    return typeof id === 'string' ? id : null
  }
  return null
}

function clearGuardTimer() {
  if (guardTimer !== null) { clearTimeout(guardTimer); guardTimer = null }
}

function onPopState() {
  // Este popstate lo provocó nuestro propio `history.back()` de limpieza:
  // se traga y no cierra nada.
  if (suppressNextPop) { suppressNextPop = false; return }
  const top = stack.pop()
  if (top) {
    top.close()
    // Si era el último, la guardia de salida puede volver a armarse en Inicio.
    if (stack.length === 0) tryArmExitGuard()
    return
  }
  // Pila vacía: el regreso consumió la entrada de guardia de Inicio (si la
  // había). No se re-empuja nada: el siguiente regreso no tiene nada que
  // recorrer y el WebView/TWA sale de la app (ese es el segundo toque).
  if (guardArmed && exitGuard?.isRoot()) {
    guardArmed = false
    exitGuard.onFirstBack()
    // Si no hay segundo toque, la guardia se vuelve a armar al expirar la
    // ventana, para que un regreso mucho después no saque de la app sin avisar.
    clearGuardTimer()
    const ms = exitGuard.windowMs ?? 3000
    guardTimer = setTimeout(() => { guardTimer = null; tryArmExitGuard() }, ms)
  }
  // Sin guardia: regreso normal entre rutas; lo maneja el router.
}

function ensureListener() {
  if (listenerOn || typeof window === 'undefined') return
  listenerOn = true
  window.addEventListener('popstate', onPopState)
}

/**
 * Registra la configuración del aviso de salida (la pone Shell). Con `null`
 * se desactiva la guardia.
 */
export function setExitGuard(config: ExitGuardConfig | null) {
  exitGuard = config
  if (!config) { guardArmed = false; clearGuardTimer() }
}

/**
 * Arma la entrada de guardia de salida: solo en Inicio, con la pila de
 * cierres vacía y sin guardia ya armada. La entrada se empuja encima de la
 * entrada base de Inicio, así el primer regreso tiene algo que recorrer.
 */
export function armExitGuard() {
  if (!exitGuard || guardArmed || stack.length > 0) return
  if (!exitGuard.isRoot()) return
  hist.pushState({ exitGuard: true }, '')
  guardArmed = true
}

/**
 * Desarma la guardia (al salir de Inicio). La entrada, si la había, ya la
 * quitó la navegación hacia adelante, así que no se toca el historial.
 */
export function disarmExitGuard() {
  guardArmed = false
  clearGuardTimer()
}

function tryArmExitGuard() {
  armExitGuard()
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
    // Limpieza inmediata: si mi entrada sigue siendo la actual, se borra
    // con history.back() y el popstate que provoca se traga. Al ser
    // inmediata, un regreso real justo después de cerrar con la X ya no se
    // pierde recorriendo una entrada muerta. Si otro modal reemplazó mi
    // entrada en el mismo commit (Cobrar -> Ticket), mi entrada ya no es
    // la actual y no se toca el historial: el modal nuevo empuja la suya.
    if (readBackId(h.state) === id) {
      suppressNextPop = true
      h.back()
    }
    // Con la pila vacía, la guardia de salida puede volver a armarse en Inicio.
    if (stack.length === 0) tryArmExitGuard()
  }
}

/** Solo para tests: inyecta un historial falso y limpia la pila y la guardia. */
export function setBackHistoryForTests(history: BackHistoryLike) {
  stack.length = 0
  suppressNextPop = false
  guardArmed = false
  clearGuardTimer()
  exitGuard = null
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
