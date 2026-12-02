import type { Business } from '../types'
import { LOGO_SOPHIE_DATA_URI } from '../assets/logoSophie'
import { LOGO_ACCESORIOS_DATA_URI } from '../assets/logoAccesorios'

/** Logo según el tema: el de Accesorios Phone para el futurista, el de Modas Sophie para el boutique. */
export const logoForTheme = (tech: boolean) =>
  tech ? LOGO_ACCESORIOS_DATA_URI : LOGO_SOPHIE_DATA_URI

/** Logo del negocio: el de Accesorios Phone para el tema futurista, el de Modas Sophie para el resto. */
export const businessLogo = (b: Business | null | undefined) => logoForTheme(isTechTheme(b))

/** Tema futurista y elegante para cualquier negocio que no sea Modas Sophie
 * (cuyo color guardado es el fiusha #C81D66). El tema sigue al negocio activo. */
export const isTechTheme = (b: Business | null | undefined) =>
  !!b && b.accent_color.toLowerCase() !== '#c81d66'

/** Último tema usado en este teléfono (no es por usuario: sobrevive al bloqueo
 * por inactividad y al cierre de sesión, para que el inicio de sesión muestre
 * el logo del último negocio). */
const KEY = 'msp.last-theme'
export interface LastTheme { tech: boolean; accent: string }
export const readLastTheme = (): LastTheme => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as LastTheme | null
    if (v && typeof v.tech === 'boolean' && typeof v.accent === 'string') return v
  } catch { /* ignorar: se usa el tema boutique */ }
  return { tech: false, accent: '#C81D66' }
}
export const saveLastTheme = (tech: boolean, accent: string) => {
  try { localStorage.setItem(KEY, JSON.stringify({ tech, accent })) } catch { /* ignorar */ }
}

/** Aplica un tema al documento (colores y color de la barra del teléfono). */
export const applyTheme = (tech: boolean, accent: string) => {
  const el = document.documentElement
  el.dataset.theme = tech ? 'tech' : 'boutique'
  el.style.setProperty('--accent', accent)
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', tech ? '#EDF1F7' : '#FAF6F2')
}
