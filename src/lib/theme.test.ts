import { describe, expect, it } from 'vitest'
import { isTechTheme } from './theme'
import type { Business } from '../types'

const biz = (name: string, slug: string): Business => ({
  id: 'x', name, slug, accent_color: '#0369a1', is_active: true,
  allow_exchanges: true, phone: '771 755 39 67',
})

describe('tema por negocio', () => {
  it('Modas Sophie es boutique; Sophie Phone y Sophie Accesorios son tech', () => {
    expect(isTechTheme(biz('MODAS SOPHIE', 'modas-sophie'))).toBe(false)
    expect(isTechTheme(biz('SOPHIE PHONE', 'sophie-phone'))).toBe(true)
    expect(isTechTheme(biz('SOPHIE ACCESORIOS', 'sophie-accesorios'))).toBe(true)
    expect(isTechTheme(null)).toBe(false)
  })
})
