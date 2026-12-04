import { describe, expect, it } from 'vitest'
import { filterVariantRows, groupVariantRows, manualToCard, variantDetail, variantToCard, type VariantLike } from './priceCards'

const row = (over: Partial<VariantLike> = {}): VariantLike => ({
  id: 'v1', product_id: 'p1', productName: 'BLUSA PRUEBA', sku: 'BLUSAPRU-CH-ROSA',
  size: 'CH', color: 'Rosa', sale_price: 250, haystack: 'blusa prueba blusapru-ch-rosa ch rosa blusas', ...over,
})

describe('variantDetail', () => {
  it('une talla y color', () => { expect(variantDetail('CH', 'Rosa')).toBe('CH · Rosa') })
  it('solo talla o solo color', () => {
    expect(variantDetail('CH', '')).toBe('CH')
    expect(variantDetail('', 'Rosa')).toBe('Rosa')
    expect(variantDetail(null, undefined)).toBe('')
  })
  it('ignora espacios', () => { expect(variantDetail('  CH  ', '  ')).toBe('CH') })
})

describe('variantToCard', () => {
  it('arma la cartulina con nombre, código, detalle y precio', () => {
    expect(variantToCard(row())).toEqual({ id: 'v1', name: 'BLUSA PRUEBA', code: 'BLUSAPRU-CH-ROSA', detail: 'CH · Rosa', price: 250 })
  })
  it('sin talla ni color deja el detalle vacío', () => {
    expect(variantToCard(row({ size: '', color: '' })).detail).toBe('')
  })
})

describe('manualToCard', () => {
  it('acepta nombre y precio y recorta espacios', () => {
    const c = manualToCard({ name: '  Vestido  ', code: ' VES-01 ', detail: ' M · Azul ', price: 399 })
    expect(c).toMatchObject({ name: 'Vestido', code: 'VES-01', detail: 'M · Azul', price: 399, manual: true })
    expect(c?.id).toMatch(/^manual-/)
  })
  it('rechaza sin nombre o con precio inválido', () => {
    expect(manualToCard({ name: '  ', code: '', detail: '', price: 100 })).toBeNull()
    expect(manualToCard({ name: 'Vestido', code: '', detail: '', price: 0 })).toBeNull()
    expect(manualToCard({ name: 'Vestido', code: '', detail: '', price: NaN })).toBeNull()
    expect(manualToCard({ name: 'Vestido', code: '', detail: '', price: -5 })).toBeNull()
  })
  it('cada cartulina manual tiene id distinto', () => {
    const a = manualToCard({ name: 'A', code: '', detail: '', price: 10 })
    const b = manualToCard({ name: 'B', code: '', detail: '', price: 20 })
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
