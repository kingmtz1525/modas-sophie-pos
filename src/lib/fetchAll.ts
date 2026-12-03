/** Lee todas las filas de una consulta paginando de 1000 en 1000 (el servidor limita cada respuesta a 1000).
 *  AUD-42: tope de seguridad para no descargar tablas gigantes sin dar aviso. */
export async function fetchAll<T>(
  make: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
  max = 10000,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await make(from, from + 999)
    if (error) throw new Error(error.message)
    out.push(...((data ?? []) as T[]))
    if (out.length > max) throw new Error(`La lista es demasiado grande (más de ${max} filas). Revisa los datos antes de seguir.`)
    if (!data || data.length < 1000) break
  }
  return out
}
export const norm = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
