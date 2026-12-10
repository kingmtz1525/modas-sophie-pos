import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { armExitGuard, disarmExitGuard, hasBackActions, isExitBackPending, registerBackAction, setBackHistoryForTests, setExitGuard, simulatePopstateForTests, systemBack, type BackHistoryLike } from './backStack'

/**
 * Historial falso que se comporta como el del navegador: pila de entradas
 * con su state, y back() ASÍNCRONO: history.back() solo ENCOLA la travesía;
 * el índice cambia y el popstate llega después, no en el mismo momento.
 * (Con el falso anterior, back() era síncrono y la carrera que rompió el
 * menú en 4379b8c no se podía reproducir.)
 * OJO: aquí la travesía se modela con microtarea, pero en un navegador real
 * es una tarea (macrotask): un temporizador programado antes que ella corre
 * primero. Por eso cerrar-para-navegar NO debe depender del orden entre la
 * limpieza y la navegación (eso ya falló dos veces) y usa replace: la ruta
 * nueva reemplaza la entrada del cajón/modal y la limpieza nunca encola
 * la travesía. Este falso no debe usarse para "probar" un orden entre
 * temporizadores y travesías.
 */
class FakeHistory implements BackHistoryLike {
  entries: Array<{ state: unknown; url: string }> = [{ state: null, url: '/' }]
  index = 0
  backCalls = 0
  /** Se dispara cuando la travesía encolada se aplica (el popstate). */
  onTraverse: () => void = () => {}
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
    queueMicrotask(() => {
      if (this.index > 0) this.index--
      this.onTraverse()
    })
  }
}

let h: FakeHistory

beforeEach(() => {
  vi.useFakeTimers()
  h = new FakeHistory()
  h.onTraverse = () => simulatePopstateForTests()
  setBackHistoryForTests(h)
})

afterEach(() => {
  vi.useRealTimers()
})

function backId() {
  const s = h.state as { backId?: unknown } | null
  return s && typeof s.backId === 'string' ? s.backId : null
}

/** Drena las travesías encoladas por back() (microtareas). */
async function flushTraversals() {
  await Promise.resolve()
  await Promise.resolve()
}

/** Regreso real del usuario: la travesía se encola y el popstate llega después. */
async function pressBack() {
  h.back()
  await flushTraversals()
}

describe('registerBackAction / release', () => {
  it('registrar empuja una entrada y liberar la borra con back() diferido', async () => {
    const close = vi.fn()
    const release = registerBackAction(close)
    expect(h.entries.length).toBe(2)
    expect(backId()).not.toBeNull()
    release()
    // La limpieza es diferida: aún no se llamó a back().
    expect(h.backCalls).toBe(0)
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(1)
    await flushTraversals()
    expect(h.index).toBe(0)
    expect(backId()).toBeNull()
    // El popstate que provoca ese back() se traga: no cierra nada.
    expect(close).not.toHaveBeenCalled()
  })

  it('liberar dos veces solo borra una entrada', async () => {
    const release = registerBackAction(vi.fn())
    release()
    release()
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(1)
    await flushTraversals()
    expect(h.index).toBe(0)
  })

  it('dos registros apilan dos entradas (pushState, no replaceState)', () => {
    registerBackAction(vi.fn())
    registerBackAction(vi.fn())
    expect(h.entries.length).toBe(3)
    expect(backId()).not.toBeNull()
  })

  it('un regreso justo después de cerrar con la X recorre la entrada muerta (limitación del diferido)', async () => {
    const close = vi.fn()
    const release = registerBackAction(close)
    release()
    // Antes de que corra el temporizador, la entrada sigue ahí: un regreso
    // la recorre y no hace nada visible (luego la limpieza ya no toca nada).
    await pressBack()
    expect(close).not.toHaveBeenCalled()
    expect(h.backCalls).toBe(1) // solo el regreso del usuario, no la limpieza
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(1)
    expect(h.index).toBe(0)
  })

  it('la carrera original: back() y pushState en la misma tarea se comen la ruta', async () => {
    // Secuencia que hacía el código anterior (release inmediato + navegación
    // inmediata en el mismo onClick): el pushState aterriza sobre la entrada
    // aún no eliminada y la travesía encolada luego se come la ruta nueva.
    registerBackAction(vi.fn()) // cajón abierto
    h.back() // back() inmediato del release anterior: solo encola la travesía
    h.pushState(null, '/creditos') // navegación inmediata en la misma tarea
    await flushTraversals()
    expect(h.index).toBe(1) // se comió /creditos: volvimos a la entrada del cajón
    expect(backId()).not.toBeNull() // estamos sobre la entrada del cajón, no sobre la ruta
    expect(h.entries[2].url).toBe('/creditos') // la ruta quedó enterrada arriba
  })
})

describe('popstate', () => {
  it('con pila, cierra solo el de arriba en cada regreso', async () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    registerBackAction(closeB)
    await pressBack()
    expect(closeB).toHaveBeenCalledTimes(1)
    expect(closeA).not.toHaveBeenCalled()
    await pressBack()
    expect(closeA).toHaveBeenCalledTimes(1)
  })

  it('sin pila no hace nada (el router maneja la ruta)', async () => {
    await expect(pressBack()).resolves.not.toThrow()
  })
})

