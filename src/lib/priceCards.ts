import { money } from './money'
import { norm } from './fetchAll'

/** Una cartulina lista para imprimir: solo el modelo, su precio y su código cuando lo tenga. */
export interface PriceCardData {
  id: string
  name: string
  minPrice: number
  maxPrice: number
  /** Códigos SKU distintos y no vacíos de las variantes activas del modelo, en su orden. */
  skus: string[]
  manual?: boolean
}

/** Lo mínimo que se necesita de una variante del catálogo para armar la cartulina de su modelo. */
export interface VariantLike {
  id: string
  product_id: string
  productName: string
  sku: string | null
  size: string | null | undefined
  color: string | null | undefined
  sale_price: number
  haystack: string
}

/** Una sola cartulina por modelo: si todas sus variantes activas cuestan lo mismo se muestra
 *  ese precio; si difieren, el rango entre el menor y el mayor. Lleva los códigos SKU distintos
 *  y no vacíos de sus variantes activas, en el orden en que vienen; si no tiene ninguno, no lleva renglón. */
export function productToCard(group: VariantGroup<VariantLike>): PriceCardData {
  const prices = group.variants.map((v) => Number(v.sale_price) || 0)
  const minPrice = prices.length ? Math.min(...prices) : 0
  const maxPrice = prices.length ? Math.max(...prices) : 0
  const skus: string[] = []
  for (const v of group.variants) {
    const sku = (v.sku ?? '').trim()
    if (sku && !skus.includes(sku)) skus.push(sku)
  }
  return { id: group.productId, name: group.productName, minPrice, maxPrice, skus }
}

/** Cómo se muestra el precio en la cartulina: "$250.00", o "$180.00 – $250.00" cuando hay rango. */
export function cardPriceLabel(card: Pick<PriceCardData, 'minPrice' | 'maxPrice'>): string {
  return card.minPrice === card.maxPrice ? money(card.minPrice) : `${money(card.minPrice)} – ${money(card.maxPrice)}`
}

/** Renglón discreto del código: "Código: BLUSAPRU-CH-ROSA", o varios unidos con " · ";
 *  null cuando el modelo no tiene ningún código, para no mostrar el renglón. */
export function cardSkuLabel(skus: string[]): string | null {
  return skus.length ? `Código: ${skus.join(' · ')}` : null
}

let manualSeq = 0
/** Cartulina escrita a mano: solo el nombre y un precio mayor a 0 son obligatorios; el código es opcional;
 *  devuelve null si falta algo. */
export function manualToCard(input: { name: string; price: number; code?: string }): PriceCardData | null {
  const name = input.name.trim()
  if (!name || !Number.isFinite(input.price) || input.price <= 0) return null
  const code = (input.code ?? '').trim()
  manualSeq += 1
  return { id: `manual-${manualSeq}`, name, minPrice: input.price, maxPrice: input.price, skus: code ? [code] : [], manual: true }
}

/** Búsqueda sin acentos sobre el catálogo, igual que en Venta: "blusa" encuentra "BLUSA" y "pantalon" a "PANTALÓN". */
export function filterVariantRows<T extends { haystack: string }>(rows: T[], query: string): T[] {
  const q = norm(query.trim())
  if (!q) return rows
  return rows.filter((r) => norm(r.haystack).includes(q))
}

export interface VariantGroup<T> { productId: string; productName: string; variants: T[] }

/** Variantes agrupadas por producto, en el orden en que aparecen en la lista. */
export function groupVariantRows<T extends { product_id: string; productName: string }>(rows: T[]): VariantGroup<T>[] {
  const groups: VariantGroup<T>[] = []
  const byId = new Map<string, VariantGroup<T>>()
  for (const r of rows) {
    let g = byId.get(r.product_id)
    if (!g) {
      g = { productId: r.product_id, productName: r.productName, variants: [] }
      byId.set(r.product_id, g)
      groups.push(g)
    }
    g.variants.push(r)
  }
  return groups
}
