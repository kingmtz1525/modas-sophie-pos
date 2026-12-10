import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armExitGuard, disarmExitGuard, registerBackAction, setBackHistoryForTests, setExitGuard, simulatePopstateForTests, type BackHistoryLike } from './backStack'

/** Historial falso que se comporta como el del navegador: pila de entradas con su state. */
class FakeHistory implements BackHistoryLike {
  entries: Array<{ state: unknown; url: string }> = [{ state: null, url: '/' }]
  index = 0
  backCalls = 0
  get state() { return this.entries[this.index].state }
  pushState(state: unknown, url: string) {
    this.entries = this.entries.slice(0, this.index + 1)
    this.entries.push({ state, url })
    this.index++
  }
  replaceState(state: unknown, url: string) {
    this.entries[this.index] = { state, url }
  }
  back() {
    this.backCalls++
    if (this.index > 0) this.index--
  }
}

let h: FakeHistory

beforeEach(() => {
  vi.useFakeTimers()
  h = new FakeHistory()
  setBackHistoryForTests(h)
})

afterEach(() => {
  vi.useRealTimers()
})

function backId() {
  const s = h.state as { backId?: unknown } | null
  return s && typeof s.backId === 'string' ? s.backId : null
}

/** Regreso real del usuario: el historial retrocede y luego llega el popstate. */
function pressBack() {
  h.back()
  simulatePopstateForTests()
}

describe('registerBackAction / release', () => {
  it('registrar empuja una entrada y liberar la borra con back() de inmediato', () => {
    const close = vi.fn()
    const release = registerBackAction(close)
    expect(h.entries.length).toBe(2)
    expect(backId()).not.toBeNull()
    release()
    // La limpieza ya no es diferida: el back() corre en el mismo momento.
    expect(h.backCalls).toBe(1)
    expect(h.index).toBe(0)
    expect(backId()).toBeNull()
    // El popstate que provoca ese back() se traga: no cierra nada ni falla.
    simulatePopstateForTests()
    expect(close).not.toHaveBeenCalled()
  })

  it('liberar dos veces solo borra una entrada', () => {
    const release = registerBackAction(vi.fn())
    release()
    release()
    expect(h.backCalls).toBe(1)
  })

  it('dos registros apilan dos entradas (pushState, no replaceState)', () => {
    registerBackAction(vi.fn())
    registerBackAction(vi.fn())
    expect(h.entries.length).toBe(3)
    expect(backId()).not.toBeNull()
  })

  it('un regreso real justo después de cerrar con la X ya no se pierde', () => {
    const close = vi.fn()
    const release = registerBackAction(close)
    release() // la entrada muerta ya se borró (back inmediato)
    expect(h.backCalls).toBe(1)
    // El usuario pulsa atrás: no queda entrada muerta que recorrer; el
    // regreso es un pop de ruta (el router lo maneja) y no cierra nada.
    pressBack()
    expect(close).not.toHaveBeenCalled()
    expect(h.index).toBe(0)
  })
})

describe('popstate', () => {
  it('con pila, cierra solo el de arriba en cada regreso', () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    registerBackAction(closeB)
    pressBack()
    expect(closeB).toHaveBeenCalledTimes(1)
    expect(closeA).not.toHaveBeenCalled()
    pressBack()
    expect(closeA).toHaveBeenCalledTimes(1)
  })

  it('sin pila no hace nada (el router maneja la ruta)', () => {
    expect(() => pressBack()).not.toThrow()
  })
})

