/**
 * Lógica pura del lector de código de barras con cámara (solo SOPHIE PHONE).
 * Sin DOM ni React: se prueba sola en barcode.test.ts.
 */

/** Última lectura aceptada, para no contar el mismo código muchas veces
 *  mientras sigue frente a la cámara. */
export interface LastScan { code: string; at: number }

/** El mismo código no se vuelve a aceptar hasta que pase este tiempo: da
 *  chance de retirar el artículo y, si se quiere otra pieza igual, volver
 *  a presentarlo. */
export const SAME_CODE_PAUSE_MS = 1500
/** Pausa mínima entre dos lecturas distintas: si en el cuadro hay dos
 *  códigos, no se agregan los dos de golpe en el mismo instante. */
export const ANY_CODE_PAUSE_MS = 350

/** Limpia lo leído: espacios de sobra fuera (algunos códigos traen salto). */
export const cleanScannedCode = (raw: string): string => raw.trim()

/**
 * ¿Se acepta esta lectura? No si es el mismo código de hace un instante
 * (sigue frente a la cámara) ni si otra lectura acaba de aceptarse.
 */
export function shouldAcceptScan(last: LastScan | null, code: string, now: number): boolean {
  if (!code) return false
  if (!last) return true
  const elapsed = now - last.at
  if (code === last.code) return elapsed >= SAME_CODE_PAUSE_MS
  return elapsed >= ANY_CODE_PAUSE_MS
}
