import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { isTechTheme } from '../lib/theme'

// El lector con cámara se carga aparte, solo al abrirlo (y solo existe en
// SOPHIE PHONE: en Modas Sophie los campos SKU quedan como siempre).
const BarcodeScanner = lazy(() => import('../ui/BarcodeScanner'))
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { bustCatalogCache } from '../lib/catalogCache'
import { errText } from '../lib/errors'
import { money, parseMoney } from '../lib/money'
import { Button, Field, Icon, Modal, PickerField, SwitchToggle, useUi } from '../ui/ui'
import { shopUrl } from '../lib/publicCatalog'
import {
  preorderFormError, toDatetimeLocalValue, type SaleMode,
} from '../lib/preorder'
import { runOp } from '../lib/run'
import { MoveModal, type Row as StockRow } from './Inventory'

interface Cat { id: string; name: string; is_active: boolean }
interface Prod { id: string; name: string; brand: string; category_id: string | null; compatible_models: string[]; description: string; is_active: boolean; online_published: boolean; online_featured: boolean; online_price: number | null; image_url: string; sale_mode: SaleMode; preorder_goal: number | null; preorder_closes_at: string | null }
interface Var { id: string; product_id: string; sku: string | null; size: string; color: string; sale_price: number; min_stock: number; is_active: boolean }
interface VRow { sku: string; size: string; color: string; price: string; cost: string; min: string; qty: string }

const NEW_CAT = '__new'
const saveError = (e: unknown) =>
  e instanceof Error && /duplicate key|already exists/i.test(e.message) ? 'Ese SKU o nombre ya existe en este negocio' : errText(e)
/** Si la migración 0006 aún no se aplicó en Supabase, el servidor no conoce la función de borrado: avisar con el paso a seguir. */
const MIGRATION_MSG = 'Falta aplicar la actualización de la base de datos: en Supabase abre el Editor SQL, pega el archivo supabase/migrations/0006_delete_product_category.sql y ejecútalo, luego vuelve a intentar.'
const deleteError = (e: unknown) => {
  const m = e && typeof e === 'object' && 'message' in e ? String((e as { message: unknown }).message) : ''
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : ''
  return code === 'PGRST202' || /could not find the function/i.test(m) ? MIGRATION_MSG : errText(e)
}
const varLabel = (v: Var) => [v.size, v.color].filter(Boolean).join(' · ') || 'Única'
// El SKU lo escribe el dueño, nunca se genera solo: no hay autoSku. La
// variante se distingue por su nombre (talla · color); el SKU es solo el
// código que el dueño le pone a cada variante.

/** Tallas frecuentes para el modo "Varias a la vez" (chips táctiles, sin escribir comas). */
/** Tallas fijas, en mayúsculas y en el orden que eligió César: UNITALLA primero, luego las simples y luego las combinadas. */
const SIZE_CHIPS = ['UNITALLA', 'XS', 'S', 'M', 'L', 'XL', 'S/M', 'M/L', 'L/XL', 'XL/XXL']
/** Colores base: solo el nombre, en mayúsculas. El hex solo alimenta el
    punto de la fila de variante; los chips no llevan punto, porque hay tonos
    (verde militar, chocolate, gris oxford) que un punto no identifica. */
const COLOR_OPTIONS = [
  { name: 'NEGRO', hex: '#1F1F1F' },
  { name: 'BLANCO', hex: '#FFFFFF' },
  { name: 'BEIGE', hex: '#D9C7A7' },
  { name: 'ROJO', hex: '#D92B2B' },
  { name: 'ROSA', hex: '#F472B6' },
  { name: 'AZUL', hex: '#2563EB' },
  { name: 'VERDE', hex: '#16A34A' },
  { name: 'CAFÉ', hex: '#7C4A21' },
]
/** Hex del color por nombre (insensible a mayúsculas); undefined si es un tono personalizado. */
const colorHex = (name: string) => COLOR_OPTIONS.find((c) => c.name.toLowerCase() === name.trim().toLowerCase())?.hex

/** Convierte las filas escritas por el usuario en lo que espera el servidor, o devuelve un mensaje de error. */
function buildVariants(rows: VRow[]): { variants: Record<string, unknown>[] } | { error: string } {
  if (rows.length === 0) return { error: 'Agrega al menos una variante (aunque sea una sola, sin talla ni color)' }
  const seen = new Set<string>()
  const variants: Record<string, unknown>[] = []
  for (const [i, r] of rows.entries()) {
    const n = rows.length === 1 ? 'el producto' : `la variante ${i + 1}`
    const sku = r.sku.trim()
    const price = parseMoney(r.price)
    const cost = r.cost.trim() === '' ? null : parseMoney(r.cost)
    const min = Number(r.min === '' ? '0' : r.min)
    const qty = Number(r.qty === '' ? '0' : r.qty)
    // El SKU es opcional: vacío se guarda como NULL (sin código). Solo se
    // revisa que no se repita cuando sí trae código.
    if (sku && seen.has(sku.toLowerCase())) return { error: `El SKU ${sku} está repetido en el formulario` }
    if (sku) seen.add(sku.toLowerCase())
    if (Number.isNaN(price)) return { error: `Escribe el costo de venta de ${n}` }
    if (cost !== null && Number.isNaN(cost)) return { error: `El costo de compra de ${n} no es válido` }
    if (!Number.isInteger(min) || min < 0) return { error: `El stock mínimo de ${n} debe ser un número entero` }
    if (!Number.isInteger(qty) || qty < 0) return { error: `El stock de ${n} debe ser un número entero (0 o más)` }
    variants.push({ sku: sku || null, size: r.size.trim(), color: r.color.trim(), sale_price: price, cost, min_stock: min, quantity: qty })
  }
  return { variants }
}

/**
 * Campo SKU con botón de escaneo con cámara (solo SOPHIE PHONE, vía
 * scanEnabled). Al leer un código se rellena el campo y el lector se cierra.
 * Sin scanEnabled es el campo de siempre, sin botón ni rastro.
 */
function SkuField({ label, hint, value, onChange, scanEnabled, placeholder = 'Opcional', ariaLabel, compact }: {
  label?: string; hint?: string; value: string; onChange: (v: string) => void
  scanEnabled: boolean; placeholder?: string; ariaLabel?: string; compact?: boolean
}) {
  const [scanning, setScanning] = useState(false)
  const row = (
    <div className="sku-field-row">
      <input className={compact ? 'var-sku-input' : undefined} maxLength={60} placeholder={placeholder}
        aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} />
      {scanEnabled && (
        <button type="button" className={compact ? 'sku-scan-btn sm' : 'sku-scan-btn'}
          aria-label="Escanear código de barras con la cámara"
          onClick={(e) => { e.preventDefault(); setScanning(true) }}>
          <Icon name="barcode" size={compact ? 20 : 22} />
        </button>
      )}
      {scanning && scanEnabled && (
        <Suspense fallback={null}>
          <BarcodeScanner title="Escanear código" hint="Apunta la cámara al código de barras del artículo"
            onScan={(code) => { onChange(code.slice(0, 60)); setScanning(false) }}
            onClose={() => setScanning(false)} />
        </Suspense>
      )}
    </div>
  )
  return label ? <Field label={label} hint={hint}>{row}</Field> : row
}

