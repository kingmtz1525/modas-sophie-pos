import { norm } from './fetchAll'

/** Una cartulina lista para imprimir: lo que se ve en el papel. */
export interface PriceCardData {
  id: string
  name: string
  code: string
  detail: string
  price: number
  manual?: boolean
}

/** Lo mínimo que se necesita de una variante del catálogo para armar su cartulina. */
export interface VariantLike {
  id: string
  product_id: string
  productName: string
  sku: string
  size: string | null | undefined
  color: string | null | undefined
  sale_price: number
  haystack: string
}

/** Renglón de talla/color de una variante: "CH · Rosa", "CH" o "" si no tiene ni talla ni color. */
export function variantDetail(size: string | null | undefined, color: string | null | undefined): string {
  return [size, color].map((s) => (s ?? '').trim()).filter(Boolean).join(' · ')
}

/** Cartulina de una variante del catálogo: nombre, código (SKU), talla/color y precio de venta. */
export function variantToCard(v: VariantLike): PriceCardData {
  return { id: v.id, name: v.productName, code: v.sku, detail: variantDetail(v.size, v.color), price: Number(v.sale_price) || 0 }
}

let manualSeq = 0
/** Cartulina escrita a mano: el nombre y un precio mayor a 0 son obligatorios; devuelve null si falta algo. */
export function manualToCard(input: { name: string; code: string; detail: string; price: number }): PriceCardData | null {
  const name = input.name.trim()
  if (!name || !Number.isFinite(input.price) || input.price <= 0) return null
  manualSeq += 1
  return { id: `manual-${manualSeq}`, name, code: input.code.trim(), detail: input.detail.trim(), price: input.price, manual: true }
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
