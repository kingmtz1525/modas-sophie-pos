/** AUD-17: caché ligera en memoria para las tablas del catálogo.
 *  El punto de venta y otras pantallas descargan las mismas tablas completas
 *  cada vez que se abren; con esta caché, una segunda carga dentro de 60 s
 *  reutiliza los datos en vez de volver a descargarlos. La caché se vacía
 *  (bust) después de cada cambio en el catálogo, las existencias o las
 *  compras, y la recarga explícita tras una venta siempre trae datos frescos.
 *  El peor caso es ver datos de hace 60 s, nunca más. */
const TTL = 60_000
const cache = new Map<string, { at: number; data: unknown }>()

export async function cached<T>(key: string, loader: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < TTL) return hit.data as T
  const data = await loader()
  cache.set(key, { at: Date.now(), data })
  return data
}

export function bustCatalogCache() {
  cache.clear()
}
