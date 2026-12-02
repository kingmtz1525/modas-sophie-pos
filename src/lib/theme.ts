import type { Business } from '../types'
import { LOGO_SOPHIE_DATA_URI } from '../assets/logoSophie'
import { LOGO_ACCESORIOS_DATA_URI } from '../assets/logoAccesorios'
import { LOGO_ACCESORIOS_ICON_DATA_URI } from '../assets/logoAccesoriosIcon'

/** Logo según el tema: el de Accesorios Phone para el futurista, el de Modas Sophie para el boutique. */
export const logoForTheme = (tech: boolean) =>
  tech ? LOGO_ACCESORIOS_DATA_URI : LOGO_SOPHIE_DATA_URI

/** Logo del negocio: el de Accesorios Phone para el tema futurista, el de Modas Sophie para el resto. */
export const businessLogo = (b: Business | null | undefined) => logoForTheme(isTechTheme(b))

/** Marca pequeña para el menú de negocios: solo el icono del teléfono para
 * Accesorios Phone (sin el texto, que se repetiría con el nombre de la
 * tarjeta) y el logo de Modas Sophie para el resto. */
export const businessMark = (b: Business | null | undefined) =>
  isTechTheme(b) ? LOGO_ACCESORIOS_ICON_DATA_URI : LOGO_SOPHIE_DATA_URI

const normName = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Tema futurista y elegante para todo negocio que no sea Modas Sophie.
 * Se decide por el nombre (y el slug) del negocio, NO por su color guardado:
 * el fiusha guardado de Modas Sophie no es exactamente #C81D66, así que la
 * comparación por color la clasificaba mal como futurista y los dos negocios
 * terminaban con el mismo logo y el mismo tema. */
export const isTechTheme = (b: Business | null | undefined) => {
  if (!b) return false
  if (normName(b.name) === 'modas sophie') return false
  if (b.slug === 'modas-sophie') return false
  return true
}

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
