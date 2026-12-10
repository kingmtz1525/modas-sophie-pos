/**
 * Regresar del teléfono (gesto o botón) con modales y cajón abiertos.
 *
 * El botón de regresar del sistema recorre el historial del WebView. Los
 * modales y el cajón no son rutas, así que sin esto el regreso saltaba la
 * ruta (a Inicio) en vez de cerrar lo que estaba abierto. Cada modal/cajón
 * registra aquí su cierre y empuja una entrada de historial con el mismo
 * URL: al pulsar atrás, el `popstate` cierra solo lo de arriba y la pantalla
 * queda donde estaba. Al cerrar con la X o un botón, la entrada empujada se
 * borra con un `history.back()` diferido (setTimeout 0 con comprobación de
 * que la entrada siga siendo la actual): si la limpieza fuera inmediata,
 * history.back() solo encolaría la travesía (el popstate es asíncrono)
 * mientras el pushState de una navegación en la misma tarea aterrizaría
 * encima de la entrada aún no eliminada, y la travesía luego se comería la
 * ruta nueva (regresión 4379b8c). Por eso quien cierra para navegar lo hace
 * con replace: la ruta nueva REEMPLAZA la entrada del cajón/modal, así la
 * comprobación de backId de la limpieza ya no coincide y nunca se encola
 * esa travesía. Diferir la navegación un tick NO basta: en un navegador real
 * la travesía es una tarea (macrotask) que se encola cuando corre la
 * limpieza, después de que ya se programó el temporizador de navegación.
 *
 * Salir solo con dos regresos en Inicio: con la pila vacía y en la ruta `/`,
 * Shell arma una entrada de guardia. El primer regreso la consume y solo
 * muestra el aviso "Pulsa de nuevo para salir" (no se re-empuja nada, así
 * el segundo regreso no tiene nada que recorrer y el WebView/TWA sale de
 * la app). Si no hay segundo regreso, la guardia se vuelve a armar al
 * expirar la ventana, para que un regreso mucho después no saque de la app
 * sin avisar. Al volver a Inicio con el regreso se cae sobre la guardia que
 * quedó enterrada bajo la ruta: se reutiliza (no se empuja otra), o salir
 * pediría 3 regresos en vez de 2. El regreso normal entre rutas sigue
 * funcionando con una sola pulsación, y con un modal abierto el regreso lo
 * cierra sin mostrar el aviso.
 *
 * La decisión de avisar NO se toma con la bandera `guardArmed` (puede quedar
 * desincronizada: en la prueba en vivo el primer regreso desde Créditos
 * mostró el aviso aunque la guardia debía estar desarmada). Se toma con la
 * entrada sobre la que cayó el regreso: si cayó SOBRE la guardia, venía de
 * otra pantalla (regreso de ruta a Inicio) y solo se arma en silencio; si
 * la consumió estando en Inicio, ahí sí se avisa.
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
// El aviso de salida está visible y la ventana de 3 s sigue abierta: el
// siguiente regreso en la APK de Capacitor debe salir de la app (con
// `App.exitApp()`), porque ahí el regreso no sale solo. Se pone en true al
// mostrar el aviso y se limpia al armarse una guardia, al desarmarse o al
// expirar la ventana.
let exitPending = false

function readBackId(state: unknown): string | null {
  if (state && typeof state === 'object' && 'backId' in state) {
    const id = (state as { backId?: unknown }).backId
    return typeof id === 'string' ? id : null
  }
  return null
}

function readGuard(state: unknown): boolean {
  return !!state && typeof state === 'object' && 'exitGuard' in state
    && (state as { exitGuard?: unknown }).exitGuard === true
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
  // Pila vacía: el regreso cayó sobre alguna entrada. La decisión de avisar
  // se toma con la entrada sobre la que se cayó, no con la bandera
  // `guardArmed` (que puede quedar desincronizada): si se cayó SOBRE la
  // guardia, el regreso venía de otra pantalla — es un regreso de ruta a
  // Inicio y solo se arma la guardia en silencio para el siguiente regreso.
  // Si se consumió la guardia estando en Inicio, ahí sí se avisa.
  if (exitGuard && readGuard(hist.state)) {
    // Regreso de ruta a Inicio: la guardia quedó enterrada bajo esa ruta y
    // ahora está encima. No se avisa; queda armada en silencio.
    guardArmed = true
    exitPending = false
    clearGuardTimer()
  } else if (guardArmed && exitGuard?.isRoot()) {
    // Consumió la guardia estando en Inicio: primer regreso → aviso.
    guardArmed = false
    exitPending = true
    exitGuard.onFirstBack()
    // Si no hay segundo toque, la guardia se vuelve a armar al expirar la
    // ventana, para que un regreso mucho después no saque de la app sin avisar.
    clearGuardTimer()
    const ms = exitGuard.windowMs ?? 3000
    guardTimer = setTimeout(() => { guardTimer = null; exitPending = false; tryArmExitGuard() }, ms)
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
  if (!config) { guardArmed = false; exitPending = false; clearGuardTimer() }
}

/**
 * Arma la entrada de guardia de salida: solo en Inicio, con la pila de
 * cierres vacía y sin guardia ya armada. La entrada se empuja encima de la
 * entrada base de Inicio, así el primer regreso tiene algo que recorrer.
 */
