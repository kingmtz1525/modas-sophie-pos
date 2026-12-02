import type { Business } from '../types'

/** Tema futurista y elegante para cualquier negocio que no sea Modas Sophie
 * (cuyo color guardado es el fiusha #C81D66). El tema sigue al negocio activo. */
export const isTechTheme = (b: Business | null | undefined) =>
  !!b && b.accent_color.toLowerCase() !== '#c81d66'
