const pad = (n: number) => String(n).padStart(2, '0')

/**
 * Fecha local de hoy en formato YYYY-MM-DD (AUD-29). `toISOString()` es UTC:
 * después de las 18:00 en México daba el día siguiente y la compra o el gasto
 * quedaba fechado mañana.
 */
export const todayLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
export const monthLocal = () => todayLocal().slice(0, 7)

/** Fecha calendario (YYYY-MM-DD) de un instante en America/Mexico_City. */
export const mexicoCityDate = (d: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d)

/**
 * Política de cambios impresa en el ticket: "Tienes 7 días". Son 7 días
 * calendario en hora de America/Mexico_City contados desde el día de la
 * compra: comprar el día 1 permite cambiar hasta el día 8 (7 días después).
 * Devuelve true si ya pasaron los 7 días. Misma regla que valida el
 * servidor en create_exchange (migración 0028).
 */
export function exchangeWindowExpired(saleCreatedAt: string, now: Date = new Date()): boolean {
  const sale = mexicoCityDate(new Date(saleCreatedAt))
  const today = mexicoCityDate(now)
  const diffDays = Math.round((Date.parse(today) - Date.parse(sale)) / 86400000)
  return diffDays > 7
}
