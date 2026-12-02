import { norm } from './fetchAll'

/** Icono según el tipo de producto (por nombre y categoría), para que la
 * tarjeta muestre el artículo que es y no siempre una playera. */
export function productIcon(name: string, category?: string | null): string {
  const text = norm(`${name} ${category ?? ''}`)
  const has = (...words: string[]) => words.some((w) => text.includes(w))
  if (has('cargador')) return 'plug'
  if (has('cable')) return 'cable'
  if (has('audifono', 'auricular', 'airpod')) return 'headphones'
  if (has('funda', 'mica', 'protector', 'cristal')) return 'phone-case'
  if (has('bocina', 'parlante', 'altavoz')) return 'speaker'
  if (has('bateria', 'pila')) return 'battery'
  if (has('reloj', 'smartwatch')) return 'watch'
  if (has('vestido')) return 'dress'
  if (has('falda')) return 'skirt'
  if (has('pantalon', 'jeans', 'short', 'bermuda', 'jogger', 'overol')) return 'pants'
  if (has('zapato', 'tenis', 'sandalia', 'bota', 'tacon', 'huarache')) return 'shoes'
  if (has('blusa', 'playera', 'camisa', 'sudadera', 'chamarra', 'sueter', 'top', 'polo', 'conjunto')) return 'shirt'
  return 'tag'
}
