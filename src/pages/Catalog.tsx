import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { errText } from '../lib/errors'
import { money, parseMoney } from '../lib/money'
import { Button, Field, Modal, useUi } from '../ui/ui'
import { MoveModal, type Row as StockRow } from './Inventory'

interface Cat { id: string; name: string; is_active: boolean }
interface Prod { id: string; name: string; brand: string; category_id: string | null; compatible_models: string[]; description: string; is_active: boolean }
interface Var { id: string; product_id: string; sku: string; size: string; color: string; sale_price: number; min_stock: number; is_active: boolean }
interface VRow { sku: string; size: string; color: string; price: string; cost: string; min: string; qty: string }

const NEW_CAT = '__new'
const blank = (): VRow => ({ sku: '', size: '', color: '', price: '', cost: '', min: '0', qty: '' })
const saveError = (e: unknown) =>
  e instanceof Error && /duplicate key|already exists/i.test(e.message) ? 'Ese SKU o nombre ya existe en este negocio' : errText(e)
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
    const n = `variante ${i + 1}`
    const sku = r.sku.trim()
    const price = parseMoney(r.price)
    const cost = r.cost.trim() === '' ? null : parseMoney(r.cost)
    const min = Number(r.min === '' ? '0' : r.min)
    const qty = Number(r.qty === '' ? '0' : r.qty)
    if (!sku) return { error: `Falta el SKU de la ${n}` }
    if (seen.has(sku.toLowerCase())) return { error: `El SKU ${sku} está repetido en el formulario` }
    seen.add(sku.toLowerCase())
    if (Number.isNaN(price)) return { error: `Escribe el precio de venta de la ${n}` }
    if (cost !== null && Number.isNaN(cost)) return { error: `El costo de la ${n} no es válido` }
    if (!Number.isInteger(min) || min < 0) return { error: `El mínimo de la ${n} debe ser un número entero` }
    if (!Number.isInteger(qty) || qty < 0) return { error: `La cantidad de la ${n} debe ser un número entero (0 o más)` }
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
        <div className="row">
          <Link className="btn btn-ghost" to="/inventario">Historial de movimientos</Link>
          <Button variant="ghost" onClick={() => setCatsOpen(true)}>Categorías</Button>
          <Button onClick={() => setEditing('new')}>Nuevo producto</Button>
        </div>
      </div>
      <p className="muted">Las existencias que ves son las de {branch ? <strong>{branch.name}</strong> : 'la sucursal elegida'}. Cambia de sucursal arriba para ver o cargar otra.</p>
      <div className="row">
        <input className="search" placeholder="Buscar por nombre, marca, modelo, SKU, talla o color" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={lowOnly} onChange={(e) => setLowOnly(e.target.checked)} /> Solo existencias bajas</label>
        <label className="check"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Ver inactivos</label>
      </div>
      {loading ? <p className="muted">Cargando…</p> : shown.length === 0 ? (
        <div className="card"><p>{prods.length === 0 ? 'Aún no hay productos. Crea el primero con “Nuevo producto”: ahí mismo agregas categoría, variantes y cantidades.' : 'Sin resultados.'}</p></div>
      ) : (
        <div className="grid">
          {shown.map((p) => {
            const pv = vars.filter((v) => v.product_id === p.id && v.is_active)
            const prices = pv.map((v) => v.sale_price)
            const total = totalOf(p.id)
            return (
              <button key={p.id} className="card card-btn" onClick={() => setEditing(p.id)}>
                <div className="row between"><strong>{p.name}</strong>{!p.is_active && <span className="badge">Inactivo</span>}</div>
                <small className="muted">{[p.brand, cats.find((c) => c.id === p.category_id)?.name].filter(Boolean).join(' · ') || 'Sin marca ni categoría'}</small>
                <small>{pv.length} variante(s){prices.length ? ` · ${money(Math.min(...prices))}${Math.min(...prices) !== Math.max(...prices) ? ` – ${money(Math.max(...prices))}` : ''}` : ''}</small>
                <div className="row between">
                  <span className="big">{total}</span>
                  <span className={isLow(p.id) ? 'chip' : 'chip on'} style={isLow(p.id) ? { background: '#fef3c7', color: 'var(--warn)' } : undefined}>{isLow(p.id) ? 'Hay existencias bajas' : 'En existencia'}</span>
                </div>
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

/** Variantes por talla/color: genera todas las combinaciones y permite capturar precio, costo, mínimo y cantidad inicial. */
function VariantRows({ rows, setRows, productName, branchName }: { rows: VRow[]; setRows: (r: VRow[]) => void; productName: string; branchName: string | null }) {
  const [sizes, setSizes] = useState('')
  const [colors, setColors] = useState('')
  const [price, setPrice] = useState('')
  const [cost, setCost] = useState('')
  const split = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean)

  const generate = () => {
    const S = split(sizes), C = split(colors)
    const out: VRow[] = []
    for (const s of S.length ? S : ['']) for (const c of C.length ? C : ['']) {
      if (rows.some((r) => r.size.toLowerCase() === s.toLowerCase() && r.color.toLowerCase() === c.toLowerCase() && (r.sku || r.price))) continue
      out.push({ ...blank(), size: s, color: c, price, cost, sku: autoSku(productName, s, c) })
    }
    setRows([...rows.filter((r) => r.sku || r.price || r.size || r.color), ...out])
    setSizes(''); setColors('')
  }
  const applyAll = () => setRows(rows.map((r) => ({ ...r, price: price || r.price, cost: cost || r.cost })))
  const set = (i: number, patch: Partial<VRow>) => setRows(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)))

  return (
    <div className="stack">
      <div className="card stack">
        <strong>Crear variantes rápido</strong>
        <div className="row">
          <Field label="Tallas (separadas por coma)"><input placeholder="S, M, L, XL" value={sizes} onChange={(e) => setSizes(e.target.value)} /></Field>
          <Field label="Colores (separados por coma)"><input placeholder="Rojo, Negro" value={colors} onChange={(e) => setColors(e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="Precio de venta (para todas)"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Costo (para todas)"><input inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} /></Field>
        </div>
        <div className="row">
          <Button variant="ghost" onClick={generate}>Crear combinaciones</Button>
          {rows.length > 0 && (price || cost) && <Button variant="ghost" onClick={applyAll}>Aplicar precio/costo a todas</Button>}
          <Button variant="ghost" onClick={() => setRows([...rows, blank()])}>+ Variante suelta</Button>
        </div>
        <small className="muted">Sin tallas ni colores se crea una sola variante. Después puedes ajustar cada una abajo.</small>
      </div>
      {rows.map((r, i) => (
        <div key={i} className="assign">
          <div className="row between"><strong>{[r.size, r.color].filter(Boolean).join(' · ') || `Variante ${i + 1}`}</strong><button className="icon-btn" aria-label="Quitar variante" onClick={() => setRows(rows.filter((_, k) => k !== i))}>✕</button></div>
          <div className="row">
            <Field label="Talla"><input maxLength={30} value={r.size} onChange={(e) => set(i, { size: e.target.value })} /></Field>
            <Field label="Color"><input maxLength={40} value={r.color} onChange={(e) => set(i, { color: e.target.value })} /></Field>
          </div>
          <Field label="SKU / código de barras">
            <div className="row"><input maxLength={60} value={r.sku} onChange={(e) => set(i, { sku: e.target.value })} />
              <Button type="button" variant="ghost" onClick={() => set(i, { sku: autoSku(productName, r.size, r.color) })}>Generar</Button></div>
          </Field>
          <div className="row">
            <Field label="Precio de venta"><input inputMode="decimal" value={r.price} onChange={(e) => set(i, { price: e.target.value })} /></Field>
            <Field label="Costo"><input inputMode="decimal" value={r.cost} onChange={(e) => set(i, { cost: e.target.value })} /></Field>
          </div>
          <div className="row">
            <Field label="Mínimo (aviso)"><input inputMode="numeric" value={r.min} onChange={(e) => set(i, { min: e.target.value })} /></Field>
            <Field label={branchName ? `Cantidad en ${branchName}` : 'Cantidad'}><input inputMode="numeric" placeholder="0" value={r.qty} disabled={!branchName} onChange={(e) => set(i, { qty: e.target.value })} /></Field>
          </div>
        </div>
      ))}
    </div>
  )
}

function ProductModal({ id, cats, prods, vars, costs, stock, businessId, onClose, reload }: {
  id: string | null; cats: Cat[]; prods: Prod[]; vars: Var[]; costs: Record<string, number>; stock: Record<string, number>
  businessId: string; onClose: () => void; reload: () => Promise<void>
}) {
  const { branch } = useAuth()
  const { err, ok } = useUi()
  const [currentId] = useState(id)
  const product = prods.find((p) => p.id === currentId) ?? null
  const [name, setName] = useState(product?.name ?? '')
  const [brand, setBrand] = useState(product?.brand ?? '')
  const [categoryId, setCategoryId] = useState(product?.category_id ?? '')
  const [newCat, setNewCat] = useState('')
  const [models, setModels] = useState(product?.compatible_models.join(', ') ?? '')
  const [description, setDescription] = useState(product?.description ?? '')
  const [active, setActive] = useState(product?.is_active ?? true)
  const [rows, setRows] = useState<VRow[]>(id ? [] : [blank()])
  const [busy, setBusy] = useState(false)
  const [variantId, setVariantId] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [moving, setMoving] = useState<StockRow | null>(null)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica el producto
  const myVars = vars.filter((v) => v.product_id === currentId)
  const modelsArr = models.split(',').map((s) => s.trim()).filter(Boolean)

  const create = async () => {
    if (!name.trim()) return err('Escribe el nombre del producto')
    if (categoryId === NEW_CAT && !newCat.trim()) return err('Escribe el nombre de la categoría nueva o elige otra')
    const built = buildVariants(rows)
    if ('error' in built) return err(built.error)
    if (built.variants.some((v) => Number(v.quantity) > 0) && !branch) return err('Elige una sucursal para registrar la cantidad inicial')
    setBusy(true)
    try {
      const { error } = await supabase.rpc('create_product', {
        p_business: businessId, p_branch: branch?.id ?? null, p_name: name.trim(), p_brand: brand.trim(),
        p_category: categoryId && categoryId !== NEW_CAT ? categoryId : null, p_new_category: categoryId === NEW_CAT ? newCat.trim() : '',
        p_models: modelsArr, p_description: description.trim(), p_variants: built.variants, p_product: null, p_key: key.current,
      })
      if (error) throw error
      ok('Producto registrado con sus variantes y existencias')
      await reload(); onClose()
    } catch (e) { err(saveError(e)); setBusy(false) }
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
      ok('Producto actualizado'); await reload()
    } catch (e) { err(saveError(e)) } finally { setBusy(false) }
  }

  const addVariants = async () => {
    const built = buildVariants(rows)
    if ('error' in built) return err(built.error)
    if (built.variants.some((v) => Number(v.quantity) > 0) && !branch) return err('Elige una sucursal para registrar la cantidad inicial')
    setBusy(true)
    try {
      const { error } = await supabase.rpc('create_product', {
        p_business: businessId, p_branch: branch?.id ?? null, p_name: null, p_brand: null, p_category: null, p_new_category: null,
        p_models: null, p_description: null, p_variants: built.variants, p_product: currentId, p_key: crypto.randomUUID(),
      })
      if (error) throw error
      ok('Variantes agregadas'); setRows([]); setAdding(false); await reload()
    } catch (e) { err(saveError(e)) } finally { setBusy(false) }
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
      {categoryId === NEW_CAT && <Field label="Nombre de la categoría nueva"><input maxLength={80} value={newCat} onChange={(e) => setNewCat(e.target.value)} autoFocus /></Field>}
    </>
  )

  return (
    <Modal title={currentId ? 'Producto' : 'Nuevo producto'} onClose={onClose}>
      <div className="stack-lg">
        <div className="stack">
          <Field label="Nombre"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="row">
            <Field label="Marca"><input maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} /></Field>
            <div style={{ flex: 1 }}>{categoryField}</div>
          </div>
          <Field label="Modelos compatibles (separados por coma)" hint="Para accesorios de celular. Ejemplo: iPhone 13, Galaxy A54"><input value={models} onChange={(e) => setModels(e.target.value)} /></Field>
          <Field label="Descripción (opcional)"><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          {currentId && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Producto activo (visible para vender)</label>}
          {currentId && <Button onClick={saveProduct} busy={busy}>Guardar producto</Button>}
        </div>

        {!currentId && (
          <section className="stack">
            <h3>Variantes y existencias</h3>
            <VariantRows rows={rows} setRows={setRows} productName={name} branchName={branch?.name ?? null} />
            <Button onClick={create} busy={busy}>Registrar producto</Button>
            <p className="muted">Todo se guarda junto: si algo falla (por ejemplo un SKU repetido), no queda nada a medias.</p>
          </section>
        )}

        {currentId && (
          <section className="stack">
            <div className="row between"><h3>Variantes y existencias</h3><Button variant="ghost" onClick={() => { setRows([blank()]); setAdding(true) }}>Agregar variantes</Button></div>
            {myVars.length === 0 && <p className="muted">Sin variantes todavía. Un producto no se puede vender hasta tener al menos una.</p>}
            {myVars.map((v) => {
              const cost = costs[v.id]
              const have = stock[v.id] ?? 0
              return (
                <div key={v.id} className="assign">
                  <div className="row between"><strong>{varLabel(v)}</strong>{!v.is_active && <span className="badge">Inactiva</span>}</div>
                  <small className="muted">SKU {v.sku} · Precio {money(v.sale_price)} · Costo {cost === undefined ? 'sin definir' : money(cost)}
                    {cost !== undefined && v.sale_price > 0 ? ` · Margen ${Math.round(((v.sale_price - cost) / v.sale_price) * 100)}%` : ''}</small>
                  <div className="row between">
                    <span>Existencia{branch ? ` en ${branch.name}` : ''}: <strong style={{ color: have <= v.min_stock ? 'var(--warn)' : undefined }}>{have}</strong> <small className="muted">(mínimo {v.min_stock})</small></span>
                    <div className="row">
                      <Button variant="ghost" onClick={() => setVariantId(v.id)}>Editar</Button>
                      {branch && <Button variant="ghost" onClick={() => setMoving({ id: v.id, name: name || product?.name || '', detail: varLabel(v), sku: v.sku, stock: have, min: v.min_stock, active: v.is_active })}>Existencia</Button>}
                    </div>
                  </div>
                </div>
              )
            })}
          </section>
        )}
      </div>

      {variantId && currentId && (
        <VariantModal productId={currentId} businessId={businessId} variant={vars.find((v) => v.id === variantId) ?? null} cost={costs[variantId]} onClose={() => setVariantId(null)} reload={reload} />
      )}
      {adding && currentId && (
        <Modal title="Agregar variantes" onClose={() => setAdding(false)}>
          <div className="stack">
            <VariantRows rows={rows} setRows={setRows} productName={name} branchName={branch?.name ?? null} />
            <Button onClick={addVariants} busy={busy}>Guardar variantes</Button>
          </div>
        </Modal>
      )}
      {moving && <MoveModal row={moving} onClose={() => setMoving(null)} reload={reload} />}
    </Modal>
  )
}

function VariantModal({ productId, businessId, variant, cost, onClose, reload }: {
  productId: string; businessId: string; variant: Var | null; cost: number | undefined; onClose: () => void; reload: () => Promise<void>
}) {
  const { profile } = useAuth()
  const { err, ok } = useUi()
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
      const row = { sku: sku.trim(), size: size.trim(), color: color.trim(), sale_price: p, min_stock: m, is_active: active }
      let vid = variant?.id
      if (vid) {
        const { error } = await supabase.from('product_variants').update(row).eq('id', vid)
        if (error) throw error
      } else {
        const { data, error } = await supabase.from('product_variants').insert({ business_id: businessId, product_id: productId, ...row }).select('id').single()
        if (error) throw error
        vid = (data as { id: string }).id
      }
      if (c !== null && c !== cost) {
        const { error } = await supabase.from('variant_costs').upsert(
          { variant_id: vid, business_id: businessId, cost_price: c, updated_by: profile?.id ?? null, updated_at: new Date().toISOString() },
          { onConflict: 'variant_id' })
        if (error) throw new Error(`La variante se guardó, pero no el costo: ${errText(error)}`)
      }
      ok('Variante guardada'); await reload(); onClose()
    } catch (e) { err(saveError(e)); setBusy(false); void reload() }
  }

  return (
    <Modal title="Editar variante" onClose={onClose}>
      <div className="stack">
        <Field label="SKU / código de barras" hint="Único en este negocio. Si usas lector de códigos, escribe aquí el mismo código que lee.">
          <input value={sku} maxLength={60} onChange={(e) => setSku(e.target.value)} autoFocus />
        </Field>
        <div className="row">
          <Field label="Talla (opcional)"><input maxLength={30} value={size} onChange={(e) => setSize(e.target.value)} /></Field>
          <Field label="Color (opcional)"><input maxLength={40} value={color} onChange={(e) => setColor(e.target.value)} /></Field>
        </div>
        <div className="row">
          <Field label="Precio de venta"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Field>
          <Field label="Costo" hint="Solo lo ve el dueño"><input inputMode="decimal" value={costStr} onChange={(e) => setCostStr(e.target.value)} /></Field>
        </div>
        <Field label="Existencia mínima (aviso de stock bajo)"><input inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
        <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Variante activa</label>
        <p className="muted">Cambiar el precio o el costo no altera ventas ya hechas: cada venta conserva el precio y costo de ese momento.</p>
        <Button onClick={save} busy={busy}>Guardar variante</Button>
      </div>
    </Modal>
  )
}

function CategoriesModal({ cats, businessId, onClose, reload }: { cats: Cat[]; businessId: string; onClose: () => void; reload: () => Promise<void> }) {
  const { err, ok } = useUi()
  const [name, setName] = useState('')
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const run = async (fn: () => PromiseLike<{ error: { message: string } | null }>, done: string) => {
    setBusy(true)
    const { error } = await fn()
    setBusy(false)
    if (error) return err(saveError(error))
    ok(done); await reload()
  }
  return (
    <Modal title="Categorías" onClose={onClose}>
      <div className="stack">
        <div className="row">
          <input placeholder="Nueva categoría (ej. Blusas, Fundas)" maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
          <Button disabled={!name.trim()} busy={busy} onClick={async () => { await run(() => supabase.from('categories').insert({ business_id: businessId, name: name.trim() }), 'Categoría creada'); setName('') }}>Agregar</Button>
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
            </div>
          </div>
        ))}
      </div>
    </Modal>
  )
}
