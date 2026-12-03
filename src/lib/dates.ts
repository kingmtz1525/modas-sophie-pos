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