export default function Catalog() {
  const { business, branch } = useAuth()
  const { err, ok } = useUi()
  const [cats, setCats] = useState<Cat[]>([])
  const [prods, setProds] = useState<Prod[]>([])
  const [vars, setVars] = useState<Var[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [stock, setStock] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [searchScanning, setSearchScanning] = useState(false)
  const [inactive, setInactive] = useState(false)
  // Al llegar desde Inicio (tarjeta "Por reponer" o "Ver inventario") el filtro
  // de stock bajo ya viene activo en el estado de navegación.
  const locState = useLocation().state as { lowOnly?: boolean } | null
  const [lowOnly, setLowOnly] = useState(!!locState?.lowOnly)
  const [outOnly, setOutOnly] = useState(false)
  const [catFilter, setCatFilter] = useState('')
  const [catPickOpen, setCatPickOpen] = useState(false)
  const [moving, setMoving] = useState<StockRow | null>(null)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [catsOpen, setCatsOpen] = useState(false)

  const load = useCallback(async () => {
    if (!business) return
    try {
      const [c, p, v, k, s] = await Promise.all([
        fetchAll<Cat>((a, b) => supabase.from('categories').select('id,name,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Prod>((a, b) => supabase.from('products').select('id,name,brand,category_id,compatible_models,description,is_active,online_published,online_featured,online_price,image_url,sale_mode,preorder_goal,preorder_closes_at').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Var>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,sale_price,min_stock,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
        fetchAll<{ variant_id: string; cost_price: number }>((a, b) => supabase.from('variant_costs').select('variant_id,cost_price').eq('business_id', business.id).order('variant_id').range(a, b)),
        branch ? fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b)) : Promise.resolve([]),
      ])
      setCats(c); setProds(p.map((x) => ({ ...x, online_price: x.online_price === null ? null : Number(x.online_price) })))
      setVars(v.map((x) => ({ ...x, sale_price: Number(x.sale_price) })))
      setCosts(Object.fromEntries(k.map((x) => [x.variant_id, Number(x.cost_price)])))
      setStock(Object.fromEntries(s.map((x) => [x.variant_id, x.quantity])))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [business, branch, err])
  useEffect(() => { void load() }, [load])

  const totalOf = useCallback((pid: string) => vars.filter((v) => v.product_id === pid && v.is_active).reduce((s, v) => s + (stock[v.id] ?? 0), 0), [vars, stock])
  const isLow = useCallback((pid: string) => vars.some((v) => v.product_id === pid && v.is_active && (stock[v.id] ?? 0) <= v.min_stock), [vars, stock])

  const shown = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean)
    return prods.filter((p) => {
      if (!inactive && !p.is_active) return false
      if (lowOnly && !isLow(p.id)) return false
      if (outOnly && totalOf(p.id) !== 0) return false
      if (catFilter && p.category_id !== catFilter) return false
      if (terms.length === 0) return true
      const text = norm(`${p.name} ${p.brand} ${p.compatible_models.join(' ')} ${vars.filter((v) => v.product_id === p.id).map((v) => `${v.sku ?? ''} ${v.size} ${v.color}`).join(' ')}`)
      return terms.every((t) => text.includes(t))
    })
  }, [prods, vars, q, inactive, lowOnly, outOnly, catFilter, isLow, totalOf])

  // Contadores de los chips: sobre todos los productos, antes de buscar o filtrar.
  const lowCount = useMemo(() => prods.filter((p) => isLow(p.id)).length, [prods, isLow])
  const outCount = useMemo(() => prods.filter((p) => totalOf(p.id) === 0).length, [prods, totalOf])
  // Productos asignados por categoría (para el modal de Categorías).
  const catCounts = useMemo(() => {
    const m: Record<string, number> = {}
    prods.forEach((p) => { if (p.category_id) m[p.category_id] = (m[p.category_id] ?? 0) + 1 })
    return m
  }, [prods])
  const hasFilter = q.trim() !== '' || lowOnly || outOnly || catFilter !== ''
  const clearFilters = () => { setQ(''); setLowOnly(false); setOutOnly(false); setCatFilter('') }
  const emptyMsg = outOnly
    ? 'No hay productos agotados. Todo el inventario está al día.'
    : lowOnly
      ? 'No hay productos con stock bajo.'
      : q.trim() !== ''
        ? `Sin resultados para «${q.trim()}».`
        : catFilter !== ''
          ? 'Sin productos en esta categoría.'
          : 'No hay productos activos. Activa «Ver inactivos» para verlos.'
  // + Resurtir: con una sola variante activa abre el movimiento directo;
  // con varias o ninguna, abre el modal del producto para elegir la variante.
  const handleResurtir = (p: Prod, pv: Var[]) => {
    if (pv.length === 1) {
      const v = pv[0]
      setMoving({ id: v.id, productId: v.product_id, name: p.name, detail: varLabel(v), sku: v.sku, stock: stock[v.id] ?? 0, min: v.min_stock, price: v.sale_price, active: v.is_active })
    } else {
      setEditing(p.id)
    }
  }

  const copyShopLink = async () => {
    if (!business) return
    const url = shopUrl(business.slug, window.location.origin)
    try {
      await navigator.clipboard.writeText(url)
      ok('Link de la tienda copiado, listo para compartir')
    } catch { err(`No se pudo copiar. El link de tu tienda es ${url}`) }
  }

  if (!business) return null
  return (
    <div className="stack-lg">
      <div className="row between">
        <div className="row catalog-head-left">
          <h1>Productos e inventario</h1>
        </div>
        <div className="row catalog-actions">
          <Link className="btn btn-ghost" to="/inventario">Inventario</Link>
          <Button variant="ghost" onClick={() => setCatsOpen(true)}>Categorías</Button>
          <Button onClick={() => setEditing('new')}>Nuevo producto</Button>
        </div>
      </div>
      <div className="catalog-shop-actions">
        <a className="btn btn-ghost btn-sm" href={`/tienda/${business.slug}`} target="_blank" rel="noreferrer">
          <Icon name="store" size={17} /> Ver tienda en línea
        </a>
        <Button variant="ghost" className="btn-sm" onClick={() => void copyShopLink()}>Copiar link de la tienda</Button>
      </div>
      <div className="input-icon search-box catalog-search">
        <Icon name="search" size={19} />
        <input placeholder="Buscar producto, SKU o talla" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto por nombre, SKU o talla" />
        {q && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
        {isTechTheme(business) && (
          <button type="button" className="icon-btn" aria-label="Escanear código de barras con la cámara" onClick={() => setSearchScanning(true)}>
            <Icon name="barcode" size={19} />
          </button>
        )}
      </div>
      {searchScanning && isTechTheme(business) && (
        <Suspense fallback={null}>
          <BarcodeScanner title="Escanear código" hint="Apunta la cámara al código de barras del artículo"
            onScan={(code) => { setQ(code); setSearchScanning(false) }}
            onClose={() => setSearchScanning(false)} />
        </Suspense>
      )}
      <div className="cat-chips">
        <button type="button" className={!lowOnly && !outOnly ? 'cat-chip on' : 'cat-chip'} onClick={() => { setLowOnly(false); setOutOnly(false) }}>Todos</button>
        <button type="button" className={lowOnly ? 'cat-chip on' : 'cat-chip'} onClick={() => { setLowOnly(!lowOnly); setOutOnly(false) }}><span className="chip-dot amber" aria-hidden="true" />Stock bajo <span className="chip-count">{lowCount}</span></button>
        <button type="button" className={outOnly ? 'cat-chip on' : 'cat-chip'} onClick={() => { setOutOnly(!outOnly); setLowOnly(false) }}><span className="chip-dot red" aria-hidden="true" />Agotados <span className="chip-count">{outCount}</span></button>
        <button type="button" className={catFilter ? 'cat-chip on' : 'cat-chip'} onClick={() => setCatPickOpen(true)}>{catFilter ? (cats.find((c) => c.id === catFilter)?.name ?? 'Categoría') : 'Categoría ▾'}</button>
        <button type="button" className={inactive ? 'cat-chip on' : 'cat-chip'} onClick={() => setInactive(!inactive)}>Ver inactivos</button>
      </div>
      {loading ? (
        <div className="grid" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card catalog-card-skel">
              <span className="skel skel-a" />
              <span className="skel skel-b" />
              <span className="skel skel-c" />
            </div>
          ))}
        </div>
      ) : shown.length === 0 ? (
        <div className="card empty-state">
          {prods.length === 0 ? (
            <><span className="empty-icon"><Icon name="tag" size={22} /></span>
            <p>Aún no hay productos. Crea el primero con “Nuevo producto”: ahí mismo pones categoría, precios, stock y, si hace falta, variantes.</p></>
          ) : (
            <>
              <span className="empty-icon"><Icon name="check" size={22} /></span>
              <p>{emptyMsg}</p>
              {hasFilter && <Button variant="ghost" onClick={clearFilters}>Limpiar filtros</Button>}
            </>
          )}
        </div>
      ) : (
        <div className="grid">
          {shown.map((p) => {
            const pv = vars.filter((v) => v.product_id === p.id && v.is_active)
            const prices = pv.map((v) => v.sale_price)
            const total = totalOf(p.id)
            const low = isLow(p.id)
            const catName = cats.find((c) => c.id === p.category_id)?.name
            const single = pv.length === 1 && !pv[0].size && !pv[0].color
            return (
              <div key={p.id} className="card catalog-card" role="button" tabIndex={0} onClick={() => setEditing(p.id)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setEditing(p.id) } }}>
                <div className="prod-top">
                  <div className="prod-title">
                    <strong>{p.name}{!p.is_active && ' · Inactivo'}</strong>
                    {p.online_published && <span className="online-badge">En línea</span>}
                    {p.sale_mode === 'preventa' && <span className="online-badge preorder-badge">Preventa</span>}
                    {catName && <span className="prod-cat">{catName}</span>}
                  </div>
                  {prices.length > 0 && (
                    <span className="prod-price">{money(Math.min(...prices))}{Math.min(...prices) !== Math.max(...prices) ? ` – ${money(Math.max(...prices))}` : ''}</span>
                  )}
                </div>
                {pv.length === 0 ? (
                  <span className="prod-note">Sin variantes</span>
                ) : single ? (
                  <span className="prod-note">{pv[0].sku}</span>
                ) : (
                  <div className="var-chips">
                    {pv.slice(0, 4).map((v) => {
                      const qty = stock[v.id] ?? 0
                      return (
                        <span key={v.id} className={qty === 0 ? 'var-chip out' : 'var-chip'}>
                          <span className="var-dot" style={{ background: colorHex(v.color) ?? '#8A8F98' }} aria-hidden="true" />
                          {varLabel(v)} ({qty})
                        </span>
                      )
                    })}
                    {pv.length > 4 && <span className="var-chip more">+{pv.length - 4} más</span>}
                  </div>
                )}
                <div className="prod-foot">
                  <span className={`stock-total ${total === 0 ? 'err' : low ? 'warn' : 'ok'}`}>Total: {total} {total === 1 ? 'pza' : 'pzas'}</span>
                  {branch && <button type="button" className="btn-soft" onClick={(e) => { e.stopPropagation(); handleResurtir(p, pv) }}>+ Resurtir</button>}
                </div>
              </div>
            )
          })}
        </div>
      )}
      {editing && (
        <ProductModal id={editing === 'new' ? null : editing} cats={cats} prods={prods} vars={vars} costs={costs} stock={stock} businessId={business.id}
          scanEnabled={isTechTheme(business)} onClose={() => setEditing(null)} reload={load} />
      )}
      {catsOpen && <CategoriesModal cats={cats} counts={catCounts} businessId={business.id} onClose={() => setCatsOpen(false)} reload={load} />}
      {catPickOpen && (
        <Modal title="Categoría" onClose={() => setCatPickOpen(false)}>
          <div className="stack">
            <button type="button" className={catFilter === '' ? 'pick pick-on' : 'pick'} onClick={() => { setCatFilter(''); setCatPickOpen(false) }}>
              <span>Todas las categorías</span>
              {catFilter === '' && <Icon name="check" size={18} />}
            </button>
            {cats.map((c) => (
              <button key={c.id} type="button" className={catFilter === c.id ? 'pick pick-on' : 'pick'} onClick={() => { setCatFilter(c.id); setCatPickOpen(false) }}>
                <span>{c.name}</span>
                {catFilter === c.id && <Icon name="check" size={18} />}
              </button>
            ))}
          </div>
        </Modal>
      )}
      {moving && <MoveModal row={moving} onClose={() => setMoving(null)} reload={load} />}
    </div>
  )
}

