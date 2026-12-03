import { describe, expect, it, vi } from 'vitest'
import { bustCatalogCache, cached } from './catalogCache'

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

describe('cached', () => {
  it('dos peticiones a la vez comparten una sola carga', async () => {
    bustCatalogCache()
    const loader = vi.fn(async () => {
      await wait(20)
      return [1, 2, 3]
    })
    const [a, b] = await Promise.all([cached('k1', loader), cached('k1', loader)])
    expect(a).toEqual([1, 2, 3])
    expect(b).toEqual([1, 2, 3])
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('reutiliza el resultado dentro del TTL sin volver a cargar', async () => {
    bustCatalogCache()
    const loader = vi.fn(async () => 'x')
    expect(await cached('k2', loader)).toBe('x')
    expect(await cached('k2', loader)).toBe('x')
    expect(loader).toHaveBeenCalledTimes(1)
  })

  it('tras vaciar la caché vuelve a cargar', async () => {
    bustCatalogCache()
    const loader = vi.fn(async () => 'y')
    expect(await cached('k3', loader)).toBe('y')
    bustCatalogCache()
    expect(await cached('k3', loader)).toBe('y')
    expect(loader).toHaveBeenCalledTimes(2)
  })

  it('si la carga falla, no se guarda nada y el siguiente intento reintenta', async () => {
    bustCatalogCache()
    const loader = vi.fn(async () => {
      throw new Error('sin conexión')
    })
    await expect(cached('k4', loader)).rejects.toThrow('sin conexión')
    await expect(cached('k4', loader)).rejects.toThrow('sin conexión')
    expect(loader).toHaveBeenCalledTimes(2)
  })
})
