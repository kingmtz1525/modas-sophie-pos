const KEY = 'msp.idleMinutes'
export const IDLE_OPTIONS = [1, 2, 5, 10, 15, 30]
/** Minutos de inactividad antes de bloquear (0 = nunca; solo lo permite la UI al dueño). */
export function getIdleMinutes(): number {
  const n = Number(localStorage.getItem(KEY))
  return Number.isFinite(n) && localStorage.getItem(KEY) !== null ? n : 5
}
export const setIdleMinutes = (n: number) => localStorage.setItem(KEY, String(n))
