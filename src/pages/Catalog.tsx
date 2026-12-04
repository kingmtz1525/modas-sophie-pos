import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { bustCatalogCache } from '../lib/catalogCache'
import { errText } from '../lib/errors'
import { money, parseMoney } from '../lib/money'
import { Button, Field, Icon, Modal, useUi } from '../ui/ui'
import { productIcon } from '../lib/productIcon'
import { runOp } from '../lib/run'
import { MoveModal, type Row as StockRow } from './Inventory'

interface Cat { id: string; name: string; is_active: boolean }
interface Prod { id: string; name: string; brand: string; category_id: string | null; compatible_models: string[]; description: string; is_active: boolean }
interface Var { id: string; product_id: string; sku: string; size: string; color: string; sale_price: number; min_stock: number; is_active: boolean }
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
const slug = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase()
const autoSku = (name: string, size: string, color: string) =>
  [slug(name).slice(0, 8) || 'PROD', slug(size), slug(color).slice(0, 4)].filter(Boolean).join('-')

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
    if (!sku) return { error: `Falta el SKU de ${n}` }
    if (seen.has(sku.toLowerCase())) return { error: `El SKU ${sku} está repetido en el formulario` }
    seen.add(sku.toLowerCase())
    if (Number.isNaN(price)) return { error: `Escribe el costo de venta de ${n}` }
    if (cost !== null && Number.isNaN(cost)) return { error: `El costo de compra de ${n} no es válido` }
    if (!Number.isInteger(min) || min < 0) return { error: `El stock mínimo de ${n} debe ser un número entero` }
    if (!Number.isInteger(qty) || qty < 0) return { error: `El stock de ${n} debe ser un número entero (0 o más)` }
    variants.push({ sku, size: r.size.trim(), color: r.color.trim(), sale_price: price, cost, min_stock: min, quantity: qty })
  }
  return { variants }
}

export default function Catalog() {
  const { business, branch } = useAuth()
  const { err } = useUi()
  const [cats, setCats] = useState<Cat[]>([])
  const [prods, setProds] = useState<Prod[]>([])
  const [vars, setVars] = useState<Var[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [stock, setStock] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [inactive, setInactive] = useState(false)
  const [lowOnly, setLowOnly] = useState(false)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [catsOpen, setCatsOpen] = useState(false)

  const load = useCallback(async () => {
    if (!business) return
    try {
      const [c, p, v, k, s] = await Promise.all([
        fetchAll<Cat>((a, b) => supabase.from('categories').select('id,name,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Prod>((a, b) => supabase.from('products').select('id,name,brand,category_id,compatible_models,description,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Var>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,sale_price,min_stock,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
        fetchAll<{ variant_id: string; cost_price: number }>((a, b) => supabase.from('variant_costs').select('variant_id,cost_price').eq('business_id', business.id).order('variant_id').range(a, b)),
        branch ? fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b)) : Promise.resolve([]),
      ])
      setCats(c); setProds(p); setVars(v.map((x) => ({ ...x, sale_price: Number(x.sale_price) })))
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
      if (terms.length === 0) return true
      const text = norm(`${p.name} ${p.brand} ${p.compatible_models.join(' ')} ${vars.filter((v) => v.product_id === p.id).map((v) => `${v.sku} ${v.size} ${v.color}`).join(' ')}`)
      return terms.every((t) => text.includes(t))
    })
  }, [prods, vars, q, inactive, lowOnly, isLow])

  if (!business) return null
  return (
    <div className="stack-lg">
      <div className="row between">
        <h1>Productos e inventario · {business.name}</h1>
        <div className="row catalog-actions">
          <Link className="btn btn-ghost" to="/inventario">Inventario</Link>
          <Button variant="ghost" onClick={() => setCatsOpen(true)}>Categorías</Button>
          <Button onClick={() => setEditing('new')}>Nuevo producto</Button>
        </div>
      </div>
      <p className="muted">Existencias de {branch ? <strong>{branch.name}</strong> : 'la sucursal elegida'}.</p>
      <div className="row">
        <input className="search" placeholder="Buscar producto, SKU o talla" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto por nombre, SKU o talla" />
      </div>
      <div className="cat-chips">
        <button type="button" className={lowOnly ? 'cat-chip on' : 'cat-chip'} onClick={() => setLowOnly(!lowOnly)}>Solo existencias bajas</button>
        <button type="button" className={inactive ? 'cat-chip on' : 'cat-chip'} onClick={() => setInactive(!inactive)}>Ver inactivos</button>
      </div>
      {loading ? <p className="muted">Cargando…</p> : shown.length === 0 ? (
        <div className="card"><p>{prods.length === 0 ? 'Aún no hay productos. Crea el primero con “Nuevo producto”: ahí mismo pones categoría, precios, stock y, si hace falta, variantes.' : 'Sin resultados.'}</p></div>
      ) : (
        <div className="grid">
          {shown.map((p) => {
            const pv = vars.filter((v) => v.product_id === p.id && v.is_active)
            const prices = pv.map((v) => v.sale_price)
            const total = totalOf(p.id)
            const catName = cats.find((c) => c.id === p.category_id)?.name
            return (
              <button key={p.id} className="card card-btn prod-row" onClick={() => setEditing(p.id)}>
                <span className="prod-photo"><Icon name={productIcon(p.name, catName)} size={26} /></span>
                <span className="prod-body">
                  <strong>{p.name}{!p.is_active && ' · Inactivo'}</strong>
                  <small className="muted">{[p.brand, catName].filter(Boolean).join(' · ') || 'Sin marca ni categoría'}</small>
                  <small>{pv.length} variante(s){prices.length ? ` · ${money(Math.min(...prices))}${Math.min(...prices) !== Math.max(...prices) ? ` – ${money(Math.max(...prices))}` : ''}` : ''}</small>
                </span>
                <span className="prod-stock">
                  <strong className="big">{total}</strong>
                  <span className={isLow(p.id) ? 'chip' : 'chip on'} style={isLow(p.id) ? { background: '#fef3c7', color: 'var(--warn)' } : undefined}>{isLow(p.id) ? 'Hay existencias bajas' : 'En existencia'}</span>
                </span>
              </button>
            )
          })}
        </div>
      )}
      {editing && (
        <ProductModal id={editing === 'new' ? null : editing} cats={cats} prods={prods} vars={vars} costs={costs} stock={stock} businessId={business.id}
          onClose={() => setEditing(null)} reload={load} />
      )}
      {catsOpen && <CategoriesModal cats={cats} businessId={business.id} onClose={() => setCatsOpen(false)} reload={load} />}
    </div>
  )
}