describe('reemplazo Cobrar -> Ticket', () => {
  it('al liberar, la entrada se borra en el tick y el modal nuevo reemplaza su estado', async () => {
    const releaseA = registerBackAction(vi.fn())
    expect(h.entries.length).toBe(2)
    releaseA() // PayModal se cierra y en el mismo commit se monta el Ticket
    // En el mismo commit, el Ticket registra: la entrada actual sigue siendo
    // la de A (la limpieza aún no corrió) y la reemplaza con su propio id.
    const closeB = vi.fn()
    registerBackAction(closeB)
    expect(h.entries.length).toBe(2) // no se empujó otra entrada
    expect(backId()).not.toBeNull()
    // Al correr el temporizador, la entrada ya no es la de A y no se toca nada.
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(0)
    await flushTraversals()
    expect(h.index).toBe(1)
    // El siguiente regreso sí cierra el Ticket.
    await pressBack()
    expect(closeB).toHaveBeenCalledTimes(1)
  })

  it('la limpieza de un modal apilado no cierra el de abajo', async () => {
    const closeA = vi.fn()
    const closeB = vi.fn()
    registerBackAction(closeA)
    const releaseB = registerBackAction(closeB)
    releaseB() // B se cierra con su X
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(1)
    await flushTraversals()
    // El popstate de ese back() se suprime: A sigue abierto.
    expect(closeA).not.toHaveBeenCalled()
    // El siguiente regreso sí cierra A: la bandera solo tragó un popstate.
    await pressBack()
    expect(closeA).toHaveBeenCalledTimes(1)
  })
})

describe('salir solo con dos regresos en Inicio', () => {
  const onFirstBack = vi.fn()
  beforeEach(() => {
    onFirstBack.mockClear()
    setExitGuard({ isRoot: () => true, onFirstBack, windowMs: 3000 })
  })

  it('la guardia se arma en Inicio y el primer regreso solo avisa', async () => {
    armExitGuard()
    expect(h.entries.length).toBe(2)
    await pressBack() // consume la guardia
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    // No se re-empuja nada: el historial quedó en la entrada base.
    expect(h.entries.length).toBe(2)
    expect(h.index).toBe(0)
  })

  it('el segundo regreso dentro de la ventana sale (no hay nada que recorrer)', async () => {
    armExitGuard()
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    // El segundo regreso no tiene entrada que recorrer: en el teléfono el
    // WebView/TWA sale de la app. Aquí el back() es un no-op y no hay aviso.
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    expect(h.index).toBe(0)
  })

  it('sin segundo regreso, la guardia se vuelve a armar al expirar la ventana', async () => {
    armExitGuard()
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(3000)
    // Guardia re-armada: un regreso posterior vuelve a avisar, no sale.
    expect(h.entries.length).toBe(2)
    expect(h.index).toBe(1)
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(2)
  })

  it('con un modal abierto, el regreso lo cierra sin avisar', async () => {
    armExitGuard()
    const close = vi.fn()
    registerBackAction(close)
    await pressBack()
    expect(close).toHaveBeenCalledTimes(1)
    expect(onFirstBack).not.toHaveBeenCalled()
    // La guardia sigue armada debajo: el siguiente regreso avisa.
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
  })

  it('fuera de Inicio no hay guardia ni aviso', async () => {
    setExitGuard({ isRoot: () => false, onFirstBack, windowMs: 3000 })
    armExitGuard()
    expect(h.entries.length).toBe(1)
    await pressBack()
    expect(onFirstBack).not.toHaveBeenCalled()
  })

  it('al salir de Inicio la guardia se desarma', async () => {
    armExitGuard()
    expect(h.entries.length).toBe(2)
    disarmExitGuard()
    await pressBack()
    expect(onFirstBack).not.toHaveBeenCalled()
  })

  it('el regreso normal entre rutas sigue funcionando con una sola pulsación', async () => {
    // Sin guardia (fuera de Inicio): el popstate no hace nada aquí; el
    // router es quien cambia de ruta. La pila de cierres no interfiere.
    setExitGuard({ isRoot: () => false, onFirstBack, windowMs: 3000 })
    const close = vi.fn()
    registerBackAction(close)
    await pressBack()
    expect(close).toHaveBeenCalledTimes(1)
    expect(onFirstBack).not.toHaveBeenCalled()
  })

  it('al volver a Inicio con el regreso, se reutiliza la guardia enterrada (no se duplica)', async () => {
    armExitGuard() // [base, G1]
    h.pushState(null, '/creditos') // navegación: [base, G1, /creditos]
    disarmExitGuard() // efecto de Shell al salir de Inicio
    await pressBack() // vuelve a Inicio: cae sobre G1, sin aviso
    expect(onFirstBack).not.toHaveBeenCalled()
    expect(h.index).toBe(1)
    armExitGuard() // efecto de Shell al llegar a Inicio: reutiliza G1
    expect(h.entries.length).toBe(3) // no se empujó otra guardia
    expect(h.index).toBe(1)
    await pressBack() // primer regreso en Inicio: avisa
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    await pressBack() // segundo regreso: sale (en el falso, no-op sin aviso)
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    expect(h.index).toBe(0)
  })

  it('regresión en vivo: regreso desde otra pantalla con la guardia armada no avisa (cae sobre la guardia)', async () => {
    // Caso visto en la prueba en vivo: al volver desde Créditos el primer
    // regreso mostró el aviso aunque solo volvía a Inicio. La guardia estaba
    // armada y enterrada bajo la ruta; la decisión ya no se toma con la
    // bandera sino con la entrada sobre la que cayó el regreso.
    let path = '/'
    const warn = vi.fn()
    setExitGuard({ isRoot: () => path === '/', onFirstBack: warn, windowMs: 3000 })
    armExitGuard() // [base, G]
    h.pushState(null, '/creditos') // navegación: [base, G, /creditos]
    path = '/creditos'
    // NO se desarma (condición observada en vivo): la guardia sigue armada.
    await pressBack() // vuelve a Inicio: cae SOBRE la guardia, sin aviso
    path = '/'
    expect(warn).not.toHaveBeenCalled()
    expect(h.index).toBe(1)
    await pressBack() // primer regreso en Inicio: consume la guardia y avisa
    expect(warn).toHaveBeenCalledTimes(1)
    await pressBack() // segundo regreso: sale (en el falso, no-op sin aviso)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(h.index).toBe(0)
  })

  it('la salida queda pendiente al avisar y se limpia al expirar la ventana o al desarmar', async () => {
    armExitGuard()
    await pressBack() // primer regreso en Inicio: avisa
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    expect(isExitBackPending()).toBe(true)
    vi.advanceTimersByTime(3000) // expira la ventana: se re-arma la guardia
    expect(isExitBackPending()).toBe(false)
    await pressBack() // primer regreso en Inicio: avisa otra vez
    expect(onFirstBack).toHaveBeenCalledTimes(2)
    expect(isExitBackPending()).toBe(true)
    disarmExitGuard() // salir de Inicio limpia la salida pendiente
    expect(isExitBackPending()).toBe(false)
  })

  it('hasBackActions refleja si hay un modal o cajón abierto', () => {
    expect(hasBackActions()).toBe(false)
    const release = registerBackAction(vi.fn())
    expect(hasBackActions()).toBe(true)
    release()
    expect(hasBackActions()).toBe(false)
  })

  it('systemBack recorre el historial inyectado', async () => {
    armExitGuard()
    h.pushState(null, '/creditos')
    systemBack()
    await flushTraversals()
    expect(h.index).toBe(1)
  })
})