export function armExitGuard() {
  if (!exitGuard || guardArmed || stack.length > 0) return
  if (!exitGuard.isRoot()) return
  // Al armarse una guardia, el siguiente regreso es un primer regreso, no
  // una salida: se limpia la ventana de salida pendiente.
  exitPending = false
  // Si la entrada actual YA es una guardia (se volvió a Inicio con el
  // regreso y se cayó sobre ella, que quedó enterrada bajo la ruta), no se
  // empuja otra: se reutiliza. Sin esto, cada viaje de ida y vuelta
  // acumulaba una guardia y salir pedía 3 regresos en vez de 2.
  if (readGuard(hist.state)) { guardArmed = true; return }
  hist.pushState({ exitGuard: true }, '')
  guardArmed = true
}

/**
 * Desarma la guardia (al salir de Inicio). La entrada, si la había, ya la
 * quitó la navegación hacia adelante, así que no se toca el historial.
 */
export function disarmExitGuard() {
  guardArmed = false
  exitPending = false
  clearGuardTimer()
}

/**
 * ¿El aviso de salida está visible y la ventana para el segundo regreso
 * sigue abierta? Solo entonces el regreso en la APK debe salir de la app.
 */
export function isExitBackPending(): boolean {
  return exitPending
}

/** ¿Hay un modal, cajón o detalle abierto que el regreso debe cerrar? */
export function hasBackActions(): boolean {
  return stack.length > 0
}

/** Un regreso en el historial (el mismo que hace el botón del sistema). */
export function systemBack(): void {
  hist.back()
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
    // Diferido: si en este mismo commit otro modal reemplazó mi entrada
    // (Cobrar -> Ticket), mi entrada ya no es la actual y no se toca el
    // historial; si sigue siendo la actual, se borra para no dejar una
    // entrada fantasma que el siguiente regreso recorrería en vano. La
    // limpieza es diferida a propósito: history.back() solo ENCOLA la
    // travesía (el popstate es asíncrono) y un pushState en la misma tarea
    // aterrizaría encima de la entrada aún no eliminada, para que la
    // travesía luego se comiera la ruta nueva (regresión 4379b8c). Por eso
    // quien cierra para navegar usa replace: la ruta nueva reemplaza la
    // entrada y esta comprobación ya no coincide, así nunca se encola la
    // travesía.
    setTimeout(() => {
      if (readBackId(h.state) === id) {
        suppressNextPop = true
        h.back()
      }
      // La guardia de salida se re-arman un tick después: la travesía del
      // back() corre antes, así la entrada de guardia se empuja sobre la
      // pila ya limpia; y si hubo una navegación diferida, isRoot() ya es
      // falso y no se arma nada. Sin esto, un modal cerrado con la X
      // después de expirar la ventana de aviso dejaría la guardia
      // desarmada y el siguiente regreso sacaría de la app sin avisar.
      setTimeout(() => { if (stack.length === 0) tryArmExitGuard() }, 0)
    }, 0)
  }
}

/** Solo para tests: inyecta un historial falso y limpia la pila y la guardia. */
export function setBackHistoryForTests(history: BackHistoryLike) {
  stack.length = 0
  suppressNextPop = false
  guardArmed = false
  exitPending = false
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
