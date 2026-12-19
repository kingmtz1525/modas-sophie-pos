import { beforeEach, describe, expect, it } from 'vitest'

// localStorage no existe en Node: se simula con un mapa en memoria.
const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => { store.set(k, v) },
  removeItem: (k: string) => { store.delete(k) },
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() { return store.size },
} as Storage

import {
  addShopLine, availabilityLabel, cartCount, cartTotal, filterPublicProducts,
  orderFolio, parsePublicCatalog, publicVariantLabel, readShopCart,
  reconcileShopCart, setShopLineQty, shopUrl, sortPublicProducts, sortShopProducts,
  whatsappOrderMessage, whatsappUrl, writeShopCart,
  type PublicProduct, type ShopCartLine,
} from './publicCatalog'
import { NORMAL_PREORDER } from './preorder'

const product = (over: Partial<PublicProduct> = {}): PublicProduct => ({
  id: 'p1', name: 'Blusa de satín', brand: 'Sophie', description: '',
  compatible_models: [], category: 'Blusas', image_url: '', online_featured: false,
  price: 299, preorder: NORMAL_PREORDER,
  variants: [
    { id: 'v1', size: 'M', color: 'ROSA', price: 299, availability: 'low', max_qty: 2 },
    { id: 'v2', size: 'L', color: 'ROSA', price: 319, availability: 'ok', max_qty: 9 },
  ],
  ...over,
})

const line = (over: Partial<ShopCartLine> = {}): ShopCartLine => ({
  variantId: 'v1', productId: 'p1', productName: 'Blusa de satín', size: 'M',
  color: 'ROSA', price: 299, qty: 1, maxQty: 2, imageUrl: '', isPreorder: false, ...over,
})

describe('parsePublicCatalog', () => {
  it('devuelve null si el negocio no existe', () => {
    expect(parsePublicCatalog(null)).toBeNull()
    expect(parsePublicCatalog({ products: [] })).toBeNull()
  })

  it('normaliza precios y descarta variantes sin existencia y productos vacíos', () => {
    const data = parsePublicCatalog({
      business: { name: 'MODAS SOPHIE', slug: 'modas-sophie' },
      categories: ['Blusas', ''],
      products: [
        {
          id: 'p1', name: 'Blusa', brand: '', description: '', category: 'Blusas',
          image_url: '', online_featured: true, price: '299.00',
          variants: [
            { id: 'v1', size: 'M', color: 'ROSA', price: '299.00', availability: 'low', max_qty: 2 },
            { id: 'v2', size: 'L', color: 'ROSA', price: 299, availability: 'ok', max_qty: 0 },
          ],
        },
        { id: 'p2', name: 'Agotado', variants: [] },
      ],
    })
    expect(data?.categories).toEqual(['Blusas'])
    expect(data?.products).toHaveLength(1)
    expect(data?.products[0].price).toBe(299)
    expect(data?.products[0].variants).toHaveLength(1)
    expect(data?.products[0].variants[0].availability).toBe('low')
  })
})

describe('preventa en el catálogo público', () => {
  it('conserva la preventa sin existencia con su meta y progreso', () => {
    const data = parsePublicCatalog({
      business: { name: 'MODAS SOPHIE', slug: 'modas-sophie' },
      categories: [],
      products: [{
        id: 'p9', name: 'Vestido preventa', price: 450,
        sale_mode: 'preventa', preorder_goal: 10, preorder_reserved: 7,
        preorder_closes_at: '2026-12-20T18:00:00-06:00',
        preorder_goal_reached: false, preorder_closed: false,
        variants: [
          { id: 'v9', size: 'M', color: 'NEGRO', price: 450, availability: 'preventa', max_qty: 99 },
        ],
      }],
    })
    expect(data?.products).toHaveLength(1)
    expect(data?.products[0].preorder).toMatchObject({
      sale_mode: 'preventa', goal: 10, reserved: 7,
    })
    expect(data?.products[0].variants[0].availability).toBe('preventa')
    expect(availabilityLabel(data!.products[0].variants[0])).toBe('Preventa')
  })
})

describe('orden y filtro del catálogo público', () => {
  it('destacados primero, luego por nombre', () => {
    const sorted = sortPublicProducts([
      product({ id: 'a', name: 'Zapato' }),
      product({ id: 'b', name: 'Blusa', online_featured: true }),
      product({ id: 'c', name: 'Abrigo' }),
    ])
    expect(sorted.map((p) => p.id)).toEqual(['b', 'c', 'a'])
  })

  it('ordena por precio menor, mayor y nombre', () => {
    const items = [
      product({ id: 'a', name: 'Zapato', price: 300 }),
      product({ id: 'b', name: 'Blusa', price: 100 }),
      product({ id: 'c', name: 'Abrigo', price: 200 }),
    ]
    expect(sortShopProducts(items, 'precio-menor').map((p) => p.id)).toEqual(['b', 'c', 'a'])
    expect(sortShopProducts(items, 'precio-mayor').map((p) => p.id)).toEqual(['a', 'c', 'b'])
    expect(sortShopProducts(items, 'nombre').map((p) => p.id)).toEqual(['c', 'b', 'a'])
    expect(sortShopProducts(items, 'destacados').map((p) => p.id)).toEqual(['c', 'b', 'a'])
  })

  it('busca sin acentos y filtra por categoría', () => {
    const items = [product(), product({ id: 'p2', name: 'Funda', category: 'Fundas', compatible_models: ['iPhone 13'] })]
    expect(filterPublicProducts(items, 'satin rosa', '')).toHaveLength(1)
    expect(filterPublicProducts(items, 'iphone', '')).toHaveLength(1)
    expect(filterPublicProducts(items, '', 'Fundas')).toHaveLength(1)
    expect(filterPublicProducts(items, 'no existe', '')).toHaveLength(0)
  })
})