/** Pantalla aparte para agregar variantes de una en una (talla, color, precio, costo, stock...). */
function VariantsScreen({ rows, setRows, productName, branchName, defaults, doneLabel, busy, onDone, onClose }: {
  rows: VRow[]; setRows: (r: VRow[]) => void; productName: string; branchName: string | null
  defaults: { price: string; cost: string; min: string }; doneLabel: string; busy?: boolean; onDone: () => void; onClose: () => void
}) {
  const { err } = useUi()
  const [size, setSize] = useState('')
  const [color, setColor] = useState('')
  const [sku, setSku] = useState('')
  const [price, setPrice] = useState('')
  const [cost, setCost] = useState('')
  const [qty, setQty] = useState('')
  const [min, setMin] = useState('')
  const [editIndex, setEditIndex] = useState<number | null>(null)
  const [sizes, setSizes] = useState('')
  const [colors, setColors] = useState('')
  const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)
  const same = (a: VRow, s: string, c: string) => a.size.toLowerCase() === s.toLowerCase() && a.color.toLowerCase() === c.toLowerCase()
  const reset = () => { setSize(''); setColor(''); setSku(''); setPrice(''); setCost(''); setQty(''); setMin(''); setEditIndex(null) }

  const save = () => {
    if (!size.trim() && !color.trim()) return err('Escribe la talla o el color de la variante')
    if (rows.some((r, i) => i !== editIndex && same(r, size.trim(), color.trim()))) return err('Ya agregaste esa combinación de talla y color')
    const row: VRow = {
      size: size.trim(), color: color.trim(), sku: sku.trim() || autoSku(productName, size.trim(), color.trim()),
      price: price || defaults.price, cost: cost || defaults.cost, min: min || defaults.min || '0', qty,
    }
    setRows(editIndex === null ? [...rows, row] : rows.map((r, i) => (i === editIndex ? row : r)))
    reset()
  }
  const edit = (i: number) => {
    const r = rows[i]
    setSize(r.size); setColor(r.color); setSku(r.sku); setPrice(r.price); setCost(r.cost); setQty(r.qty); setMin(r.min); setEditIndex(i)
  }
  const generate = () => {
    const S = split(sizes), C = split(colors)
    if (S.length === 0 && C.length === 0) return err('Escribe al menos una talla o un color')
    const out: VRow[] = []
    for (const s of S.length ? S : ['']) for (const c of C.length ? C : ['']) {
      if (rows.some((r) => same(r, s, c)) || out.some((r) => same(r, s, c))) continue
      out.push({ size: s, color: c, sku: autoSku(productName, s, c), price: defaults.price, cost: defaults.cost, min: defaults.min || '0', qty: '' })
    }
    setRows([...rows, ...out]); setSizes(''); setColors('')
  }

  return (
    <Modal title={`Variantes${productName ? ` · ${productName}` : ''}`} onClose={onClose}>
      <div className="stack-lg">
        <section className="stack">
          <h3>{editIndex === null ? 'Nueva variante' : 'Editar variante'}</h3>
          <div className="row row-2">
            <Field label="Talla"><input maxLength={30} value={size} onChange={(e) => setSize(e.target.value)} /></Field>
            <Field label="Color"><input maxLength={40} value={color} onChange={(e) => setColor(e.target.value)} /></Field>
          </div>
          <div className="row row-2">
            <Field label="Precio de venta"><input inputMode="decimal" placeholder={defaults.price || '0.00'} value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
            <Field label="Costo compra"><input inputMode="decimal" placeholder={defaults.cost || '0.00'} value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
          </div>
          <div className="row row-2">
            <Field label={branchName ? `Stock en ${branchName}` : 'Stock'}><input inputMode="numeric" placeholder="0" value={qty} disabled={!branchName} onChange={(e) => setQty(e.target.value)} /></Field>
            <Field label="Stock mínimo"><input inputMode="numeric" placeholder={defaults.min || '0'} value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          </div>
          <Field label="SKU o código de barras (opcional)" hint="Si lo dejas vacío, se genera solo."><input maxLength={60} value={sku} onChange={(e) => setSku(e.target.value)} /></Field>
          <div className="row">
            <Button onClick={save}>{editIndex === null ? 'Agregar variante' : 'Guardar cambios'}</Button>
            {editIndex !== null && <Button variant="ghost" onClick={reset}>Cancelar</Button>}
          </div>
          <small className="muted">Lo que dejes vacío en precio, costo o mínimo toma el valor del producto.</small>
        </section>

        <details className="card">
          <summary><strong>Crear varias de golpe</strong> <small className="muted">(todas las combinaciones de tallas y colores)</small></summary>
          <div className="stack" style={{ marginTop: '.6rem' }}>
            <Field label="Tallas (separadas por coma)"><input placeholder="S, M, L, XL" value={sizes} onChange={(e) => setSizes(e.target.value)} /></Field>
            <Field label="Colores (separados por coma)"><input placeholder="Rojo, Negro" value={colors} onChange={(e) => setColors(e.target.value)} /></Field>
            <Button variant="ghost" onClick={generate}>Crear combinaciones</Button>
          </div>
        </details>

        <section className="stack">
          <h3>Variantes agregadas ({rows.length})</h3>
          {rows.length === 0 && <p className="muted">Todavía no hay variantes.</p>}
          {rows.map((r, i) => (
            <div key={i} className="assign">
              <div className="row between"><strong>{[r.size, r.color].filter(Boolean).join(' · ')}</strong><span className="muted">SKU {r.sku}</span></div>
              <small className="muted">Venta {r.price || defaults.price ? money(parseMoney(r.price || defaults.price) || 0) : '—'} · Compra {r.cost || defaults.cost ? money(parseMoney(r.cost || defaults.cost) || 0) : '—'} · Stock {r.qty || 0} · Mínimo {r.min || defaults.min || 0}</small>
              <div className="row"><button className="link" onClick={() => edit(i)}>Editar</button><button className="link" onClick={() => setRows(rows.filter((_, k) => k !== i))}>Quitar</button></div>
            </div>
          ))}
        </section>
        <Button onClick={onDone} busy={busy}>{doneLabel}</Button>
      </div>
    </Modal>
  )
}

