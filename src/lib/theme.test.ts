import { describe, expect, it } from 'vitest'
import { businessLogo, businessLogoPrint, businessMark, isSophieAccesorios, isTechTheme, loadLogos, logoForThemeName, themeForBusiness, themeForFolio, themeForSlug, NEON_ACCENT } from './theme'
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

  it('Sophie Accesorios usa su logo propio, no el de Sophie Phone', async () => {
    const accesorios = biz('SOPHIE ACCESORIOS', 'sophie-accesorios')
    expect(isSophieAccesorios(accesorios)).toBe(true)
    expect(isSophieAccesorios(biz('Sophie Accesorios', 'otro-slug'))).toBe(true)
    expect(isSophieAccesorios(biz('SOPHIE PHONE', 'sophie-phone'))).toBe(false)
    expect(isSophieAccesorios(biz('MODAS SOPHIE', 'modas-sophie'))).toBe(false)
    expect(isSophieAccesorios(null)).toBe(false)
    await loadLogos()
    // Logo propio (micro neón WebP) en pantalla y como marca del selector…
    expect(businessLogo(accesorios)).toMatch(/^data:image\/webp;base64,/)
    expect(businessMark(accesorios)).toBe(businessLogo(accesorios))
    expect(logoForThemeName('neon')).toBe(businessLogo(accesorios))
    expect(businessLogo(accesorios)).not.toBe(businessLogo(biz('SOPHIE PHONE', 'sophie-phone')))
    // …pero en impresión (ticket/cartulinas) va nombre en texto.
    expect(businessLogoPrint(accesorios)).toBeUndefined()
    expect(businessLogoPrint(biz('SOPHIE PHONE', 'sophie-phone'))).toBeTruthy()
  }, 20000)

  it('Sophie Accesorios usa tema neon; los demás intactos', () => {
    expect(themeForBusiness(biz('SOPHIE ACCESORIOS', 'sophie-accesorios'))).toBe('neon')
    expect(themeForBusiness(biz('SOPHIE PHONE', 'sophie-phone'))).toBe('tech')
    expect(themeForBusiness(biz('MODAS SOPHIE', 'modas-sophie'))).toBe('boutique')
    expect(themeForBusiness(null)).toBe('boutique')
    expect(themeForSlug('sophie-accesorios')).toBe('neon')
    expect(themeForSlug('sophie-phone')).toBe('tech')
    expect(themeForSlug('modas-sophie')).toBe('boutique')
    expect(themeForFolio('SA-ABC123')).toBe('neon')
    expect(themeForFolio('SP-ABC123')).toBe('tech')
    expect(themeForFolio('MS-ABC123')).toBe('boutique')
    expect(NEON_ACCENT).toBe('#39FF14')
    // El lector de barras sigue activo en Accesorios (sigue siendo tech).
    expect(isTechTheme(biz('SOPHIE ACCESORIOS', 'sophie-accesorios'))).toBe(true)
  })
})
