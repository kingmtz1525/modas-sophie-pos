import { useEffect, useState } from 'react'
import type { Business } from '../types'

/**
 * AUD-14: los logos (casi 1 MB en base64) ya no viajan en el paquete inicial.
 * Se cargan con import() dinámico en un bloque aparte, después de que la app
 * arranca; mientras tanto las funciones devuelven undefined y las pantallas
 * muestran el nombre en texto. Sin esto, el primer paquete pesaba 1,4 MB.
 */
let logoCache: { sophie?: string; accesorios?: string; accesoriosIcon?: string; sophieAccesorios?: string } = {}
let logosPromise: Promise<void> | null = null
let logosReady = false
export function loadLogos(): Promise<void> {
  if (logosReady) return Promise.resolve()
  if (!logosPromise) {
    logosPromise = Promise.all([
      import('../assets/logoSophie').then((m) => m.LOGO_SOPHIE_DATA_URI),
      import('../assets/logoAccesorios').then((m) => m.LOGO_ACCESORIOS_DATA_URI),
      import('../assets/logoAccesoriosIcon').then((m) => m.LOGO_ACCESORIOS_ICON_DATA_URI),
      import('../assets/logoSophieAccesorios').then((m) => m.LOGO_SOPHIE_ACCESORIOS_DATA_URI),
    ]).then(([s, a, i, sa]) => { logoCache = { sophie: s, accesorios: a, accesoriosIcon: i, sophieAccesorios: sa }; logosReady = true })
      .catch(() => { logosPromise = null })
  }
  return logosPromise
}
/** Hook para pantallas con logo: carga los logos y vuelve a dibujar cuando llegan. */
export function useLogos() {
  const [, setTick] = useState(0)
  useEffect(() => {
    if (logosReady) return
    void loadLogos().then(() => setTick((t) => t + 1))
  }, [])
}

const normName = (s: string) =>
  s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/** Sophie Accesorios (accesorios para micros): tema neon y logo propio
 * (micro neón sobre negro carbono, aprobado por César 2026-12-18). */
export const isSophieAccesorios = (b: Business | null | undefined): boolean =>
  !!b && (b.slug === 'sophie-accesorios' || normName(b.name) === 'sophie accesorios')

/** Temas visuales por negocio: boutique (Modas Sophie), tech azul
 * (Sophie Phone) y neon verde/negro AMOLED (Sophie Accesorios). */
export type ThemeName = 'boutique' | 'tech' | 'neon'
/** Verde neón AMOLED: sobre negro puro da contraste 15.5:1 y con texto
 * negro encima también, así que sirve de acento y de fondo de botón. */
export const NEON_ACCENT = '#39FF14'
export const themeForBusiness = (b: Business | null | undefined): ThemeName =>
  isSophieAccesorios(b) ? 'neon' : isTechTheme(b) ? 'tech' : 'boutique'
export const themeForSlug = (slug: string | null | undefined): ThemeName =>
  slug === 'sophie-accesorios' ? 'neon' : slug === 'modas-sophie' ? 'boutique' : 'tech'
/** Tema por prefijo de folio de pedido en línea (MS-/SP-/SA-). */
export const themeForFolio = (folio: string): ThemeName =>
  folio.startsWith('SA-') ? 'neon' : folio.startsWith('MS-') ? 'boutique' : 'tech'

/** Logo según el tema: neon = Sophie Accesorios, tech = Sophie Phone,
 * boutique = Modas Sophie. */
export const logoForThemeName = (theme: ThemeName): string | undefined =>
  theme === 'neon' ? logoCache.sophieAccesorios
    : theme === 'tech' ? logoCache.accesorios : logoCache.sophie
/** Compatibilidad: logo por tema tech/boutique (sin neon). */
export const logoForTheme = (tech: boolean): string | undefined =>
  logoForThemeName(tech ? 'tech' : 'boutique')

/** Logo del negocio para pantalla (panel, tienda, login). Para impresión
 * (ticket/cartulinas) usar businessLogoPrint: el logo neón sobre negro
 * saldría mal en térmica. */
export const businessLogo = (b: Business | null | undefined): string | undefined =>
  logoForThemeName(themeForBusiness(b))

/** Logo para imprimir: Sophie Accesorios va con nombre en texto (su logo
 * es negro/neón); los demás conservan su imagen como hasta hoy. */
export const businessLogoPrint = (b: Business | null | undefined): string | undefined =>
  isSophieAccesorios(b) ? undefined : businessLogo(b)

/** Marca pequeña para el menú de negocios: icono del teléfono para Sophie
 * Phone, logo cuadrado de la micro para Sophie Accesorios y logo de
 * Modas Sophie para el boutique. */
export const businessMark = (b: Business | null | undefined): string | undefined =>
  isSophieAccesorios(b) ? logoCache.sophieAccesorios
    : isTechTheme(b) ? logoCache.accesoriosIcon : logoCache.sophie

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
export interface LastTheme { tech: boolean; accent: string; theme: ThemeName }
export const readLastTheme = (): LastTheme => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<LastTheme> | null
    if (v && typeof v.tech === 'boolean' && typeof v.accent === 'string') {
      const theme: ThemeName = v.theme === 'neon' || v.theme === 'tech' || v.theme === 'boutique'
        ? v.theme : v.tech ? 'tech' : 'boutique'
      return { tech: v.tech, accent: v.accent, theme }
    }
  } catch { /* ignorar: se usa el tema boutique */ }
  return { tech: false, accent: '#C81D66', theme: 'boutique' }
}
export const saveLastTheme = (theme: ThemeName, accent: string) => {
  try { localStorage.setItem(KEY, JSON.stringify({ tech: theme !== 'boutique', accent, theme })) } catch { /* ignorar */ }
}

/** AUD-63: si el color de acento es demasiado claro, se oscurece hasta que el
 *  texto blanco sobre él sea legible (contraste ≥ 4.5). El tono se conserva. */
const hexLuminance = (hex: string): number => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 0
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = parseInt(m[1].slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const hexContrast = (a: string, b: string) => {
  const la = hexLuminance(a); const lb = hexLuminance(b)
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}
export const readableAccent = (accent: string): string => {
  const m = /^#?([0-9a-f]{6})$/i.exec(accent.trim())
  if (!m) return accent
  for (let f = 0.1; f <= 0.9; f += 0.1) {
    const dark = `#${[0, 2, 4].map((i) => Math.round(parseInt(m[1].slice(i, i + 2), 16) * (1 - f)).toString(16).padStart(2, '0')).join('')}`
    if (hexContrast(dark, '#ffffff') >= 4.5) return dark
  }
  return '#000000'
}

/** Aplica un tema al documento (colores y color de la barra del teléfono). */
export const applyTheme = (theme: ThemeName, accent: string) => {
  const el = document.documentElement
  el.dataset.theme = theme
  // En neon el acento es fijo y NO se oscurece: readableAccent busca texto
  // blanco encima y apagaría el verde; aquí el texto sobre acento es negro.
  el.style.setProperty('--accent', theme === 'neon' ? NEON_ACCENT : readableAccent(accent))
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content',
    theme === 'neon' ? '#000000' : theme === 'tech' ? '#EDF1F7' : '#FAF6F2')
}