describe('reemplazo Cobrar -> Ticket', () => {
  it('al liberar, la entrada se borra de inmediato y el modal nuevo empuja la suya', () => {
    const releaseA = registerBackAction(vi.fn())
    expect(h.entries.length).toBe(2)
    releaseA() // PayModal se cierra con su X... en el caso real, onDone
    // La limpieza inmediata ya hizo back(): la entrada de A no existe.
    expect(h.backCalls).toBe(1)
    expect(h.index).toBe(0)
    // ...y en el mismo commit se monta el Ticket: como la entrada actual
    // ya no es de modal, empuja una nueva (no reemplaza).
    const closeB = vi.fn()
    registerBackAction(closeB)
    expect(h.entries.length).toBe(2)
    expect(backId()).not.toBeNull()
    // El popstate del back() de A se traga: no cierra el Ticket recién abierto.
    simulatePopstateForTests()
    expect(closeB).not.toHaveBeenCalled()
    // El siguiente regreso sí cierra el Ticket.
    pressBack()
    expect(closeB).toHaveBeenCalledTimes(1)
  })

  it('la limpieza de un modal apilado no cierra el de abajo', () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    const releaseB = registerBackAction(closeB)
    releaseB() // B se cierra con su X
    expect(h.backCalls).toBe(1)
    // El popstate de ese back() se suprime: A sigue abierto.
    simulatePopstateForTests()
    expect(closeA).not.toHaveBeenCalled()
    // El siguiente regreso sí cierra A: la bandera solo tragó un popstate.
    pressBack()
    expect(closeA).toHaveBeenCalledTimes(1)
  })
})

describe('salir solo con dos regresos en Inicio', () => {
  const onFirstBack = vi.fn()
  beforeEach(() => {
    onFirstBack.mockClear()
    setExitGuard({ isRoot: () => true, onFirstBack, windowMs: 3000 })
  })

  it('la guardia se arma en Inicio y el primer regreso solo avisa', () => {
    armExitGuard()
    expect(h.entries.length).toBe(2)
    pressBack() // consume la guardia
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    // No se re-empuja nada: el historial quedó en la entrada base.
    expect(h.entries.length).toBe(2)
    expect(h.index).toBe(0)
  })

  it('el segundo regreso dentro de la ventana sale (no hay nada que recorrer)', () => {
    armExitGuard()
    pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    // El segundo regreso no tiene entrada que recorrer: en el teléfono el
    // WebView/TWA sale de la app. Aquí el back() es un no-op y no hay aviso.
    pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    expect(h.index).toBe(0)
  })

  it('sin segundo regreso, la guardia se vuelve a armar al expirar la ventana', () => {
    armExitGuard()
    pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3000)
    // Guardia re-armada: un regreso posterior vuelve a avisar, no sale.
    expect(h.entries.length).toBe(2)
    expect(h.index).toBe(1)
    pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(2)
  })

  it('con un modal abierto, el regreso lo cierra sin avisar', () => {
    armExitGuard()
    const close = vi.fn()
    registerBackAction(close)
    pressBack()
    expect(close).toHaveBeenCalledTimes(1)
    expect(onFirstBack).not.toHaveBeenCalled()
    // La guardia sigue armada debajo: el siguiente regreso avisa.
    pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
  })

  it('fuera de Inicio no hay guardia ni aviso', () => {
    setExitGuard({ isRoot: () => false, onFirstBack, windowMs: 3000 })
    armExitGuard()
    expect(h.entries.length).toBe(1)
    pressBack()
    expect(onFirstBack).not.toHaveBeenCalled()
  })

  it('al salir de Inicio la guardia se desarma', () => {
    armExitGuard()
    expect(h.entries.length).toBe(2)
    disarmExitGuard()
    pressBack()
    expect(onFirstBack).not.toHaveBeenCalled()
  })

  it('el regreso normal entre rutas sigue funcionando con una sola pulsación', () => {
    // Sin guardia (fuera de Inicio): el popstate no hace nada aquí; el
    // router es quien cambia de ruta. La pila de cierres no interfiere.
    setExitGuard({ isRoot: () => false, onFirstBack, windowMs: 3000 })
    const close = vi.fn()
    registerBackAction(close)
    pressBack()
    expect(close).toHaveBeenCalledTimes(1)
    expect(onFirstBack).not.toHaveBeenCalled()
  })
})
