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

// offlineQueue llama a Supabase para sincronizar; en pruebas se sustituye
// el cliente por un doble controlable (estas pruebas no tocan la red).
const rpcMock = vi.hoisted(() => vi.fn())
vi.mock('./supabase', () => ({ supabase: { rpc: rpcMock }, SUPABASE_URL: 'https://ejemplo.supabase.co', SUPABASE_KEY: 'test' }))

import { queueSale, readQueue, removeQueued, setQueuedError, syncQueue, type QueuedSale } from './offlineQueue'

const sale = (key: string, total = 150): QueuedSale => ({
  key,
  branchId: 'b1',
  sessionId: 's1',
  items: [{ variant_id: 'v1', quantity: 1, discount: 0 }],
  payments: [{ method_id: 'm1', amount: total }],
  customerId: null,
  discount: 0,
  received: total,
  change: 0,
  smsPhone: null,
  total,
  createdAt: '2026-12-03T10:00:00',
  lastError: null,
})

describe('cola de ventas sin internet (AUD-31)', () => {
  beforeEach(() => {
    store.clear()
    rpcMock.mockReset()
  })

  it('guarda la venta y la lee de vuelta; no duplica la misma clave', () => {
    expect(queueSale('u1', 'b1', sale('k1'))).toBe(true)
    expect(queueSale('u1', 'b1', sale('k1'))).toBe(true)
    expect(readQueue('u1', 'b1')).toHaveLength(1)
    expect(readQueue('u1', 'b1')[0].total).toBe(150)
  })

  it('removeQueued quita solo esa venta', () => {
    queueSale('u1', 'b1', sale('k1'))
    queueSale('u1', 'b1', sale('k2'))
    removeQueued('u1', 'b1', 'k1')
    expect(readQueue('u1', 'b1').map((s) => s.key)).toEqual(['k2'])
  })

  it('syncQueue envía con la misma clave y vacía la cola', async () => {
    queueSale('u1', 'b1', sale('k1'))
    rpcMock.mockResolvedValue({ data: 'sale-uuid-1', error: null })
    const r = await syncQueue('u1', 'b1')
    expect(r).toEqual({ sent: 1, failed: 0, stoppedOffline: false })
    expect(readQueue('u1', 'b1')).toHaveLength(0)
    expect(rpcMock).toHaveBeenCalledWith('create_sale', expect.objectContaining({ p_key: 'k1', p_branch: 'b1', p_session: 's1' }))
  })

  it('syncQueue manda el recargo (p_surcharge) y 0 si la venta no lo trae', async () => {
    queueSale('u1', 'b1', { ...sale('k1'), surcharge: 10.18 })
    queueSale('u1', 'b1', sale('k2', 200))
    rpcMock.mockResolvedValue({ data: 'sale-uuid', error: null })
    const r = await syncQueue('u1', 'b1')
    expect(r).toEqual({ sent: 2, failed: 0, stoppedOffline: false })
    expect(rpcMock).toHaveBeenNthCalledWith(1, 'create_sale', expect.objectContaining({ p_key: 'k1', p_surcharge: 10.18 }))
    expect(rpcMock).toHaveBeenNthCalledWith(2, 'create_sale', expect.objectContaining({ p_key: 'k2', p_surcharge: 0 }))
  })

  it('un error de red detiene el envío y la venta queda en cola', async () => {
    queueSale('u1', 'b1', sale('k1'))
    rpcMock.mockResolvedValue({ data: null, error: { message: 'Failed to fetch' } })
    const r = await syncQueue('u1', 'b1')
    expect(r.stoppedOffline).toBe(true)
    expect(r.sent).toBe(0)
    expect(readQueue('u1', 'b1')).toHaveLength(1)
  })

  it('un error de datos deja esa venta pendiente con su mensaje y sigue con las demás', async () => {
    queueSale('u1', 'b1', sale('k1'))
    queueSale('u1', 'b1', sale('k2', 200))
    rpcMock
      .mockResolvedValueOnce({ data: null, error: { message: 'Caja no disponible' } })
      .mockResolvedValueOnce({ data: 'sale-uuid-2', error: null })
    const r = await syncQueue('u1', 'b1')
    expect(r).toEqual({ sent: 1, failed: 1, stoppedOffline: false })
    const left = readQueue('u1', 'b1')
    expect(left).toHaveLength(1)
    expect(left[0].key).toBe('k1')
    expect(left[0].lastError).toBe('Caja no disponible')
  })

  it('setQueuedError anota el error en la venta pendiente', () => {
    queueSale('u1', 'b1', sale('k1'))
    setQueuedError('u1', 'b1', 'k1', 'Sin existencias')
    expect(readQueue('u1', 'b1')[0].lastError).toBe('Sin existencias')
  })
})
