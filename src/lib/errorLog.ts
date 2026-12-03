/** AUD-61: registro local de los últimos errores de la app en este teléfono
 *  (fallos de render, promesas sin capturar). Se consulta en Auditoría.
 *  Es solo un diario local para diagnosticar: no sale del teléfono. */
export interface AppError { at: string; message: string; where: string }
const KEY = 'msp.errors'
const MAX = 20

export const logAppError = (message: string, where: string) => {
  try {
    const prev = JSON.parse(localStorage.getItem(KEY) ?? '[]') as AppError[]
    const next = [{ at: new Date().toISOString(), message: message.slice(0, 300), where }, ...prev].slice(0, MAX)
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch { /* almacenamiento no disponible: se ignora */ }
}

export const readAppErrors = (): AppError[] => {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as AppError[] } catch { return [] }
}

export const clearAppErrors = () => {
  try { localStorage.removeItem(KEY) } catch { /* ignorar */ }
}