describe('disponibilidad y etiquetas', () => {
  it('no revela el número exacto', () => {
    expect(availabilityLabel({ availability: 'low' })).toBe('Últimas piezas')
    expect(availabilityLabel({ availability: 'ok' })).toBe('Disponible')
  })

  it('talla · color, y vacío sin variante real', () => {
    expect(publicVariantLabel('M', 'ROSA')).toBe('M · ROSA')
    expect(publicVariantLabel('', 'ROSA')).toBe('ROSA')
    expect(publicVariantLabel('', '')).toBe('')
  })
})

describe('carrito del visitante', () => {
  it('agrega con tope de existencias y fusiona repetidas', () => {
    const base = { variantId: 'v1', productId: 'p1', productName: 'Blusa', size: 'M', color: 'ROSA', price: 299, maxQty: 2, imageUrl: '', isPreorder: false }
    let lines = addShopLine([], base)
    lines = addShopLine(lines, base)
    lines = addShopLine(lines, base)
    expect(lines).toHaveLength(1)
    expect(lines[0].qty).toBe(2)
    expect(cartCount(lines)).toBe(2)
    expect(cartTotal(lines)).toBe(598)
  })

  it('cambiar cantidad respeta el tope y 0 quita la línea', () => {
    expect(setShopLineQty([line()], 'v1', 99)[0].qty).toBe(2)
    expect(setShopLineQty([line()], 'v1', 0)).toHaveLength(0)
  })

  it('al recargar, quita lo que ya no se vende y ajusta precio y tope', () => {
    const lines = [line({ qty: 2 }), line({ variantId: 'v9', productName: 'Viejo' })]
    const out = reconcileShopCart(lines, [product({
      variants: [{ id: 'v1', size: 'M', color: 'ROSA', price: 279, availability: 'low', max_qty: 1 }],
    })])
    expect(out).toHaveLength(1)
    expect(out[0].price).toBe(279)
    expect(out[0].qty).toBe(1)
  })

  it('persiste por negocio y se borra al vaciar', () => {
    store.clear()
    writeShopCart('modas-sophie', [line()])
    expect(readShopCart('modas-sophie')).toHaveLength(1)
    expect(readShopCart('sophie-phone')).toHaveLength(0)
    writeShopCart('modas-sophie', [])
    expect(readShopCart('modas-sophie')).toHaveLength(0)
  })
})

describe('pedido por WhatsApp', () => {
  beforeEach(() => store.clear())

  it('folio con prefijo del negocio y 6 caracteres sin confusión', () => {
    expect(orderFolio('modas-sophie', () => 0)).toBe('MS-AAAAAA')
    expect(orderFolio('sophie-phone', () => 0.999)).toMatch(/^SP-[A-HJ-NP-Z2-9]{6}$/)
    expect(orderFolio('sophie-accesorios', () => 0)).toBe('SA-AAAAAA')
    expect(orderFolio('otro', () => 0)).toBe('PD-AAAAAA')
  })

  it('mensaje con folio, líneas, total y nombre opcional', () => {
    const msg = whatsappOrderMessage({
      businessName: 'MODAS SOPHIE', folio: 'MS-ABC234',
      lines: [line({ qty: 2 }), line({ variantId: 'v2', productName: 'Falda', size: '', color: '', price: 450, qty: 1, maxQty: 5 })],
      customerName: 'Ana',
    })
    expect(msg).toContain('Hola, MODAS SOPHIE')
    expect(msg).toContain('folio MS-ABC234')
    expect(msg).toContain('• Blusa de satín (M · ROSA) x2 — $598.00')
    expect(msg).toContain('• Falda x1 — $450.00')
    expect(msg).toContain('Total: $1,048.00')
    expect(msg).toContain('Mi nombre es Ana.')
    expect(msg).toContain('entrega y el pago')
  })

  it('enlace wa.me al número de ventas, con el mensaje codificado', () => {
    const url = whatsappUrl('Hola, quiero 1 blusa')
    expect(url.startsWith('https://wa.me/527717553967?text=')).toBe(true)
    expect(url).toContain(encodeURIComponent('Hola, quiero 1 blusa'))
  })

  it('enlace de la tienda para compartir', () => {
    expect(shopUrl('sophie-phone', 'https://modas-sophie-pos.pages.dev'))
      .toBe('https://modas-sophie-pos.pages.dev/tienda/sophie-phone')
  })
})