function ProductModal({ id, cats, prods, vars, costs, stock, businessId, onClose, reload }: {
  id: string | null; cats: Cat[]; prods: Prod[]; vars: Var[]; costs: Record<string, number>; stock: Record<string, number>
  businessId: string; onClose: () => void; reload: () => Promise<void>
}) {
  const { branch } = useAuth()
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

  const send = async (list: VRow[], productId: string | null) => {
    const built = buildVariants(list)
    if ('error' in built) { err(built.error); return false }
    if (built.variants.some((v) => Number(v.quantity) > 0) && !branch) { err('Elige una sucursal para registrar el stock inicial'); return false }
    const { error } = await supabase.rpc('create_product', {
      p_business: businessId, p_branch: branch?.id ?? null,
      p_name: productId ? null : name.trim(), p_brand: productId ? null : brand.trim(),
      p_category: !productId && categoryId && categoryId !== NEW_CAT ? categoryId : null,
      p_new_category: !productId && categoryId === NEW_CAT ? newCat.trim() : '',
      p_models: productId ? null : modelsArr, p_description: productId ? null : description.trim(),
      p_variants: built.variants, p_product: productId, p_key: key.current,
    })
    if (error) { err(saveError(error)); return false }
    // La clave se rota tras cada envío exitoso: si no, un segundo lote de
    // variantes al mismo producto sin cerrar el modal reusaría la clave y el
    // servidor lo trataría como reintento (no insertaría nada, con éxito falso).
    key.current = crypto.randomUUID()
    return true
  }

  const create = async () => {
    if (!name.trim()) return err('Escribe el nombre del producto')
    if (categoryId === NEW_CAT && !newCat.trim()) return err('Escribe el nombre de la categoría nueva o elige otra')
    // Sin variantes: se guarda un solo producto con estos datos. Con variantes: cada una toma lo que falte del producto.
    const list: VRow[] = hasVariants
      ? rows.map((r) => ({ ...r, price: r.price || price, cost: r.cost || cost, min: r.min || min || '0' }))
      : [{ size: '', color: '', sku: sku.trim() || autoSku(name, '', ''), price, cost, min: min || '0', qty }]
    setBusy(true)
    const done = await send(list, null)
    setBusy(false)
    if (done) { bustCatalogCache(); ok(hasVariants ? 'Producto guardado con sus variantes' : 'Producto guardado'); await reload(); onClose() }
  }

  const saveProduct = async () => {
    if (!currentId) return
    if (!name.trim()) return err('Escribe el nombre del producto')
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
      const { error } = await supabase.from('products').update({ name: name.trim(), brand: brand.trim(), category_id: cat, description: description.trim(), is_active: active, compatible_models: modelsArr }).eq('id', currentId)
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
      <Field label="Categoría">
        <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
          <option value="">Sin categoría</option>
          {cats.filter((c) => c.is_active || c.id === categoryId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <option value={NEW_CAT}>➕ Nueva categoría…</option>
        </select>
      </Field>
      {categoryId === NEW_CAT && <Field label="Nombre de la categoría nueva"><input maxLength={80} value={newCat} onChange={(e) => setNewCat(e.target.value)} /></Field>}
    </>
  )
  const moreFields = (
    <div className="stack">
      <Field label="Marca"><input maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} /></Field>
      <Field label="Modelos compatibles (separados por coma)" hint="Para accesorios de celular. Ejemplo: iPhone 13, Galaxy A54"><input value={models} onChange={(e) => setModels(e.target.value)} /></Field>
      <Field label="Descripción"><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
    </div>
  )

  return (
    <Modal title={currentId ? 'Producto' : 'Nuevo producto'} onClose={onClose}>
      <div className="stack-lg product-modal">
        <div className="stack">
          <div className="row row-2">
            <Field label="Nombre"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <div className="stack cat-col">{categoryField}</div>
          </div>
          {!currentId && (
            <>
              <div className="row row-2">
                <Field label="Precio de venta" hint="Lo que paga el cliente"><input inputMode="decimal" placeholder="0.00" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
                <Field label="Costo compra" hint="Lo que te cuesta (solo lo ves tú)"><input inputMode="decimal" placeholder="0.00" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
              </div>
              <div className="row row-2">
                <Field label={branch ? `Stock en ${branch.name}` : 'Stock'} hint={hasVariants ? 'Con variantes, el stock se captura en cada una' : undefined}>
                  <input inputMode="numeric" placeholder="0" value={hasVariants ? String(rows.reduce((s, r) => s + (Number(r.qty) || 0), 0)) : qty} disabled={hasVariants || !branch} onChange={(e) => setQty(e.target.value)} />
                </Field>
                <Field label="Stock mínimo" hint="Avisa cuando baje de aquí"><input inputMode="numeric" placeholder="0" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
              </div>
              {!hasVariants && <Field label="SKU o código de barras (opcional)" hint="Si lo dejas vacío, se genera solo."><input maxLength={60} value={sku} onChange={(e) => setSku(e.target.value)} /></Field>}
              <button className="btn btn-ghost" type="button" onClick={() => setVariantsOpen(true)}>
                {hasVariants ? `Variantes (${rows.length}) · ver o agregar` : 'Variantes (talla, color…)'}
              </button>
              <button className="link" type="button" onClick={() => setMore(!more)}>{more ? 'Ocultar datos adicionales' : 'Más datos: marca, modelos, descripción'}</button>
              {more && moreFields}
              <p className="muted">{hasVariants ? 'Se guarda el producto con todas sus variantes.' : 'Sin variantes se guarda solo este producto. Si lo necesitas, agrega variantes después.'}</p>
            </>
          )}
          {currentId && (
            <>
              <button className="link" type="button" onClick={() => setMore(!more)}>{more ? 'Ocultar datos adicionales' : 'Más datos: marca, modelos, descripción'}</button>
              {more && moreFields}
              <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Producto activo (visible para vender)</label>
            </>
          )}
        </div>

        {currentId && (
          <section className="stack">
            <div className="row between"><h3>Variantes y stock</h3><Button variant="ghost" onClick={() => { setRows([]); setVariantsOpen(true) }}>Agregar variantes</Button></div>
            {myVars.length === 0 && <p className="muted">Sin variantes todavía. Un producto no se puede vender hasta tener al menos una.</p>}
            {myVars.map((v) => {
              const have = stock[v.id] ?? 0
              return (
                <div key={v.id} className="var-row">
                  <span className="var-main">
                    <span className="row between"><strong>{varLabel(v)}{!v.is_active && ' · Inactiva'}</strong><strong className="var-price">{money(v.sale_price)}</strong></span>
                    <small>SKU {v.sku}</small>
                    <small>Stock{branch ? ` en ${branch.name}` : ''}: <strong style={{ color: have <= v.min_stock ? 'var(--warn)' : undefined }}>{have}</strong> (mín. {v.min_stock})</small>
                  </span>
                  <span className="var-actions">
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setVariantId(v.id)}>Editar</button>
                    {branch && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setMoving({ id: v.id, productId: v.product_id, name: name || product?.name || '', detail: varLabel(v), sku: v.sku, stock: have, min: v.min_stock, price: v.sale_price, active: v.is_active })}>Stock</button>}
                  </span>
                </div>
              )
            })}
          </section>
        )}
      </div>

      <div className="modal-foot product-foot">
        <Button onClick={currentId ? saveProduct : create} busy={busy}>Guardar producto</Button>
        {currentId && <button type="button" className="link danger-link" disabled={busy} onClick={deleteProduct}>Eliminar producto</button>}
      </div>

      {variantsOpen && (
        <VariantsScreen rows={rows} setRows={setRows} productName={name.trim()} branchName={branch?.name ?? null}
          defaults={currentId ? { price: '', cost: '', min: '' } : { price, cost, min }}
          doneLabel={currentId ? 'Guardar variantes en el producto' : 'Listo'} busy={busy}
          onDone={currentId ? addVariants : () => setVariantsOpen(false)} onClose={() => setVariantsOpen(false)} />
      )}
      {variantId && currentId && (
        <VariantModal productId={currentId} businessId={businessId} variant={vars.find((v) => v.id === variantId) ?? null} cost={costs[variantId]} onClose={() => setVariantId(null)} reload={reload} />
      )}
      {moving && <MoveModal row={moving} onClose={() => setMoving(null)} reload={reload} />}
    </Modal>
  )
}

