export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100
export const toCents = (n: number) => Math.round(n * 100)
/** Formato de importes: $1,234.50 (acepta nulos). */
export const money = (n: number | null | undefined) =>
  `$${round2(Number(n ?? 0)).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
export const dateTime = (iso: string) => new Date(iso).toLocaleString('es', { dateStyle: 'short', timeStyle: 'short' })
/** Convierte texto del usuario a importe (≥ 0). Devuelve NaN si no es válido. */
export function parseMoney(s: string): number {
  const t = s.trim().replace(',', '.')
  if (t === '' || !/^\d*\.?\d{0,2}$/.test(t)) return NaN
  const n = Number(t)
  return Number.isFinite(n) ? round2(n) : NaN
}
