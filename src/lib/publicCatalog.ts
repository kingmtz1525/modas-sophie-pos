import { norm } from './fetchAll'
import { money, round2 } from './money'
import { parseDeliveryZones, type DeliveryZone } from './delivery'
import { parsePaymentInfo, type PaymentInfo } from './paymentInfo'
import { parsePreorderInfo, type PreorderInfo } from './preorder'

/**
 * Lógica pura de la tienda pública en línea (fase 1): tipos de lo que
 * devuelve la RPC get_public_catalog, carrito del visitante y el mensaje
 * de pedido por WhatsApp. Sin React ni red, para poder probarla sola.
 * El pedido NO se registra en la base en esta fase: viaja como mensaje.
 */

/** WhatsApp de ventas de los dos negocios (771 755 39 67, con lada de país). */
export const WHATSAPP_NUMBER = '527717553967'

export interface PublicVariant {
  id: string
  size: string
  color: string
  price: number
  /** 'low' = quedan 3 o menos; 'ok' = hay más; 'preventa' = sobre pedido. */
  availability: 'low' | 'ok' | 'preventa'
  /** Tope del carrito: la existencia total entre sucursales. */
  max_qty: number
}

export interface PublicProduct {
  id: string
  name: string
  brand: string
  description: string
  compatible_models: string[]
  category: string | null
  image_url: string
  online_featured: boolean
  /** Precio "desde": el menor de sus variantes (o el precio en línea). */
  price: number
  /** Preventa con meta (sale_mode 'preventa') o venta normal. */
  preorder: PreorderInfo
  variants: PublicVariant[]
}

export interface PublicCatalogData {
  business: { name: string; slug: string }
  categories: string[]
  products: PublicProduct[]
  /** Zonas de entrega activas con su costo (fase 3); [] si aún no hay. */
  delivery_zones: DeliveryZone[]
  /** Datos públicos para el anticipo (fase 4); vacío si César no captura. */
  payment_info: PaymentInfo
  /** Envío gratis a domicilio desde este monto (fase 5); null = apagado. */
  free_shipping_from: number | null
}

export interface ShopCartLine {
  variantId: string
  productId: string
  productName: string
  size: string
  color: string
  price: number
  qty: number
  maxQty: number
  imageUrl: string
  /** true si es de preventa: se entrega al llegar el pedido. */
  isPreorder: boolean
}

/** Valida y normaliza lo que devuelve la RPC; null si el negocio no existe. */
export function parsePublicCatalog(raw: unknown): PublicCatalogData | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const biz = r.business as Record<string, unknown> | undefined
  if (!biz || typeof biz.name !== 'string' || typeof biz.slug !== 'string') return null
  const categories = Array.isArray(r.categories)
    ? r.categories.filter((c): c is string => typeof c === 'string' && c !== '')
    : []
  const products: PublicProduct[] = []
  for (const item of Array.isArray(r.products) ? r.products : []) {
    if (!item || typeof item !== 'object') continue
    const p = item as Record<string, unknown>
    if (typeof p.id !== 'string' || typeof p.name !== 'string') continue
    const variants: PublicVariant[] = []
    for (const vItem of Array.isArray(p.variants) ? p.variants : []) {
      if (!vItem || typeof vItem !== 'object') continue
      const v = vItem as Record<string, unknown>
      const maxQty = Math.floor(Number(v.max_qty))
      if (typeof v.id !== 'string' || !Number.isFinite(maxQty) || maxQty <= 0) continue
      variants.push({
        id: v.id,
        size: typeof v.size === 'string' ? v.size : '',
        color: typeof v.color === 'string' ? v.color : '',
        price: round2(Number(v.price) || 0),
        availability: v.availability === 'low' ? 'low'
          : v.availability === 'preventa' ? 'preventa' : 'ok',
        max_qty: maxQty,
      })
    }
    if (variants.length === 0) continue
    products.push({
      id: p.id,
      name: p.name,
      brand: typeof p.brand === 'string' ? p.brand : '',
      description: typeof p.description === 'string' ? p.description : '',
      compatible_models: Array.isArray(p.compatible_models)
        ? p.compatible_models.filter((m): m is string => typeof m === 'string')
        : [],
      category: typeof p.category === 'string' && p.category !== '' ? p.category : null,
      image_url: typeof p.image_url === 'string' ? p.image_url : '',
      online_featured: p.online_featured === true,
      price: round2(Number(p.price) || Math.min(...variants.map((v) => v.price))),
      preorder: parsePreorderInfo(p),
      variants,
    })
  }
  return {
    business: { name: biz.name, slug: biz.slug }, categories, products,
    delivery_zones: parseDeliveryZones(r.delivery_zones),
    payment_info: parsePaymentInfo(r.payment_info),
    free_shipping_from: Number(r.free_shipping_from) > 0
      ? round2(Number(r.free_shipping_from)) : null,
  }
}

