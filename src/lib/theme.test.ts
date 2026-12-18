import { describe, expect, it } from 'vitest'
import { businessLogo, businessMark, isSophieAccesorios, isTechTheme } from './theme'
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

  it('Sophie Accesorios no usa el logo de Sophie Phone: nombre en texto', () => {
    const accesorios = biz('SOPHIE ACCESORIOS', 'sophie-accesorios')
    expect(isSophieAccesorios(accesorios)).toBe(true)
    expect(isSophieAccesorios(biz('Sophie Accesorios', 'otro-slug'))).toBe(true)
    expect(isSophieAccesorios(biz('SOPHIE PHONE', 'sophie-phone'))).toBe(false)
    expect(isSophieAccesorios(biz('MODAS SOPHIE', 'modas-sophie'))).toBe(false)
    expect(isSophieAccesorios(null)).toBe(false)
    // Sin imagen propia: el encabezado cae al nombre en texto.
    expect(businessLogo(accesorios)).toBeUndefined()
    expect(businessMark(accesorios)).toBeUndefined()
  })
})
