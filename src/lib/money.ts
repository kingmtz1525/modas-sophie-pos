export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
export const toCents = (n: number) => Math.round(n * 100)
/** Formato de importes: $1,234.50 (acepta nulos). */
export const money = (n: number | null | undefined) =>
  `$${round2(Number(n ?? 0)).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const dateTime = (iso: string) => new Date(iso).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })
/** Convierte texto del usuario a importe (≥ 0). Devuelve NaN si no es válido.
 *  Acepta miles con coma ("1,000.50" → 1000.50) y coma decimal ("12,34" → 12.34).
 *  Rechaza valores con dos puntos decimales ("12.34.56") o más de 2 decimales. */
export function parseMoney(s: string): number {
  let t = s.trim().replace(/\s+/g, '')
  if (t === '') return NaN
  if (/^\d{1,3}(,\d{3})+(\.\d{0,2})?$/.test(t)) t = t.replace(/,/g, '')
  else t = t.replace(',', '.')
  if (!/^\d*\.?\d{0,2}$/.test(t)) return NaN
  const n = Number(t)
  return Number.isFinite(n) ? round2(n) : NaN
}

/** Limpia lo que se escribe en un campo de importe: solo dígitos, comas y un solo punto. */
export function cleanAmountInput(v: string): string {
  const t = v.replace(/[^0-9.,]/g, '')
  const dot = t.indexOf('.')
  return dot < 0 ? t : t.slice(0, dot + 1) + t.slice(dot + 1).replace(/\./g, '')
}
