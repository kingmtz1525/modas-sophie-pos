import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerBackAction, setBackHistoryForTests, simulatePopstateForTests, type BackHistoryLike } from './backStack'

/** Historial falso que se comporta como el del navegador: pila de entradas con su state. */
class FakeHistory implements BackHistoryLike {
  entries: Array<{ state: unknown; url: string }> = [{ state: null, url: '/ventas' }]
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

describe('registerBackAction / release', () => {
  it('registrar empuja una entrada y liberar la borra con back() diferido', () => {
    const close = vi.fn()
    const release = registerBackAction(close)
    expect(h.entries.length).toBe(2)
    expect(backId()).not.toBeNull()
    release()
    expect(h.backCalls).toBe(0) // todavía no: la limpieza es diferida
    vi.runAllTimers()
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
    vi.runAllTimers()
    expect(h.backCalls).toBe(1)
  })

  it('dos registros apilan dos entradas (pushState, no replaceState)', () => {
    registerBackAction(vi.fn())
    registerBackAction(vi.fn())
    expect(h.entries.length).toBe(3)
    expect(backId()).not.toBeNull()
  })
})

describe('popstate', () => {
  it('con pila, cierra solo el de arriba en cada regreso', () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    registerBackAction(closeB)
    simulatePopstateForTests()
    expect(closeB).toHaveBeenCalledTimes(1)
    expect(closeA).not.toHaveBeenCalled()
    simulatePopstateForTests()
    expect(closeA).toHaveBeenCalledTimes(1)
  })

  it('sin pila no hace nada (el router maneja la ruta)', () => {
    expect(() => simulatePopstateForTests()).not.toThrow()
  })
})

describe('reemplazo Cobrar -> Ticket', () => {
  it('si la entrada actual ya es de modal, el nuevo modal la reemplaza sin empujar otra', () => {
    const releaseA = registerBackAction(vi.fn())
    expect(h.entries.length).toBe(2)
    releaseA() // PayModal se cierra con su X... en el caso real, onDone
    // ...y en el mismo commit se monta el Ticket, antes de que corra el temporizador.
    registerBackAction(vi.fn())
    expect(h.entries.length).toBe(2) // replaceState, no pushState
    expect(backId()).not.toBeNull()
    // La limpieza diferida de A ve que su entrada ya no es la actual y NO hace back():
    // si lo hiciera, cerraría el Ticket recién abierto.
    vi.runAllTimers()
    expect(h.backCalls).toBe(0)
    expect(backId()).not.toBeNull()
  })

  it('la limpieza diferida de un modal apilado no cierra el de abajo', () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    const releaseB = registerBackAction(closeB)
    releaseB() // B se cierra con su X
    vi.runAllTimers()
    expect(h.backCalls).toBe(1)
    // El popstate de ese back() se suprime: A sigue abierto.
    simulatePopstateForTests()
    expect(closeA).not.toHaveBeenCalled()
    // El siguiente regreso sí cierra A: la bandera solo tragó un popstate.
    simulatePopstateForTests()
    expect(closeA).toHaveBeenCalledTimes(1)
  })
})
