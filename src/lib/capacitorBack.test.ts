import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import {
  armExitGuard,
  registerBackAction,
  setBackHistoryForTests,
  setExitGuard,
  simulatePopstateForTests,
  type BackHistoryLike,
} from './backStack'
import { resetCapacitorBackButtonForTests, setupCapacitorBackButton } from './capacitorBack'

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn().mockResolvedValue({ remove: vi.fn() }),
    exitApp: vi.fn().mockResolvedValue(undefined),
  },
}))
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: vi.fn() },
}))

const addListener = App.addListener as unknown as Mock
const exitApp = App.exitApp as unknown as Mock
const isNativePlatform = Capacitor.isNativePlatform as unknown as Mock

/** Historial falso síncrono: back() mueve el índice de inmediato. */
class FakeHistory implements BackHistoryLike {
  entries: Array<{ state: unknown; url: string }> = [{ state: null, url: '/' }]
  index = 0
  backCalls = 0
  get state() {
    return this.entries[this.index].state
  }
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
let path = '/'
let onFirstBack: Mock
/** El callback registrado en App.addListener('backButton', ...). */
function backButtonListener(): () => void {
  const call = addListener.mock.calls.find((c) => c[0] === 'backButton')
  if (!call) throw new Error('backButton listener no registrado')
  return call[1] as () => void
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  resetCapacitorBackButtonForTests()
  h = new FakeHistory()
  setBackHistoryForTests(h)
  path = '/'
  onFirstBack = vi.fn()
  setExitGuard({ isRoot: () => path === '/', onFirstBack, windowMs: 3000 })
})

describe('setupCapacitorBackButton', () => {
  it('en el navegador no registra el listener', () => {
    isNativePlatform.mockReturnValue(false)
    setupCapacitorBackButton()
    expect(addListener).not.toHaveBeenCalled()
  })

  it('solo se registra una vez', () => {
    isNativePlatform.mockReturnValue(true)
    setupCapacitorBackButton()
    setupCapacitorBackButton()
    expect(addListener).toHaveBeenCalledTimes(1)
  })

  it('en la APK, con un modal abierto el regreso lo cierra sin salir', () => {
    isNativePlatform.mockReturnValue(true)
    setupCapacitorBackButton()
    armExitGuard()
    const close = vi.fn()
    registerBackAction(close)
    backButtonListener()()
    expect(h.backCalls).toBe(1)
    simulatePopstateForTests()
    expect(close).toHaveBeenCalledTimes(1)
    expect(exitApp).not.toHaveBeenCalled()
  })

  it('en la APK, el regreso de ruta vuelve a Inicio sin avisar ni salir', () => {
    isNativePlatform.mockReturnValue(true)
    setupCapacitorBackButton()
    armExitGuard()
    h.pushState(null, '/creditos')
    path = '/creditos'
    backButtonListener()()
    expect(h.backCalls).toBe(1)
    simulatePopstateForTests()
    path = '/'
    expect(onFirstBack).not.toHaveBeenCalled()
    expect(exitApp).not.toHaveBeenCalled()
    expect(h.index).toBe(1)
  })

  it('en la APK, el segundo regreso en Inicio sale de la app', () => {
    isNativePlatform.mockReturnValue(true)
    setupCapacitorBackButton()
    armExitGuard()
    backButtonListener()()
    expect(h.backCalls).toBe(1)
    simulatePopstateForTests() // primer regreso: avisa
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    backButtonListener()() // segundo regreso: sale
    expect(exitApp).toHaveBeenCalledTimes(1)
    expect(h.backCalls).toBe(1) // no se recorrió el historial
  })

  it('en la APK, con el aviso visible y un modal abierto el regreso cierra el modal, no sale', () => {
    isNativePlatform.mockReturnValue(true)
    setupCapacitorBackButton()
    armExitGuard()
    backButtonListener()()
    simulatePopstateForTests() // primer regreso: avisa
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    const close = vi.fn()
    registerBackAction(close) // se abre un modal con el aviso visible
    backButtonListener()()
    expect(exitApp).not.toHaveBeenCalled()
    simulatePopstateForTests()
    expect(close).toHaveBeenCalledTimes(1)
  })
})
