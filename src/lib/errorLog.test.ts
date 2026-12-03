import { beforeEach, describe, expect, it, vi } from 'vitest'

// localStorage no existe en Node: se simula con un mapa en memoria.
const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size },
} as Storage

const insertMock = vi.hoisted(() => vi.fn(async (_rows: unknown) => ({ error: null as unknown })))
vi.mock('./supabase', () => ({
  supabase: { from: () => ({ insert: insertMock }) },
}))

import { clearAppErrors, flushErrorReports, logAppError, queueErrorReport, readAppErrors, writeErrorContext } from './errorLog'

describe('reporte remoto de errores (AUD-61)', () => {
  beforeEach(() => {
    store.clear()
    insertMock.mockClear()
    insertMock.mockResolvedValue({ error: null })
    Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
  })

  it('logAppError guarda en el diario local y encola el reporte', () => {
    logAppError('Algo falló', 'window', 'Error: Algo\n  at x')
    expect(readAppErrors()).toHaveLength(1)
    expect(readAppErrors()[0].message).toBe('Algo falló')
    const queue = JSON.parse(store.get('msp.error-queue') ?? '[]') as { message: string; source: string }[]
    expect(queue).toHaveLength(1)
    expect(queue[0].source).toBe('window')
    clearAppErrors()
    expect(readAppErrors()).toHaveLength(0)
  })

  it('la cola se limita a 20 reportes', () => {
    for (let i = 0; i < 25; i++) queueErrorReport({ message: `e${i}`, stack: null, url: '', source: 'window' })
    const queue = JSON.parse(store.get('msp.error-queue') ?? '[]') as unknown[]
    expect(queue).toHaveLength(20)
  })

  it('flush no envía sin contexto de sesión', async () => {
    queueErrorReport({ message: 'e', stack: null, url: '', source: 'window' })
    await flushErrorReports()
    expect(insertMock).not.toHaveBeenCalled()
    expect(JSON.parse(store.get('msp.error-queue') ?? '[]')).toHaveLength(1)
  })

  it('flush envía la cola y la vacía cuando hay contexto', async () => {
    writeErrorContext({ userId: 'u1', businessId: 'b1', branchId: 's1' })
    queueErrorReport({ message: 'e1', stack: 's', url: 'u', source: 'window' })
    queueErrorReport({ message: 'e2', stack: null, url: '', source: 'promise' })
    await flushErrorReports()
    expect(insertMock).toHaveBeenCalledTimes(1)
    const rows = insertMock.mock.calls[0][0] as { message: string; user_id: string; business_id: string }[]
    expect(rows).toHaveLength(2)
    expect(rows[0].user_id).toBe('u1')
    expect(rows[0].business_id).toBe('b1')
    expect(JSON.parse(store.get('msp.error-queue') ?? '[]')).toHaveLength(0)
  })

  it('flush conserva la cola si el envío falla', async () => {
    writeErrorContext({ userId: 'u1', businessId: 'b1', branchId: 's1' })
    insertMock.mockResolvedValue({ error: { message: 'RLS' } })
    queueErrorReport({ message: 'e', stack: null, url: '', source: 'window' })
    await flushErrorReports()
    expect(JSON.parse(store.get('msp.error-queue') ?? '[]')).toHaveLength(1)
  })

  it('flush no envía sin internet', async () => {
    writeErrorContext({ userId: 'u1', businessId: 'b1', branchId: 's1' })
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    queueErrorReport({ message: 'e', stack: null, url: '', source: 'window' })
    await flushErrorReports()
    expect(insertMock).not.toHaveBeenCalled()
  })
})