/** Destacados primero y luego por nombre (la RPC ya ordena así; esto lo asegura). */
export function sortPublicProducts(products: PublicProduct[]): PublicProduct[] {
  return [...products].sort((a, b) =>
    Number(b.online_featured) - Number(a.online_featured) || a.name.localeCompare(b.name, 'es'))
}

/** Orden elegido por el visitante en la tienda (selector "Ordenar"). */
export type ShopSort = 'destacados' | 'precio-menor' | 'precio-mayor' | 'nombre'

export const SHOP_SORT_OPTIONS: { value: ShopSort; label: string }[] = [
  { value: 'destacados', label: 'Destacados' },
  { value: 'precio-menor', label: 'Precio: menor a mayor' },
  { value: 'precio-mayor', label: 'Precio: mayor a menor' },
  { value: 'nombre', label: 'Nombre' },
]

/** Ordena por el criterio del visitante; el precio es el "desde" del
 *  producto y el nombre desempata para que el orden sea estable. */
export function sortShopProducts(products: PublicProduct[], sort: ShopSort): PublicProduct[] {
  if (sort === 'destacados') return sortPublicProducts(products)
  const byName = (a: PublicProduct, b: PublicProduct) => a.name.localeCompare(b.name, 'es')
  return [...products].sort((a, b) => {
    if (sort === 'precio-menor') return a.price - b.price || byName(a, b)
    if (sort === 'precio-mayor') return b.price - a.price || byName(a, b)
    return byName(a, b)
  })
}

/** Buscador sin acentos + filtro de categoría, como el de Catálogo interno. */
export function filterPublicProducts(products: PublicProduct[], q: string, category: string): PublicProduct[] {
  const terms = norm(q).split(/\s+/).filter(Boolean)
  return products.filter((p) => {
    if (category && p.category !== category) return false
    if (terms.length === 0) return true
    const text = norm([
      p.name, p.brand, p.description, p.category ?? '', p.compatible_models.join(' '),
      p.variants.map((v) => `${v.size} ${v.color}`).join(' '),
    ].join(' '))
    return terms.every((t) => text.includes(t))
  })
}

/** Etiqueta de disponibilidad para el visitante, sin revelar existencias. */
export const availabilityLabel = (v: Pick<PublicVariant, 'availability'>) =>
  v.availability === 'low' ? 'Últimas piezas'
    : v.availability === 'preventa' ? 'Preventa' : 'Disponible'

/** Talla · color de una variante; vacío si el producto no tiene variantes reales. */
export const publicVariantLabel = (size: string, color: string) =>
  [size, color].filter(Boolean).join(' · ')

// --- Carrito del visitante -------------------------------------------------

export const cartTotal = (lines: ShopCartLine[]) =>
  round2(lines.reduce((s, l) => s + l.price * l.qty, 0))

export const cartCount = (lines: ShopCartLine[]) =>
  lines.reduce((s, l) => s + l.qty, 0)

/** Agrega una pieza sin pasar del tope de existencias; fusiona repetidas. */
export function addShopLine(lines: ShopCartLine[], line: Omit<ShopCartLine, 'qty'>): ShopCartLine[] {
  const found = lines.find((l) => l.variantId === line.variantId)
  if (found) {
    return lines.map((l) => (l.variantId === line.variantId
      ? { ...l, price: line.price, maxQty: line.maxQty, qty: Math.min(l.qty + 1, line.maxQty) }
      : l))
  }
  return [...lines, { ...line, qty: 1 }]
}

