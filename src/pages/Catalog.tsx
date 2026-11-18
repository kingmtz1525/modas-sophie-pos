import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { errText } from '../lib/errors'
import { money, parseMoney } from '../lib/money'
import { Button, Field, Modal, useUi } from '../ui/ui'

interface Cat { id: string; name: string; is_active: boolean }
interface Prod { id: string; name: string; brand: string; category_id: string | null; compatible_models: string[]; description: string; is_active: boolean }
interface Var { id: string; product_id: string; sku: string; size: string; color: string; sale_price: number; min_stock: number; is_active: boolean }

const saveError = (e: unknown) =>
  e instanceof Error && /duplicate key|already exists/i.test(e.message) ? 'Ese SKU o nombre ya existe en este negocio' : errText(e)
const varLabel = (v: Var) => [v.size, v.color].filter(Boolean).join(' · ') || 'Única'

export default function Catalog() {
  const { business } = useAuth()
  const { err } = useUi()
  const [cats, setCats] = useState<Cat[]>([])
  const [prods, setProds] = useState<Prod[]>([])
  const [vars, setVars] = useState<Var[]>([])
  const [costs, setCosts] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [inactive, setInactive] = useState(false)
  const [editing, setEditing] = useState<string | 'new' | null>(null)
  const [catsOpen, setCatsOpen] = useState(false)

  const load = useCallback(async () => {
    if (!business) return
    try {
      const [c, p, v, k] = await Promise.all([
        fetchAll<Cat>((a, b) => supabase.from('categories').select('id,name,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Prod>((a, b) => supabase.from('products').select('id,name,brand,category_id,compatible_models,description,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Var>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,sale_price,min_stock,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
        fetchAll<{ variant_id: string; cost_price: number }>((a, b) => supabase.from('variant_costs').select('variant_id,cost_price').eq('business_id', business.id).order('variant_id').range(a, b)),
      ])
      setCats(c); setProds(p); setVars(v.map((x) => ({ ...x, sale_price: Number(x.sale_price) })))
      setCosts(Object.fromEntries(k.map((x) => [x.variant_id, Number(x.cost_price)])))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [business, err])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean)
    return prods.filter((p) => {
      if (!inactive && !p.is_active) return false
      if (terms.length === 0) return true
      const text = norm(`${p.name} ${p.brand} ${p.compatible_models.join(' ')} ${vars.filter((v) => v.product_id === p.id).map((v) => `${v.sku} ${v.size} ${v.color}`).join(' ')}`)
      return terms.every((t) => text.includes(t))
    })
  }, [prods, vars, q, inactive])

  if (!business) return null
  return (
    <div className="stack-lg">
      <div className="row between">
        <h1>Catálogo · {business.name}</h1>
        <div className="row">
          <Button variant="ghost" onClick={() => setCatsOpen(true)}>Categorías</Button>
          <Button onClick={() => setEditing('new')}>Nuevo producto</Button>
        </div>
      </div>
      <div className="row">
        <input className="search" placeholder="Buscar por nombre, marca, modelo, SKU, talla o color" value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="check"><input type="checkbox" checked={inactive} onChange={(e) => setInactive(e.target.checked)} /> Ver inactivos</label>
      </div>
      {loading ? <p className="muted">Cargando…</p> : shown.length === 0 ? (
        <div className="card"><p>{prods.length === 0 ? 'Aún no hay productos. Crea el primero con “Nuevo producto”.' : 'Sin resultados.'}</p></div>
      ) : (
        <div className="grid">
          {shown.map((p) => {
            const pv = vars.filter((v) => v.product_id === p.id && v.is_active)
            const prices = pv.map((v) => v.sale_price)
            return (
              <button key={p.id} className="card card-btn" onClick={() => setEditing(p.id)}>
                <div className="row between"><strong>{p.name}</strong>{!p.is_active && <span className="badge">Inactivo</span>}</div>
                <small className="muted">{[p.brand, cats.find((c) => c.id === p.category_id)?.name].filter(Boolean).join(' · ') || 'Sin marca ni categoría'}</small>
                <small>{pv.length} variante(s){prices.length ? ` · ${money(Math.min(...prices))}${Math.min(...prices) !== Math.max(...prices) ? ` – ${money(Math.max(...prices))}` : ''}` : ''}</small>
              </button>
            )
          })}
        </div>
      )}
      {editing && (
        <ProductModal id={editing === 'new' ? null : editing} cats={cats} prods={prods} vars={vars} costs={costs} businessId={business.id}
          onClose={() => setEditing(null)} reload={load} />
      )}
      {catsOpen && <CategoriesModal cats={cats} businessId={business.id} onClose={() => setCatsOpen(false)} reload={load} />}
    </div>
  )
}

function ProductModal({ id, cats, prods, vars, costs, businessId, onClose, reload }: {
  id: string | null; cats: Cat[]; prods: Prod[]; vars: Var[]; costs: Record<string, number>; businessId: string
  onClose: () => void; reload: () => Promise<void>
}) {
  const { err, ok } = useUi()
  const [currentId, setCurrentId] = useState(id)
  const product = prods.find((p) => p.id === currentId) ?? null
  const [name, setName] = useState(product?.name ?? '')
  const [brand, setBrand] = useState(product?.brand ?? '')
  const [categoryId, setCategoryId] = useState(product?.category_id ?? '')
  const [models, setModels] = useState(product?.compatible_models.join(', ') ?? '')
  const [description, setDescription] = useState(product?.description ?? '')
  const [active, setActive] = useState(product?.is_active ?? true)
  const [busy, setBusy] = useState(false)
  const [variantId, setVariantId] = useState<string | 'new' | null>(null)
  const myVars = vars.filter((v) => v.product_id === currentId)

  const save = async () => {
    if (!name.trim()) return err('Escribe el nombre del producto')
    const payload = {
      name: name.trim(), brand: brand.trim(), category_id: categoryId || null, description: description.trim(), is_active: active,
      compatible_models: models.split(',').map((s) => s.trim()).filter(Boolean),
    }
    setBusy(true)
    try {
      if (currentId) {
        const { error } = await supabase.from('products').update(payload).eq('id', currentId)
        if (error) throw error
        ok('Producto actualizado')
      } else {
        const { data, error } = await supabase.from('products').insert({ business_id: businessId, ...payload }).select('id').single()
        if (error) throw error
        setCurrentId((data as { id: string }).id)
        ok('Producto creado: ahora agrega sus variantes (talla, color, precio)')
      }
      await reload()
    } catch (e) { err(saveError(e)) } finally { setBusy(false) }
  }

  return (
    <Modal title={currentId ? 'Producto' : 'Nuevo producto'} onClose={onClose}>
      <div className="stack-lg">
        <div className="stack">
          <Field label="Nombre"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div className="row">
            <Field label="Marca"><input maxLength={80} value={brand} onChange={(e) => setBrand(e.target.value)} /></Field>
            <Field label="Categoría">
              <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)}>
                <option value="">Sin categoría</option>
                {cats.filter((c) => c.is_active || c.id === categoryId).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </Field>
          </div>
          <Field label="Modelos compatibles (separados por coma)" hint="Para accesorios de celular. Ejemplo: iPhone 13, Galaxy A54"><input value={models} onChange={(e) => setModels(e.target.value)} /></Field>
          <Field label="Descripción (opcional)"><input maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
          <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Producto activo (visible para vender)</label>
          <Button onClick={save} busy={busy}>{currentId ? 'Guardar producto' : 'Crear producto'}</Button>
        </div>

        {currentId && (
          <section className="stack">
            <div className="row between"><h3>Variantes</h3><Button variant="ghost" onClick={() => setVariantId('new')}>Agregar variante</Button></div>
            {myVars.length === 0 && <p className="muted">Sin variantes todavía. Un producto no se puede vender hasta tener al menos una.</p>}
            {myVars.map((v) => {
              const cost = costs[v.id]
              return (
                <button key={v.id} className="assign card-btn" onClick={() => setVariantId(v.id)} style={{ textAlign: 'left' }}>
                  <div className="row between"><strong>{varLabel(v)}</strong>{!v.is_active && <span className="badge">Inactiva</span>}</div>
                  <small className="muted">SKU {v.sku} · Precio {money(v.sale_price)} · Costo {cost === undefined ? 'sin definir' : money(cost)}
                    {cost !== undefined && v.sale_price > 0 ? ` · Margen ${Math.round(((v.sale_price - cost) / v.sale_price) * 100)}%` : ''} · Mínimo {v.min_stock}</small>
                </button>
              )
            })}
          </section>
        )}
      </div>
      {variantId && currentId && (
        <VariantModal productId={currentId} businessId={businessId} variant={variantId === 'new' ? null : vars.find((v) => v.id === variantId) ?? null}
          cost={variantId === 'new' ? undefined : costs[variantId]} onClose={() => setVariantId(null)} reload={reload} />
      )}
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
    <Modal title={variant ? 'Editar variante' : 'Nueva variante'} onClose={onClose}>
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
