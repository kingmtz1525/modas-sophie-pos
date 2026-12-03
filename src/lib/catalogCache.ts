/** AUD-17: caché ligera en memoria para las tablas del catálogo.
 *  El punto de venta y otras pantallas descargan las mismas tablas completas
 *  cada vez que se abren; con esta caché, una segunda carga dentro de 60 s
 *  reutiliza los datos en vez de volver a descargarlos. La caché se vacía
 *  (bust) después de cada cambio en el catálogo, las existencias o las
 *  compras, y la recarga explícita tras una venta siempre trae datos frescos.
 *  El peor caso es ver datos de hace 60 s, nunca más.
 *
 *  Deduplicación: si dos pantallas piden la misma tabla a la vez (por
 *  ejemplo, al abrir Venta y que se recargue el catálogo), solo sale una
 *  petición al servidor y las dos esperan el mismo resultado. */
const TTL = 60_000
const cache = new Map<string, { at: number; data: unknown }>()
const inflight = new Map<string, Promise<unknown>>()
let gen = 0

export async function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.data as T
  const running = inflight.get(key)
  if (running) return running as Promise<T>
  const g = gen
  const p = loader().then((data) => {
    // Si se vació la caché mientras cargaba (un cambio en el catálogo), el
    // resultado ya es viejo: no se guarda.
    if (g === gen) cache.set(key, { at: Date.now(), data })
    return data
  })
  inflight.set(key, p)
  try {
    return await p
  } finally {
    if (inflight.get(key) === p) inflight.delete(key)
  }
}

export function bustCatalogCache() {
  gen += 1
  cache.clear()
  inflight.clear()
}