/** Ventana de variantes del producto: crear varias de golpe con chips (tallas × colores)
    o una por una, con la lista en filas compactas y Guardar fijo abajo. */
function VariantsScreen({ rows, setRows, productName, branchName, defaults, doneLabel, busy, scanEnabled, onDone, onClose }: {
  rows: VRow[]; setRows: (r: VRow[]) => void; productName: string; branchName: string | null
  defaults: { price: string; cost: string; min: string }; doneLabel: string; busy?: boolean; scanEnabled: boolean; onDone: () => void; onClose: () => void
}) {
  const { err } = useUi()
  // Modo "Una por una": formulario sencillo de una variante.
  const [size, setSize] = useState('')
  const [color, setColor] = useState('')
  const [sku, setSku] = useState('')
  const [price, setPrice] = useState('')
  const [cost, setCost] = useState('')
  const [qty, setQty] = useState('')
  const [min, setMin] = useState('')
  const [editIndex, setEditIndex] = useState<number | null>(null)
  // Modo "Varias a la vez": tallas y colores elegidos con chips.
  const [mode, setMode] = useState<'bulk' | 'single'>('bulk')
  const [selSizes, setSelSizes] = useState<string[]>([])
  const [selColors, setSelColors] = useState<string[]>([])
  const [customSizes, setCustomSizes] = useState<string[]>([])
  const [customColors, setCustomColors] = useState<string[]>([])
  const [otherSizeOpen, setOtherSizeOpen] = useState(false)
  const [otherSize, setOtherSize] = useState('')
  const [otherColor, setOtherColor] = useState('')
  const [basePrice, setBasePrice] = useState('')
  const [baseCost, setBaseCost] = useState('')
  const [baseQty, setBaseQty] = useState('')
  // Lista: aplicar el mismo stock a todas las variantes.
  const [applyOpen, setApplyOpen] = useState(false)
  const [applyQty, setApplyQty] = useState('')
  const same = (a: VRow, s: string, c: string) => a.size.toLowerCase() === s.toLowerCase() && a.color.toLowerCase() === c.toLowerCase()
  const reset = () => { setSize(''); setColor(''); setSku(''); setPrice(''); setCost(''); setQty(''); setMin(''); setEditIndex(null) }
  // Cambiar de pestaña cancela una edición en curso; la selección de chips se conserva.
  const switchMode = (m: 'bulk' | 'single') => { if (m !== mode) { reset(); setMode(m) } }

  const save = () => {
    if (!size.trim() && !color.trim()) return err('Escribe la talla o el color de la variante')
    if (rows.some((r, i) => i !== editIndex && same(r, size.trim(), color.trim()))) return err('Ya agregaste esa combinación de talla y color')
    const row: VRow = {
      size: size.trim(), color: color.trim(), sku: sku.trim(),
      price: price || defaults.price, cost: cost || defaults.cost, min: min || defaults.min || '0', qty,
    }
    setRows(editIndex === null ? [...rows, row] : rows.map((r, i) => (i === editIndex ? row : r)))
    reset()
  }
  const edit = (i: number) => {
    const r = rows[i]
    setSize(r.size); setColor(r.color); setSku(r.sku); setPrice(r.price); setCost(r.cost); setQty(r.qty); setMin(r.min); setEditIndex(i)
    setMode('single')
  }
  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v])
  const addOtherSize = () => {
    const v = otherSize.trim()
    if (!v) return
    const existing = [...SIZE_CHIPS, ...customSizes].find((s) => s.toLowerCase() === v.toLowerCase())
    if (!existing) setCustomSizes([...customSizes, v])
    if (!selSizes.includes(existing ?? v)) setSelSizes([...selSizes, existing ?? v])
    setOtherSize(''); setOtherSizeOpen(false)
  }
  const addOtherColor = () => {
    const v = otherColor.trim()
    if (!v) return
    const existing = [...COLOR_OPTIONS.map((c) => c.name), ...customColors].find((c) => c.toLowerCase() === v.toLowerCase())
    if (!existing) setCustomColors([...customColors, v])
    if (!selColors.includes(existing ?? v)) setSelColors([...selColors, existing ?? v])
    setOtherColor('')
  }
  // Combinaciones NUEVAS que crearía el modo "Varias a la vez": lado vacío
  // cuenta como 1, menos las que ya están en la lista.
  const bulkSizes = selSizes.length ? selSizes : ['']
  const bulkColors = selColors.length ? selColors : ['']
  let bulkCombos = 0
  for (const s of bulkSizes) for (const c of bulkColors) if (!rows.some((r) => same(r, s, c))) bulkCombos++
  const canGenerate = (selSizes.length > 0 || selColors.length > 0) && bulkCombos > 0
  const generate = () => {
    if (selSizes.length === 0 && selColors.length === 0) return err('Elige al menos una talla o un color')
    const out: VRow[] = []
    for (const s of bulkSizes) for (const c of bulkColors) {
      if (rows.some((r) => same(r, s, c)) || out.some((r) => same(r, s, c))) continue
      // Sin SKU: el dueño escribe el código de cada variante en la lista (o
      // con Editar); nunca se genera uno solo.
      out.push({ size: s, color: c, sku: '', price: basePrice || defaults.price, cost: baseCost || defaults.cost, min: defaults.min || '0', qty: baseQty })
    }
    // Solo se limpia la selección de chips: precio, costo y stock quedan para el siguiente lote.
    setRows([...rows, ...out]); setSelSizes([]); setSelColors([])
  }
  const setRowQty = (i: number, n: number) => setRows(rows.map((r, k) => (k === i ? { ...r, qty: String(Math.max(0, n)) } : r)))
  const setRowSku = (i: number, v: string) => setRows(rows.map((r, k) => (k === i ? { ...r, sku: v } : r)))
  const applyStockAll = () => {
    const n = Number.parseInt(applyQty, 10)
    if (!Number.isInteger(n) || n < 0) return err('Escribe un stock válido (0 o más)')
    setRows(rows.map((r) => ({ ...r, qty: String(n) })))
    setApplyQty(''); setApplyOpen(false)
  }

  return (
    <Modal title={`Variantes${productName ? ` · ${productName}` : ''}`} onClose={onClose}>
      <div className="stack variants-screen">
        <div className="tabs seg" role="tablist" aria-label="Modo de creación">
          <button type="button" role="tab" aria-selected={mode === 'bulk'} className={mode === 'bulk' ? 'tab on' : 'tab'} onClick={() => switchMode('bulk')}>⚡ Varias a la vez</button>
          <button type="button" role="tab" aria-selected={mode === 'single'} className={mode === 'single' ? 'tab on' : 'tab'} onClick={() => switchMode('single')}>➕ Una por una</button>
        </div>

        {mode === 'bulk' ? (
          <>
            <section className="stack">
              <span className="suggest-title">Tallas</span>
              <div className="chip-row">
                {[...SIZE_CHIPS, ...customSizes].map((s) => (
                  <button key={s} type="button" className={selSizes.includes(s) ? 'cat-chip on' : 'cat-chip'} aria-pressed={selSizes.includes(s)} onClick={() => setSelSizes(toggle(selSizes, s))}>{s}</button>
                ))}
                <button type="button" className="cat-chip" aria-expanded={otherSizeOpen} onClick={() => setOtherSizeOpen(!otherSizeOpen)}>+ Otra</button>
              </div>
              {otherSizeOpen && (
                <div className="row">
                  <input autoFocus maxLength={30} placeholder="Otra talla (ej. 2XL)" value={otherSize} onChange={(e) => setOtherSize(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOtherSize() } }} />
                  <Button variant="ghost" onClick={addOtherSize} aria-label="Agregar otra talla">+</Button>
                </div>
              )}
            </section>

            <section className="stack">
              <span className="suggest-title">Colores</span>
              <div className="chip-row">
                {COLOR_OPTIONS.map((c) => (
                  <button key={c.name} type="button" className={selColors.includes(c.name) ? 'cat-chip color-chip on' : 'cat-chip color-chip'} aria-pressed={selColors.includes(c.name)} onClick={() => setSelColors(toggle(selColors, c.name))}>
                    {c.name}
                  </button>
                ))}
                {customColors.map((c) => (
                  <button key={c} type="button" className={selColors.includes(c) ? 'cat-chip color-chip on' : 'cat-chip color-chip'} aria-pressed={selColors.includes(c)} onClick={() => setSelColors(toggle(selColors, c))}>
                    {c}
                  </button>
                ))}
              </div>
              <div className="row">
                <input maxLength={40} placeholder="Otro color..." value={otherColor} onChange={(e) => setOtherColor(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addOtherColor() } }} />
                <Button variant="ghost" onClick={addOtherColor} aria-label="Agregar otro color">+</Button>
              </div>
            </section>

            <section className="stack">
              <span className="suggest-title">Datos base</span>
              <div className="var-grid-3">
                <Field label="Precio venta"><input inputMode="decimal" placeholder="Igual al producto" value={basePrice} onChange={(e) => setBasePrice(e.target.value)} /></Field>
                <Field label="Costo"><input inputMode="decimal" placeholder="Igual al producto" value={baseCost} onChange={(e) => setBaseCost(e.target.value)} /></Field>
                <Field label="Stock inicial"><input inputMode="numeric" placeholder="0" value={baseQty} disabled={!branchName} onChange={(e) => setBaseQty(e.target.value)} /></Field>
              </div>
              <Button disabled={!canGenerate} onClick={generate}>{bulkCombos > 0 ? `Generar ${bulkCombos} ${bulkCombos === 1 ? 'combinación' : 'combinaciones'}` : 'Generar combinaciones'}</Button>
            </section>
          </>
        ) : (
          <section className="stack">
            <h3>{editIndex === null ? 'Nueva variante' : 'Editar variante'}</h3>
            <div className="row row-2">
              <Field label="Talla">
                <input maxLength={30} value={size} onChange={(e) => setSize(e.target.value)} />
                <div className="cat-chips">
                  {['XS', 'S', 'M', 'L', 'XL', 'UNITALLA'].map((s) => (
                    <button key={s} type="button" className="cat-chip sm" onClick={() => setSize(s)}>{s}</button>
                  ))}
                </div>
              </Field>
              <Field label="Color">
                <input maxLength={40} value={color} onChange={(e) => setColor(e.target.value)} />
                <div className="cat-chips">
                  {COLOR_OPTIONS.map((c) => (
                    <button key={c.name} type="button" className="cat-chip sm color-chip" onClick={() => setColor(c.name)}>
                      {c.name}
                    </button>
                  ))}
                </div>
              </Field>
            </div>
            <div className="var-grid-4">
              <Field label="Precio"><input inputMode="decimal" placeholder={defaults.price || '0.00'} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
              <Field label="Costo"><input inputMode="decimal" placeholder={defaults.cost || '0.00'} value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
              <Field label="Stock"><input inputMode="numeric" placeholder="0" value={qty} disabled={!branchName} onChange={(e) => setQty(e.target.value)} /></Field>
              <Field label="Stock mín."><input inputMode="numeric" placeholder={defaults.min || '0'} value={min} onChange={(e) => setMin(e.target.value)} /></Field>
            </div>
            <SkuField label="SKU o código de barras (opcional)" hint="Solo si quieres ponerle código; si lo dejas vacío, no lleva." value={sku} onChange={setSku} scanEnabled={scanEnabled} />
            <div className="row">
              <Button onClick={save}>{editIndex === null ? 'Agregar variante' : 'Guardar cambios'}</Button>
              {editIndex !== null && <Button variant="ghost" onClick={reset}>Cancelar</Button>}
            </div>
          </section>
        )}

        <section className="stack">
          <div className="row between">
            <h3>Variantes listas ({rows.length})</h3>
            {rows.length > 0 && <button type="button" className="link" onClick={() => setApplyOpen(!applyOpen)}>Aplicar stock a todas</button>}
          </div>
          {applyOpen && (
            <div className="row">
              <input inputMode="numeric" placeholder="Ej. 2" value={applyQty} onChange={(e) => setApplyQty(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); applyStockAll() } }} aria-label="Stock para todas las variantes" />
              <Button onClick={applyStockAll}>Aplicar</Button>
            </div>
          )}
          {rows.length === 0 && <p className="muted">Todavía no hay variantes.</p>}
          {rows.map((r, i) => {
            const label = [r.size, r.color].filter(Boolean).join(' · ') || 'Única'
            const qtyNum = Number.parseInt(r.qty || '0', 10) || 0
            return (
              <div key={i} className="var-row">
                <span className="var-dot" style={{ background: colorHex(r.color) ?? '#8A8F98' }} aria-hidden="true" />
                <div className="var-main">
                  <strong>{label}</strong>
                  <small className="var-sub">{money(parseMoney(r.price || defaults.price) || 0)}</small>
                  <SkuField compact placeholder="SKU (opcional)" ariaLabel={`SKU de ${label}`} value={r.sku} onChange={(v) => setRowSku(i, v)} scanEnabled={scanEnabled} />
                </div>
                <div className="var-actions">
                  <div className="stepper sm">
                    <button type="button" aria-label={`Quitar una pieza de ${label}`} disabled={qtyNum <= 0} onClick={() => setRowQty(i, qtyNum - 1)}>−</button>
                    <span className="var-qty">{qtyNum}</span>
                    <button type="button" aria-label={`Agregar una pieza de ${label}`} onClick={() => setRowQty(i, qtyNum + 1)}>+</button>
                  </div>
                  <button type="button" className="icon-btn" aria-label={`Editar variante ${label}`} onClick={() => edit(i)}><Icon name="edit" size={17} /></button>
                  <button type="button" className="icon-btn var-del" aria-label={`Quitar variante ${label}`} onClick={() => setRows(rows.filter((_, k) => k !== i))}><Icon name="trash" size={17} /></button>
                </div>
              </div>
            )
          })}
        </section>
      </div>
      <div className="modal-foot variants-foot">
        <Button onClick={onDone} busy={busy}>{doneLabel}</Button>
      </div>
    </Modal>
  )
}

