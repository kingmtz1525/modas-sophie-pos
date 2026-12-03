import { describe, expect, it, vi } from 'vitest'
import { withTimeout } from './timeout'

describe('withTimeout', () => {
  it('devuelve el valor si la promesa termina a tiempo', async () => {
    await expect(withTimeout(Promise.resolve(42), 1000)).resolves.toBe(42)
  })

  it('rechaza con el mensaje de la etiqueta si se acaba el tiempo', async () => {
    vi.useFakeTimers()
    const p = withTimeout(new Promise(() => {}), 100, 'La venta')
    const assertion = expect(p).rejects.toThrow('La venta tardó demasiado')
    await vi.advanceTimersByTimeAsync(150)
    await assertion
    vi.useRealTimers()
  })

  it('espera a una promesa lenta que termina a tiempo', async () => {
    const slow = new Promise<string>((r) => setTimeout(() => r('listo'), 50))
    await expect(withTimeout(slow, 1000)).resolves.toBe('listo')
  })
})
