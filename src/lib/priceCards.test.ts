import { describe, expect, it } from 'vitest'
import { cardPriceLabel, cardSkuLabel, filterVariantRows, groupVariantRows, manualToCard, productToCard, type VariantGroup, type VariantLike } from './priceCards'

const row = (over: Partial<VariantLike> = {}): VariantLike => ({
  id: 'v1', product_id: 'p1', productName: 'BLUSA PRUEBA', sku: 'BLUSAPRU-CH-ROSA',
  size: 'CH', color: 'Rosa', sale_price: 250, haystack: 'blusa prueba blusapru-ch-rosa ch rosa blusas', ...over,
})

describe('productToCard', () => {
  it('una sola cartulina por modelo con el precio único y sus códigos', () => {
    const g: VariantGroup<VariantLike> = {
      productId: 'p1', productName: 'BLUSA PRUEBA',
      variants: [row(), row({ id: 'v2', sku: 'BLUSAPRU-M-AZUL', size: 'M', color: 'Azul' })],
    }
    expect(productToCard(g)).toEqual({ id: 'p1', name: 'BLUSA PRUEBA', minPrice: 250, maxPrice: 250, skus: ['BLUSAPRU-CH-ROSA', 'BLUSAPRU-M-AZUL'] })
  })
  it('si los precios de las variantes difieren, guarda el rango', () => {
    const g: VariantGroup<VariantLike> = {
      productId: 'p1', productName: 'BLUSA PRUEBA',
      variants: [row({ sale_price: 180 }), row({ id: 'v2', sale_price: 250 }), row({ id: 'v3', sale_price: 200 })],
    }
    expect(productToCard(g)).toEqual({ id: 'p1', name: 'BLUSA PRUEBA', minPrice: 180, maxPrice: 250, skus: ['BLUSAPRU-CH-ROSA'] })
  })
  it('sin variantes el precio es 0 y no hay códigos', () => {
    expect(productToCard({ productId: 'p1', productName: 'X', variants: [] }))
      .toEqual({ id: 'p1', name: 'X', minPrice: 0, maxPrice: 0, skus: [] })
  })
  it('códigos repetidos o vacíos se guardan una sola vez o se ignoran', () => {
    const g: VariantGroup<VariantLike> = {
      productId: 'p1', productName: 'BLUSA PRUEBA',
      variants: [
        row({ sku: 'BLUSAPRU-CH-ROSA' }),
        row({ id: 'v2', sku: ' BLUSAPRU-CH-ROSA ' }),
        row({ id: 'v3', sku: '' }),
        row({ id: 'v4', sku: 'BLUSAPRU-G-NEGR' }),
      ],
    }
    expect(productToCard(g).skus).toEqual(['BLUSAPRU-CH-ROSA', 'BLUSAPRU-G-NEGR'])
  })
  it('sin códigos en ninguna variante, skus queda vacío', () => {
    const g: VariantGroup<VariantLike> = {
      productId: 'p1', productName: 'X',
      variants: [row({ sku: '' }), row({ id: 'v2', sku: '   ' })],
    }
    expect(productToCard(g).skus).toEqual([])
  })
})

describe('cardSkuLabel', () => {
  it('sin códigos no hay renglón', () => { expect(cardSkuLabel([])).toBeNull() })
  it('un solo código', () => { expect(cardSkuLabel(['BLUSAPRU-CH-ROSA'])).toBe('Código: BLUSAPRU-CH-ROSA') })
  it('varios códigos en el mismo renglón', () => {
    expect(cardSkuLabel(['BLUSAPRU-CH-ROSA', 'BLUSAPRU-M-AZUL'])).toBe('Código: BLUSAPRU-CH-ROSA · BLUSAPRU-M-AZUL')
  })
})

describe('cardPriceLabel', () => {
  it('precio único', () => { expect(cardPriceLabel({ minPrice: 250, maxPrice: 250 })).toBe('$250.00') })
  it('rango entre el menor y el mayor', () => {
    expect(cardPriceLabel({ minPrice: 180, maxPrice: 250 })).toBe('$180.00 – $250.00')
  })
})

describe('manualToCard', () => {
  it('acepta solo nombre y precio y recorta espacios', () => {
    const c = manualToCard({ name: '  Vestido  ', price: 399 })
    expect(c).toMatchObject({ name: 'Vestido', minPrice: 399, maxPrice: 399, skus: [], manual: true })
    expect(c?.id).toMatch(/^manual-/)
  })
  it('guarda el código opcional recortado', () => {
    const c = manualToCard({ name: 'Vestido', price: 399, code: '  VEST-001 ' })
    expect(c).toMatchObject({ skus: ['VEST-001'] })
  })
  it('código en blanco queda como sin código', () => {
    expect(manualToCard({ name: 'Vestido', price: 399, code: '   ' })?.skus).toEqual([])
  })
  it('rechaza sin nombre o con precio inválido', () => {
    expect(manualToCard({ name: '  ', price: 100 })).toBeNull()
    expect(manualToCard({ name: 'Vestido', price: 0 })).toBeNull()
    expect(manualToCard({ name: 'Vestido', price: NaN })).toBeNull()
    expect(manualToCard({ name: 'Vestido', price: -5 })).toBeNull()
  })
  it('cada cartulina manual tiene id distinto', () => {
    const a = manualToCard({ name: 'A', price: 10 })
    const b = manualToCard({ name: 'B', price: 20 })
    expect(a?.id).not.toBe(b?.id)
  })
})

describe('filterVariantRows', () => {
  const rows = [
    row(),
    row({ id: 'v2', product_id: 'p2', productName: 'PANTALÓN MEZCLILLA', sku: 'PANT-M-AZUL', size: 'M', color: 'Azul', haystack: 'pantalon mezclilla pant-m-azul m azul pantalones' }),
    row({ id: 'v3', product_id: 'p1', productName: 'BLUSA PRUEBA', sku: 'BLUSAPRU-M-AZUL', size: 'M', color: 'Azul', haystack: 'blusa prueba blusapru-m-azul m azul blusas' }),
  ]
  it('sin búsqueda devuelve todo', () => { expect(filterVariantRows(rows, '')).toHaveLength(3) })
  it('ignora acentos y mayúsculas', () => {
    expect(filterVariantRows(rows, 'PANTALON')).toHaveLength(1)
    expect(filterVariantRows(rows, 'blusa')).toHaveLength(2)
  })
  it('busca por SKU', () => { expect(filterVariantRows(rows, 'blusapru-m')).toHaveLength(1) })
  it('sin coincidencias devuelve vacío', () => { expect(filterVariantRows(rows, 'zapatos')).toHaveLength(0) })
})

describe('groupVariantRows', () => {
  it('agrupa por producto conservando el orden', () => {
    const rows = [
      row({ id: 'v1' }),
      row({ id: 'v2', product_id: 'p2', productName: 'PANTALÓN', sku: 'PANT-1', haystack: 'pantalon' }),
      row({ id: 'v3', product_id: 'p1', sku: 'BLUSAPRU-M-AZUL', haystack: 'blusa' }),
    ]
    const groups = groupVariantRows(rows)
    expect(groups).toHaveLength(2)
    expect(groups[0]).toMatchObject({ productId: 'p1', productName: 'BLUSA PRUEBA' })
    expect(groups[0].variants.map((v) => v.id)).toEqual(['v1', 'v3'])
    expect(groups[1].variants.map((v) => v.id)).toEqual(['v2'])
  })
  it('lista vacía, grupos vacíos', () => { expect(groupVariantRows([])).toEqual([]) })
})