function ProductModal({ id, cats, prods, vars, costs, stock, businessId, scanEnabled, onClose, reload }: {
  id: string | null; cats: Cat[]; prods: Prod[]; vars: Var[]; costs: Record<string, number>; stock: Record<string, number>
  businessId: string; scanEnabled: boolean; onClose: () => void; reload: () => Promise<void>
}) {
  const { branch, business } = useAuth()
  const { err, ok, confirm } = useUi()
  const currentId = id
  const product = prods.find((p) => p.id === currentId) ?? null
  const [name, setName] = useState(product?.name ?? '')
  const [brand, setBrand] = useState(product?.brand ?? '')
  const [categoryId, setCategoryId] = useState(product?.category_id ?? '')
  const [newCat, setNewCat] = useState('')
  const [models, setModels] = useState(product?.compatible_models.join(', ') ?? '')
  const [description, setDescription] = useState(product?.description ?? '')
  const [active, setActive] = useState(product?.is_active ?? true)
  const [more, setMore] = useState(false)
  // Venta en línea (fase 1): publicar, destacado, precio en línea opcional
  // y foto. La foto elegida se sube al guardar; en producto nuevo se sube
  // después de crearlo, cuando ya existe su id.
  const [onlinePublished, setOnlinePublished] = useState(product?.online_published ?? false)
  const [onlineFeatured, setOnlineFeatured] = useState(product?.online_featured ?? false)
  const [onlinePrice, setOnlinePrice] = useState(product?.online_price === null || product?.online_price === undefined ? '' : String(product.online_price))
  // Preventa con meta: modo de venta, meta de piezas y fecha de cierre.
  const [saleMode, setSaleMode] = useState<SaleMode>(product?.sale_mode ?? 'normal')
  const [preorderGoal, setPreorderGoal] = useState(
    product?.preorder_goal === null || product?.preorder_goal === undefined
      ? '' : String(product.preorder_goal))
  const [preorderCloses, setPreorderCloses] = useState(
    toDatetimeLocalValue(product?.preorder_closes_at))
  const [imageUrl, setImageUrl] = useState(product?.image_url ?? '')
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoPreview, setPhotoPreview] = useState('')
  const pickPhoto = (file: File | null) => {
    setPhotoFile(file)
    setPhotoPreview((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return file ? URL.createObjectURL(file) : ''
    })
    if (!file) setImageUrl('')
  }
  // Solo para producto nuevo: sus datos de venta, compra y stock (si no tiene variantes)
  const [price, setPrice] = useState('')
  const [cost, setCost] = useState('')
  const [qty, setQty] = useState('')
  const [min, setMin] = useState('')
  const [sku, setSku] = useState('')
  const [rows, setRows] = useState<VRow[]>([])
  const [variantsOpen, setVariantsOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [variantId, setVariantId] = useState<string | null>(null)
  const [moving, setMoving] = useState<StockRow | null>(null)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica el producto
  const myVars = vars.filter((v) => v.product_id === currentId)
  const modelsArr = models.split(',').map((s) => s.trim()).filter(Boolean)
  const hasVariants = rows.length > 0
  // Nuevo producto: ganancia y margen en vivo bajo Precio/Costo (solo si ambos son válidos y el precio > 0).
  const saleNum = parseMoney(price)
  const costNum = parseMoney(cost)
  const showProfit = !Number.isNaN(saleNum) && !Number.isNaN(costNum) && saleNum > 0
  const gainNum = saleNum - costNum
  const marginPct = showProfit ? Math.round((gainNum / saleNum) * 100) : 0

  /** Campos de venta en línea listos para guardar; sube la foto si se eligió una. */
  const onlineFields = async (productId: string) => {
    const priceOnline = onlinePrice.trim() === '' ? null : parseMoney(onlinePrice)
    if (priceOnline !== null && Number.isNaN(priceOnline)) throw new Error('El precio en línea no es válido')
    let url = imageUrl
    if (photoFile) {
      const ext = (photoFile.type.split('/')[1] || photoFile.name.split('.').pop() || 'jpg')
        .toLowerCase().replace('jpeg', 'jpg').replace(/[^a-z0-9]/g, '') || 'jpg'
      const path = `${businessId}/${productId}.${ext}`
      const { error: upError } = await supabase.storage.from('product-photos')
        .upload(path, photoFile, { upsert: true, contentType: photoFile.type || undefined })
      if (upError) throw upError
      // ?v= para que la tienda no siga mostrando la foto anterior en caché.
      url = `${supabase.storage.from('product-photos').getPublicUrl(path).data.publicUrl}?v=${Date.now()}`
    }
    const goalNum = preorderGoal.trim() === '' ? null : Math.floor(Number(preorderGoal))
    return {
      online_published: onlinePublished, online_featured: onlineFeatured,
      online_price: priceOnline, image_url: url,
      sale_mode: saleMode,
      preorder_goal: goalNum !== null && Number.isFinite(goalNum) && goalNum > 0 ? goalNum : null,
      preorder_closes_at: preorderCloses ? new Date(preorderCloses).toISOString() : null,
    }
  }

  const send = async (list: VRow[], productId: string | null): Promise<string | null> => {
    const built = buildVariants(list)
    if ('error' in built) { err(built.error); return null }
    if (built.variants.some((v) => Number(v.quantity) > 0) && !branch) { err('Elige una sucursal para registrar el stock inicial'); return null }
    const { data, error } = await supabase.rpc('create_product', {
      p_business: businessId, p_branch: branch?.id ?? null,
      p_name: productId ? null : name.trim(), p_brand: productId ? null : brand.trim(),
      p_category: !productId && categoryId && categoryId !== NEW_CAT ? categoryId : null,
      p_new_category: !productId && categoryId === NEW_CAT ? newCat.trim() : '',
      p_models: productId ? null : modelsArr, p_description: productId ? null : description.trim(),
      p_variants: built.variants, p_product: productId, p_key: key.current,
    })
    if (error) { err(saveError(error)); return null }
    // La clave se rota tras cada envío exitoso: si no, un segundo lote de
    // variantes al mismo producto sin cerrar el modal reusaría la clave y el
    // servidor lo trataría como reintento (no insertaría nada, con éxito falso).
    key.current = crypto.randomUUID()
    return typeof data === 'string' ? data : productId
  }

  const create = async () => {
    if (!name.trim()) return err('Escribe el nombre del producto')
    const preorderError = preorderFormError({
      published: onlinePublished, mode: saleMode,
      goal: preorderGoal, closesAt: preorderCloses,
    })
    if (preorderError) return err(preorderError)
    if (categoryId === NEW_CAT && !newCat.trim()) return err('Escribe el nombre de la categoría nueva o elige otra')
    // Sin variantes: se guarda un solo producto con estos datos. Con variantes: cada una toma lo que falte del producto.
    const list: VRow[] = hasVariants
      ? rows.map((r) => ({ ...r, price: r.price || price, cost: r.cost || cost, min: r.min || min || '0' }))
      : [{ size: '', color: '', sku: sku.trim(), price, cost, min: min || '0', qty }]
    setBusy(true)
    const newId = await send(list, null)
    if (!newId) { setBusy(false); return }
    // Ya existe el producto: ahora sí se guardan sus datos de venta en
    // línea y su foto. Si esto falla, el producto quedó creado igual.
    let onlineError: unknown = null
    try {
      const fields = await onlineFields(newId)
      const { error } = await supabase.from('products').update(fields).eq('id', newId)
      if (error) throw error
    } catch (e) { onlineError = e }
    setBusy(false)
    bustCatalogCache(); await reload(); onClose()
    if (onlineError) err(`Producto guardado, pero no se pudo guardar la venta en línea: ${errText(onlineError)}`)
    else ok(hasVariants ? 'Producto guardado con sus variantes' : 'Producto guardado')
  }

  const saveProduct = async () => {
    if (!currentId) return
    if (!name.trim()) return err('Escribe el nombre del producto')
    const preorderError = preorderFormError({
      published: onlinePublished, mode: saleMode,
      goal: preorderGoal, closesAt: preorderCloses,
    })
    if (preorderError) return err(preorderError)
    setBusy(true)
    try {
      let cat: string | null = categoryId || null
      if (categoryId === NEW_CAT) {
        if (!newCat.trim()) throw new Error('Escribe el nombre de la categoría nueva')
        const { data, error } = await supabase.from('categories').insert({ business_id: businessId, name: newCat.trim() }).select('id').single()
        if (error) throw error
        cat = (data as { id: string }).id
        setCategoryId(cat); setNewCat('')
      }
      const online = await onlineFields(currentId)
      const { error } = await supabase.from('products').update({ name: name.trim(), brand: brand.trim(), category_id: cat, description: description.trim(), is_active: active, compatible_models: modelsArr, ...online }).eq('id', currentId)
      if (error) throw error
      bustCatalogCache(); ok('Producto actualizado'); await reload()
    } catch (e) { err(saveError(e)) } finally { setBusy(false) }
  }

  const deleteProduct = async () => {
    if (!currentId) return
    const label = name.trim() || product?.name || 'este producto'
    if (!(await confirm(`¿Eliminar «${label}» para siempre? Se borran sus variantes, costos, existencias y movimientos de inventario. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_product', { p_business: businessId, p_product: currentId })
    setBusy(false)
    if (error) return err(deleteError(error))
    bustCatalogCache(); ok('Producto eliminado'); await reload(); onClose()
  }

  const addVariants = async () => {
    if (rows.length === 0) return err('Agrega al menos una variante')
    setBusy(true)
    const done = await send(rows, currentId)
    setBusy(false)
    if (done) { bustCatalogCache(); ok('Variantes agregadas'); setRows([]); setVariantsOpen(false); await reload() }
  }

  const categoryField = (
    <>
      <PickerField label="Categoría" value={categoryId} onChange={setCategoryId} options={[
        { value: '', label: 'Sin categoría' },
        ...cats.filter((c) => c.is_active || c.id === categoryId).map((c) => ({ value: c.id, label: c.name })),
        { value: NEW_CAT, label: '➕ Nueva categoría…' },
      ]} />
      {categoryId === NEW_CAT && <Field label="Nombre de la categoría nueva"><input maxLength={80} value={newCat} onChange={(e) => setNewCat(e.target.value)} /></Field>}
    </>
  )
  const moreFields = (
    <div className="stack">
      <Field label="Marca"><input maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} /></Field>
      <Field label="Modelos compatibles (separados por coma)" hint={business?.slug === 'sophie-accesorios'
        ? 'Para qué micros sirve. Ejemplo: Nissan Urvan, NV350, Toyota Hiace'
        : 'Para accesorios de celular. Ejemplo: iPhone 13, Galaxy A54'}><input value={models} onChange={(e) => setModels(e.target.value)} /></Field>
      <Field label="Descripción"><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
    </div>
  )

  return (
    <Modal title={currentId ? 'Producto' : 'Nuevo producto'} onClose={onClose} headerAction={currentId ? (
      <span className="head-switch">
        <span className="head-switch-label">{active ? 'Activo' : 'Inactivo'}</span>
        <button type="button" role="switch" aria-checked={active} aria-label="Producto activo" className={active ? 'switch on' : 'switch'} onClick={() => setActive(!active)}>
          <span className="switch-knob" />
        </button>
      </span>
    ) : undefined}>
      <div className="stack-lg product-modal">
        <div className="stack">
          <div className="row row-2">
            <Field label="Nombre"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="stack cat-col">{categoryField}</div>
          </div>
          {!currentId && (
            <>
              <div className="row row-2">
                <Field label="Precio de venta"><input inputMode="decimal" placeholder="$0.00" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
                <Field label="Costo compra"><input inputMode="decimal" placeholder="$0.00" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
              </div>
              {showProfit && (
                <p className="profit-line">Ganancia: <strong style={{ color: gainNum >= 0 ? 'var(--accent)' : 'var(--err)' }}>{money(gainNum)}</strong> · Margen {marginPct}%</p>
              )}
              <div className="row row-2">
                <Field label={branch ? `Stock en ${branch.name}` : 'Stock'} hint={hasVariants ? 'Con variantes, el stock se captura en cada una' : undefined}>
                  <input inputMode="numeric" placeholder="0" value={hasVariants ? String(rows.reduce((s, r) => s + (Number(r.qty) || 0), 0)) : qty} disabled={hasVariants || !branch} onChange={(e) => setQty(e.target.value)} />
                </Field>
                <Field label="Stock mínimo"><input inputMode="numeric" placeholder="0" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
              </div>
              <button className="variants-cta" type="button" onClick={() => setVariantsOpen(true)}>
                <Icon name="tag" size={20} />
                <span>{hasVariants ? `Variantes (${rows.length}) · ver o agregar` : 'Variantes (talla, color…)'}</span>
                <Icon name="chevron" size={18} />
              </button>
              {!hasVariants && (
                <SkuField label="SKU o código de barras (opcional)" hint="Solo si quieres ponerle código; si lo dejas vacío, no lleva." value={sku} onChange={setSku} scanEnabled={scanEnabled} />
              )}
              <button className={more ? 'link more-link open' : 'link more-link'} type="button" onClick={() => setMore(!more)}>{more ? 'Ocultar datos adicionales' : 'Más datos: marca, modelos, descripción'}<span className="more-chev"><Icon name="chevron" size={16} /></span></button>
              {more && moreFields}
            </>
          )}
          {currentId && (
            <>
              <button className={more ? 'link more-link open' : 'link more-link'} type="button" onClick={() => setMore(!more)}>{more ? 'Ocultar datos adicionales' : 'Más datos: marca, modelos, descripción'}<span className="more-chev"><Icon name="chevron" size={16} /></span></button>
              {more && moreFields}
            </>
          )}
          <section className="stack online-section">
            <h3>Venta en línea</h3>
            <SwitchToggle checked={onlinePublished} onChange={setOnlinePublished} label="Publicar en línea" />
            <SwitchToggle checked={onlineFeatured} onChange={setOnlineFeatured} label="Destacado" />
            <div className="stack">
              <span className="field-label">Tipo de venta en línea</span>
              <div className="cat-chips" role="group" aria-label="Tipo de venta en línea">
                <button type="button" aria-pressed={saleMode === 'normal'}
                  className={saleMode === 'normal' ? 'cat-chip on' : 'cat-chip'}
                  onClick={() => setSaleMode('normal')}>Normal (con existencia)</button>
                <button type="button" aria-pressed={saleMode === 'preventa'}
                  className={saleMode === 'preventa' ? 'cat-chip on' : 'cat-chip'}
                  onClick={() => setSaleMode('preventa')}>Preventa (sobre pedido)</button>
              </div>
              {saleMode === 'preventa' ? (
                <>
                  <p className="muted">
                    Se publica aunque no tengas existencia. La gente aparta con
                    anticipo y, al juntarse la meta, compras el lote y entregas
                    al llegar. Si cierra sin meta, devuelves los anticipos.
                  </p>
                  <div className="row row-2">
                    <Field label="Meta de piezas" hint="Cuántas piezas necesitas juntar para hacer el pedido.">
                      <input inputMode="numeric" placeholder="Ej. 10" value={preorderGoal}
                        onChange={(e) => setPreorderGoal(e.target.value)} />
                    </Field>
                    <Field label="Fecha de cierre" hint="Hasta cuándo aceptas apartados.">
                      <input type="datetime-local" value={preorderCloses}
                        onChange={(e) => setPreorderCloses(e.target.value)} />
                    </Field>
                  </div>
                </>
              ) : (
                <p className="muted">Se vende de tu existencia: al apartarse se descuenta del stock.</p>
              )}
            </div>
            <Field label="Precio en línea (opcional)" hint="Vacío = el precio normal de cada variante. Si pones uno, ese precio manda en la tienda.">
              <input inputMode="decimal" placeholder="$0.00" value={onlinePrice} onChange={(e) => setOnlinePrice(e.target.value)} />
            </Field>
            <div className="online-photo-row">
              {photoPreview || imageUrl
                ? <img className="online-photo" src={photoPreview || imageUrl} alt="Foto del producto" />
                : <span className="online-photo online-photo-empty"><Icon name="tag" size={24} /></span>}
              <div className="online-photo-actions">
                <label className="btn btn-ghost btn-sm">
                  {photoPreview || imageUrl ? 'Cambiar foto' : 'Subir foto'}
                  <input type="file" accept="image/*" hidden
                    onChange={(e) => pickPhoto(e.target.files?.[0] ?? null)} />
                </label>
                {(photoPreview || imageUrl) && (
                  <button type="button" className="link" onClick={() => pickPhoto(null)}>Quitar foto</button>
                )}
                <small>La foto se ve en tu tienda en línea. Sin foto se muestra la inicial del producto.</small>
              </div>
            </div>
          </section>
        </div>

        {currentId && (
          <section className="stack">
            <div className="row between">
              <div>
                <h3>Variantes y stock</h3>
                <small className="muted">{myVars.length} {myVars.length === 1 ? 'variante' : 'variantes'} · {myVars.reduce((s, v) => s + (stock[v.id] ?? 0), 0)} pzas</small>
              </div>
              <button type="button" className="btn-soft" onClick={() => { setRows([]); setVariantsOpen(true) }}>+ Agregar variantes</button>
            </div>
            {myVars.length === 0 && <p className="muted">Sin variantes todavía. Un producto no se puede vender hasta tener al menos una.</p>}
            {myVars.map((v) => {
              const have = stock[v.id] ?? 0
              const badge = have === 0
                ? { cls: 'err', text: '0 pzas · Agotado' }
                : have <= v.min_stock
                  ? { cls: 'warn', text: `${have} ${have === 1 ? 'pza' : 'pzas'} · Mín. ${v.min_stock}` }
                  : { cls: 'ok', text: `${have} ${have === 1 ? 'pza' : 'pzas'}` }
              return (
                <div key={v.id} className="var-row">
                  <span className="var-dot" style={{ background: colorHex(v.color) ?? '#8A8F98' }} aria-hidden="true" />
                  <span className="var-main">
                    <strong>{varLabel(v)}{!v.is_active && ' · Inactiva'}</strong>
                    <span className="var-line"><strong className="var-price">{money(v.sale_price)}</strong><span className="var-sep" aria-hidden="true">·</span><span className={`stock-badge ${badge.cls}`}>{badge.text}</span></span>
                  </span>
                  <span className="var-actions">
                    {branch && <button type="button" className="btn-soft" onClick={() => setMoving({ id: v.id, productId: v.product_id, name: name || product?.name || '', detail: varLabel(v), sku: v.sku, stock: have, min: v.min_stock, price: v.sale_price, active: v.is_active })}>+ Stock</button>}
                    <button type="button" className="icon-btn" aria-label={`Editar variante ${varLabel(v)}`} onClick={() => setVariantId(v.id)}><Icon name="edit" size={17} /></button>
                  </span>
                </div>
              )
            })}
          </section>
        )}
      </div>

      <div className="modal-foot product-foot">
        <Button onClick={currentId ? saveProduct : create} busy={busy}>Guardar producto</Button>
        {currentId && <button type="button" className="link danger-link product-del" disabled={busy} onClick={deleteProduct}><Icon name="trash" size={15} /> Eliminar producto</button>}
      </div>

      {variantsOpen && (
        <VariantsScreen rows={rows} setRows={setRows} productName={name.trim()} branchName={branch?.name ?? null}
          defaults={currentId ? { price: '', cost: '', min: '' } : { price, cost, min }}
          doneLabel={currentId ? 'Guardar variantes en el producto' : 'Listo'} busy={busy} scanEnabled={scanEnabled}
          onDone={currentId ? addVariants : () => setVariantsOpen(false)} onClose={() => setVariantsOpen(false)} />
      )}
      {variantId && currentId && (
        <VariantModal productId={currentId} businessId={businessId} variant={vars.find((v) => v.id === variantId) ?? null} cost={costs[variantId]} scanEnabled={scanEnabled} onClose={() => setVariantId(null)} reload={reload} />
      )}
      {moving && <MoveModal row={moving} onClose={() => setMoving(null)} reload={reload} />}
    </Modal>
  )
}

function VariantModal({ productId, businessId, variant, cost, scanEnabled, onClose, reload }: {
  productId: string; businessId: string; variant: Var | null; cost: number | undefined; scanEnabled: boolean; onClose: () => void; reload: () => Promise<void>
}) {
  const { profile, isOwner } = useAuth()
  const { err, ok, confirm } = useUi()
  const [sku, setSku] = useState(variant?.sku ?? '')
  const [size, setSize] = useState(variant?.size ?? '')
  const [color, setColor] = useState(variant?.color ?? '')
  const [price, setPrice] = useState(variant ? String(variant.sale_price) : '')
  const [costStr, setCostStr] = useState(cost === undefined ? '' : String(cost))
  const [min, setMin] = useState(variant ? String(variant.min_stock) : '0')
  const [active, setActive] = useState(variant?.is_active ?? true)
  const [busy, setBusy] = useState(false)
  // Ganancia y margen en vivo bajo Precio/Costo (solo si ambos son válidos y el precio > 0).
  const priceNum = parseMoney(price)
  const costNum = parseMoney(costStr)
  const showProfit = !Number.isNaN(priceNum) && !Number.isNaN(costNum) && priceNum > 0
  const gainNum = priceNum - costNum
  const marginPct = showProfit ? Math.round((gainNum / priceNum) * 100) : 0

  const save = async () => {
    const p = parseMoney(price)
    const c = costStr.trim() === '' ? null : parseMoney(costStr)
    const m = Number(min)
    if (sku.length > 60) return err('El SKU no puede tener más de 60 caracteres')
    if (Number.isNaN(p)) return err('Escribe un precio de venta válido')
    if (c !== null && Number.isNaN(c)) return err('El costo no es válido')
    if (!Number.isInteger(m) || m < 0) return err('El mínimo debe ser un número entero (0 o más)')
    setBusy(true)
    try {
      if (variant?.id) {
        // AUD-73: variante y costo se guardan en una sola llamada (una sola
        // transacción en el servidor). Si el SKU choca con otro, el servidor
        // lo rechaza y el dueño escribe otro; nunca se modifica solo.
        const { error } = await supabase.rpc('update_variant', {
          p_business: businessId, p_variant: variant.id, p_sku: sku.trim(), p_size: size.trim(),
          p_color: color.trim(), p_price: p, p_cost: c, p_min: m, p_active: active,
        })
        if (error) throw error
        ok('Variante guardada')
      } else {
        // Variante nueva (sin id): se crea con su costo en dos llamadas, como
        // antes; el flujo de agregar varias variantes ya usa create_product.
        const row = { sku: sku.trim(), size: size.trim(), color: color.trim(), sale_price: p, min_stock: m, is_active: active }
        const { data, error } = await supabase.from('product_variants').insert({ business_id: businessId, product_id: productId, ...row }).select('id').single()
        if (error) throw error
        const vid = (data as { id: string }).id
        if (c !== null) {
          const { error: costError } = await supabase.from('variant_costs').upsert(
            { variant_id: vid, business_id: businessId, cost_price: c, updated_by: profile?.id ?? null, updated_at: new Date().toISOString() },
            { onConflict: 'variant_id' })
          if (costError) throw new Error(`La variante se guardó, pero no el costo: ${errText(costError)}`)
        }
        ok('Variante guardada')
      }
      await reload(); onClose()
    } catch (e) { err(saveError(e)); setBusy(false); void reload() }
  }

  /** AUD-44: eliminar la variante (solo el dueño, solo sin historial). */
  const deleteVariant = async () => {
    if (!variant?.id) return
    if (!(await confirm(`¿Eliminar la variante ${varLabel(variant)}? Solo se puede si no tiene ventas, cambios, compras ni traspasos. Sus movimientos de inventario se borran con ella. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_variant', { p_business: businessId, p_variant: variant.id })
    setBusy(false)
    if (error) return err(saveError(error))
    bustCatalogCache(); ok('Variante eliminada'); await reload(); onClose()
  }

  return (
    <Modal title="Editar variante" onClose={onClose} headerAction={(
      <span className="head-switch">
        <span className="head-switch-label">{active ? 'Activa' : 'Inactiva'}</span>
        <button type="button" role="switch" aria-checked={active} aria-label="Variante activa" className={active ? 'switch on' : 'switch'} onClick={() => setActive(!active)}>
          <span className="switch-knob" />
        </button>
      </span>
    )}>
      <div className="stack">
        <div className="row row-2">
          <Field label="Talla (opcional)">
            <input maxLength={30} placeholder="Ej. M" value={size} onChange={(e) => setSize(e.target.value)} />
            <div className="cat-chips">
              {['XS', 'S', 'M', 'L', 'XL', 'UNITALLA'].map((s) => (
                <button key={s} type="button" className="cat-chip sm" onClick={() => setSize(s)}>{s}</button>
              ))}
            </div>
          </Field>
          <Field label="Color (opcional)">
            <input maxLength={40} placeholder="Ej. ROJO" value={color} onChange={(e) => setColor(e.target.value)} />
            <div className="cat-chips">
              {COLOR_OPTIONS.map((c) => (
                <button key={c.name} type="button" className="cat-chip sm color-chip" onClick={() => setColor(c.name)}>
                  {c.name}
                </button>
              ))}
            </div>
          </Field>
        </div>
        <div className="row row-2">
          <Field label="Precio de venta"><input inputMode="decimal" placeholder="$0.00" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Costo"><input inputMode="decimal" placeholder="$0.00" value={costStr} onChange={(e) => setCostStr(e.target.value)} /></Field>
        </div>
        {showProfit && (
          <p className="profit-line">Ganancia: <strong style={{ color: gainNum >= 0 ? 'var(--accent)' : 'var(--err)' }}>{gainNum >= 0 ? `+${money(gainNum)}` : `-${money(Math.abs(gainNum))}`}</strong> ({marginPct}%)</p>
        )}
        <div className="row row-2">
          <Field label="Existencia mínima"><input inputMode="numeric" placeholder="0" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <SkuField label="SKU / código de barras (opcional)" hint="Solo si quieres ponerle código; si lo dejas vacío, no lleva." value={sku} onChange={setSku} scanEnabled={scanEnabled} />
        </div>
      </div>
      <div className="modal-foot variant-foot">
        <Button onClick={save} busy={busy}>Guardar variante</Button>
        {isOwner && variant?.id && <button type="button" className="link danger-link product-del" onClick={() => void deleteVariant()}><Icon name="trash" size={15} /> Eliminar variante</button>}
      </div>
    </Modal>
  )
}

function CategoriesModal({ cats, counts, businessId, onClose, reload }: { cats: Cat[]; counts: Record<string, number>; businessId: string; onClose: () => void; reload: () => Promise<void> }) {
  const { err, ok, confirm } = useUi()
  const [name, setName] = useState('')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const deleteCat = async (c: Cat) => {
    if (!(await confirm(`¿Eliminar la categoría «${c.name}»? Solo se puede si ya no tiene productos. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_category', { p_business: businessId, p_category: c.id })
    setBusy(false)
    if (error) return err(deleteError(error))
    ok('Categoría eliminada'); await reload()
  }
  const run = (fn: () => PromiseLike<{ error: { message: string } | null }>, done: string) =>
    runOp(fn, done, { setBusy, err, ok, after: reload, explain: saveError })
  // Crear al instante (botón o Enter; el input no estaba en un form, así que Enter no hacía nada).
  const createCat = async () => {
    if (!name.trim() || busy) return
    if (await run(() => supabase.from('categories').insert({ business_id: businessId, name: name.trim() }), 'Categoría creada')) setName('')
  }
  const startEdit = (c: Cat) => { setEditingId(c.id); setEdits((prev) => ({ ...prev, [c.id]: c.name })) }
  const cancelEdit = (id: string) => {
    setEditingId(null)
    setEdits((prev) => { const next = { ...prev }; delete next[id]; return next })
  }
  const saveEdit = async (c: Cat) => {
    const draft = (edits[c.id] ?? c.name).trim()
    if (!draft || draft === c.name || busy) return
    if (await run(() => supabase.from('categories').update({ name: draft }).eq('id', c.id), 'Categoría renombrada')) cancelEdit(c.id)
  }
  return (
    <Modal title="Categorías" onClose={onClose}>
      <div className="stack">
        <div className="row cat-create">
          <input placeholder="Nueva categoría" maxLength={80} value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void createCat() } }} aria-label="Nueva categoría" />
          <Button disabled={!name.trim()} busy={busy} onClick={() => void createCat()}>+ Agregar</Button>
        </div>
        <p className="cat-count">Categorías ({cats.length})</p>
        {cats.length === 0 ? (
          <div className="card empty-state">
            <span className="empty-icon"><Icon name="tag" size={22} /></span>
            <p>Aún no hay categorías. Agrega la primera desde la barra de arriba.</p>
          </div>
        ) : cats.map((c) => {
          const n = counts[c.id] ?? 0
          const countText = n === 0 ? 'Sin productos' : n === 1 ? '1 producto' : `${n} productos`
          const editing = editingId === c.id
          const draft = edits[c.id] ?? c.name
          const changed = draft.trim() !== '' && draft !== c.name
          return (
            <div key={c.id} className="card cat-card">
              {editing ? (
                <div className="cat-edit">
                  <input autoFocus value={draft} maxLength={80} onChange={(e) => setEdits({ ...edits, [c.id]: e.target.value })}
                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveEdit(c) } else if (e.key === 'Escape') { cancelEdit(c.id) } }}
                    aria-label="Nombre de categoría" />
                  <div className="row cat-edit-actions">
                    <Button disabled={!changed} busy={busy} onClick={() => void saveEdit(c)}>Guardar</Button>
                    <Button variant="ghost" disabled={busy} onClick={() => cancelEdit(c.id)}>Cancelar</Button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="cat-main">
                    <strong>{c.name}{!c.is_active && ' · Inactiva'}</strong>
                    <span className="cat-sub">{countText} · <button type="button" className="link cat-toggle" disabled={busy}
                      onClick={() => void run(() => supabase.from('categories').update({ is_active: !c.is_active }).eq('id', c.id), c.is_active ? 'Categoría desactivada' : 'Categoría reactivada')}>
                      {c.is_active ? 'Desactivar' : 'Reactivar'}
                    </button></span>
                  </div>
                  <div className="cat-actions">
                    <button type="button" className="icon-btn" aria-label={`Renombrar ${c.name}`} disabled={busy} onClick={() => startEdit(c)}><Icon name="edit" size={18} /></button>
                    <button type="button" className="icon-btn" aria-label={`Eliminar ${c.name}`} disabled={busy} onClick={() => void deleteCat(c)}><Icon name="trash" size={18} /></button>
                  </div>
                </>
              )}
            </div>
          )
        })}
      </div>
    </Modal>
  )
}