describe('regresión: cerrar para navegar no se come la ruta nueva', () => {
  it('cajón -> opción del menú: navegar con replace reemplaza la entrada del cajón y la limpieza no encola nada', async () => {
    // Modela Shell: la ruta actual decide isRoot (la guardia solo vive en Inicio).
    let path = '/'
    const onFirstBack = vi.fn()
    setExitGuard({ isRoot: () => path === '/', onFirstBack, windowMs: 3000 })
    armExitGuard()
    expect(h.entries.length).toBe(2)
    // Se abre el cajón (entrada encima de la guardia).
    const releaseDrawer = registerBackAction(vi.fn())
    expect(h.entries.length).toBe(3)
    // Tocar una opción: flushSync cierra el cajón (release programa la
    // limpieza T1) y la navegación usa replace SINCRÓNICO: la ruta nueva
    // reemplaza la entrada del cajón en vez de empujarse encima. Al correr
    // T1, la entrada actual ya no tiene el backId del cajón y no se llama
    // a back(): no hay travesía encolada que pueda comerse la ruta. (La
    // versión anterior difería la navegación un tick y seguía fallando en
    // un navegador real: la travesía es una tarea que se encola después
    // del temporizador de navegación, así que corría después del push.)
    releaseDrawer()
    path = '/creditos'
    h.replaceState(null, '/creditos') // navigate(to, { replace: true })
    disarmExitGuard() // efecto de Shell al cambiar de ruta
    vi.advanceTimersByTime(0)
    expect(h.backCalls).toBe(0) // la limpieza no tocó el historial
    // La entrada que se reemplazó es la del cajón: la ruta nueva está encima.
    expect(h.entries.length).toBe(3) // base, guardia, /creditos
    expect(h.index).toBe(2)
    expect(h.entries[2].url).toBe('/creditos')
    // El regreso posterior vuelve a Inicio (la ruta anterior), sin aviso.
    await pressBack()
    expect(h.index).toBe(1)
    expect(onFirstBack).not.toHaveBeenCalled()
    // Y al llegar a Inicio la guardia se reutiliza: el siguiente regreso
    // avisa y el segundo sale.
    path = '/'
    armExitGuard()
    expect(h.entries.length).toBe(3)
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
    await pressBack()
    expect(onFirstBack).toHaveBeenCalledTimes(1)
  })
})
