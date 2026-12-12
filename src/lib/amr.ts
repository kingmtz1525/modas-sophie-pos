/** ¿El claim `amr` del JWT indica que la sesión se abrió con contraseña?
 *  Formato real de Supabase: [{ method: 'password', timestamp: ... }].
 *  Se acepta también el formato RFC 8176 de cadenas: ['password'], que
 *  pueden emitir hooks de tokens personalizados. */
export function amrHasPassword(amr: unknown): boolean {
  return Array.isArray(amr) && amr.some((x) => x === 'password'
    || (typeof x === 'object' && x !== null && (x as { method?: unknown }).method === 'password'))
}