/** Cambia la cantidad con tope; 0 o menos quita la línea. */
export function setShopLineQty(lines: ShopCartLine[], variantId: string, qty: number): ShopCartLine[] {
  if (qty <= 0) return lines.filter((l) => l.variantId !== variantId)
  return lines.map((l) => (l.variantId === variantId ? { ...l, qty: Math.min(qty, l.maxQty) } : l))
}

/** Recorta el carrito guardado contra el catálogo recién cargado: quita lo
 *  que ya no se vende y ajusta precios y topes a lo vigente. */
export function reconcileShopCart(lines: ShopCartLine[], products: PublicProduct[]): ShopCartLine[] {
  const byVariant = new Map<string, { product: PublicProduct; variant: PublicVariant }>()
  for (const product of products) {
    for (const variant of product.variants) byVariant.set(variant.id, { product, variant })
  }
  const out: ShopCartLine[] = []
  for (const line of lines) {
    const hit = byVariant.get(line.variantId)
    if (!hit) continue
    out.push({
      ...line,
      productId: hit.product.id,
      productName: hit.product.name,
      size: hit.variant.size,
      color: hit.variant.color,
      price: hit.variant.price,
      maxQty: hit.variant.max_qty,
      imageUrl: hit.product.image_url,
      isPreorder: hit.product.preorder.sale_mode === 'preventa',
      qty: Math.min(Math.max(1, line.qty), hit.variant.max_qty),
    })
  }
  return out
}

const cartKey = (slug: string) => `msp.shop-cart.${slug}`

export function readShopCart(slug: string): ShopCartLine[] {
  try {
    const raw = JSON.parse(localStorage.getItem(cartKey(slug)) ?? '[]') as unknown
    if (!Array.isArray(raw)) return []
    return raw.filter((l): l is ShopCartLine => {
      if (!l || typeof l !== 'object') return false
      const x = l as Record<string, unknown>
      return typeof x.variantId === 'string' && typeof x.productName === 'string'
        && Number.isFinite(Number(x.price)) && Number(x.qty) > 0 && Number(x.maxQty) > 0
    }).map((l) => ({ ...l, price: round2(Number(l.price)), qty: Math.floor(l.qty), maxQty: Math.floor(l.maxQty), isPreorder: l.isPreorder === true }))
  } catch { return [] }
}

export function writeShopCart(slug: string, lines: ShopCartLine[]) {
  try {
    if (lines.length === 0) localStorage.removeItem(cartKey(slug))
    else localStorage.setItem(cartKey(slug), JSON.stringify(lines))
  } catch { /* sin almacenamiento el carrito vive solo en pantalla */ }
}

// --- Pedido por WhatsApp ----------------------------------------------------

/** Folio corto del pedido: MS-/SP-/SA-XXXXXX según el negocio. */
export function orderFolio(slug: string, rng: () => number = Math.random): string {
  const prefix = slug === 'modas-sophie' ? 'MS'
    : slug === 'sophie-phone' ? 'SP'
    : slug === 'sophie-accesorios' ? 'SA' : 'PD'
  // Sin caracteres que se confundan al dictarlo (0/O, 1/I).
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 6; i++) code += alphabet[Math.floor(rng() * alphabet.length) % alphabet.length]
  return `${prefix}-${code}`
}

/** Mensaje de pedido que se abre en WhatsApp, listo para enviar. */
export function whatsappOrderMessage(opts: {
  businessName: string
  folio: string
  lines: ShopCartLine[]
  customerName?: string
}): string {
  const rows = opts.lines.map((l) => {
    const label = publicVariantLabel(l.size, l.color)
    return `• ${l.productName}${label ? ` (${label})` : ''} x${l.qty} — ${money(l.price * l.qty)}`
  })
  const name = opts.customerName?.trim()
  return [
    `Hola, ${opts.businessName}. Quiero hacer este pedido en línea (folio ${opts.folio}):`,
    '',
    ...rows,
    '',
    `Total: ${money(cartTotal(opts.lines))}`,
    ...(name ? ['', `Mi nombre es ${name}.`] : []),
    '',
    '¿Me confirmas disponibilidad y me dices cómo sería la entrega y el pago? Gracias.',
  ].join('\n')
}

export const whatsappUrl = (message: string) =>
  `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(message)}`

/** Enlace público de la tienda de un negocio, para compartir. */
export const shopUrl = (slug: string, origin: string) => `${origin}/tienda/${slug}`