function VariantModal({ productId, businessId, variant, cost, onClose, reload }: {
  productId: string; businessId: string; variant: Var | null; cost: number | undefined; onClose: () => void; reload: () => Promise<void>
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

  const save = async () => {
    const p = parseMoney(price)
    const c = costStr.trim() === '' ? null : parseMoney(costStr)
    const m = Number(min)
    if (!sku.trim() || sku.length > 60) return err('Escribe el SKU (hasta 60 caracteres)')
    if (Number.isNaN(p)) return err('Escribe un precio de venta válido')
    if (c !== null && Number.isNaN(c)) return err('El costo no es válido')
    if (!Number.isInteger(m) || m < 0) return err('El mínimo debe ser un número entero (0 o más)')
    setBusy(true)
    try {
      if (variant?.id) {
        // AUD-73: variante y costo se guardan en una sola llamada (una sola
        // transacción en el servidor). Si el SKU choca, el servidor le agrega
        // -2, -3… y devuelve el SKU final.
        const { data, error } = await supabase.rpc('update_variant', {
          p_business: businessId, p_variant: variant.id, p_sku: sku.trim(), p_size: size.trim(),
          p_color: color.trim(), p_price: p, p_cost: c, p_min: m, p_active: active,
        })
        if (error) throw error
        if (data && data !== sku.trim()) ok(`Variante guardada. El SKU quedó como ${data} porque ya existía.`)
        else ok('Variante guardada')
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
    if (!(await confirm(`¿Eliminar la variante ${variant.sku}? Solo se puede si no tiene ventas, cambios, compras ni traspasos. Sus movimientos de inventario se borran con ella. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_variant', { p_business: businessId, p_variant: variant.id })
    setBusy(false)
    if (error) return err(saveError(error))
    bustCatalogCache(); ok('Variante eliminada'); await reload(); onClose()
  }

  return (
    <Modal title="Editar variante" onClose={onClose}>
      <div className="stack">
        <Field label="SKU / código de barras" hint="Único en este negocio.">
          <input value={sku} maxLength={60} onChange={(e) => setSku(e.target.value)} />
        </Field>
        <div className="row row-2">
          <Field label="Talla (opcional)"><input maxLength={30} value={size} onChange={(e) => setSize(e.target.value)} /></Field>
          <Field label="Color (opcional)"><input maxLength={40} value={color} onChange={(e) => setColor(e.target.value)} /></Field>
        </div>
        <div className="row row-2">
          <Field label="Precio de venta"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Costo" hint="Solo lo ve el dueño"><input inputMode="decimal" value={costStr} onChange={(e) => setCostStr(e.target.value)} /></Field>
        </div>
        <div className="row row-2">
          <Field label="Existencia mínima"><input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Variante activa</label>
        </div>
        <p className="muted">Cambiar precio o costo no altera ventas ya hechas.</p>
      </div>
      <div className="modal-foot">
        <Button onClick={save} busy={busy}>Guardar variante</Button>
        {isOwner && variant?.id && <button type="button" className="link" style={{ color: 'var(--err)' }} onClick={() => void deleteVariant()}>Eliminar variante</button>}
      </div>
    </Modal>
  )
}

function CategoriesModal({ cats, businessId, onClose, reload }: { cats: Cat[]; businessId: string; onClose: () => void; reload: () => Promise<void> }) {
  const { err, ok, confirm } = useUi()
  const [name, setName] = useState('')
  const [edits, setEdits] = useState<Record<string, string>>({})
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
  return (
    <Modal title="Categorías" onClose={onClose}>
      <div className="stack">
        <div className="row">
          <input placeholder="Nueva categoría (ej. Blusas, Fundas)" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <Button disabled={!name.trim()} busy={busy} onClick={async () => { if (await run(() => supabase.from('categories').insert({ business_id: businessId, name: name.trim() }), 'Categoría creada')) setName('') }}>Agregar</Button>
        </div>
        {cats.length === 0 && <p className="muted">Todavía no hay categorías.</p>}
        {cats.map((c) => (
          <div key={c.id} className="assign">
            <div className="row">
              <input value={edits[c.id] ?? c.name} maxLength={80} onChange={(e) => setEdits({ ...edits, [c.id]: e.target.value })} aria-label="Nombre de categoría" />
              {edits[c.id] !== undefined && edits[c.id].trim() && edits[c.id] !== c.name && (
                <Button variant="ghost" busy={busy} onClick={() => run(() => supabase.from('categories').update({ name: edits[c.id].trim() }).eq('id', c.id), 'Categoría renombrada')}>Guardar</Button>
              )}
              <button className="link" disabled={busy} onClick={() => run(() => supabase.from('categories').update({ is_active: !c.is_active }).eq('id', c.id), c.is_active ? 'Categoría desactivada' : 'Categoría reactivada')}>
                {c.is_active ? 'Desactivar' : 'Reactivar'}
              </button>
              <button className="link danger-link" disabled={busy} onClick={() => deleteCat(c)}>Eliminar</button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  )
}
