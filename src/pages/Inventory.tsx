import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { bustCatalogCache } from '../lib/catalogCache'
import { addToCart, cartItemCount, readCart } from '../lib/cart'
import { useBackToClose } from '../lib/backStack'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { Button, Field, Icon, Modal, PickerField, useUi } from '../ui/ui'
import { colorHex, colorLabel } from '../lib/colors'
import { productIcon } from '../lib/productIcon'

interface V { id: string; product_id: string; sku: string | null; size: string; color: string; min_stock: number; sale_price: number; is_active: boolean }
interface P { id: string; name: string }
export interface Row { id: string; productId: string; name: string; detail: string; sku: string | null; stock: number; min: number; price: number; active: boolean; size?: string; color?: string }
interface Mov { id: string; variant_id: string; movement_type: string; quantity_delta: number; quantity_after: number; note: string; created_by: string | null; created_at: string }

const TYPES: Record<string, string> = {
  initial: 'Inventario inicial', purchase_in: 'Entrada', adjustment: 'Ajuste', sale_out: 'Venta', sale_return_in: 'Devolución',
  sale_cancel_in: 'Cancelación de venta', transfer_out: 'Traspaso (salida)', transfer_in: 'Traspaso (entrada)', exchange_in: 'Cambio (entra)', exchange_out: 'Cambio (sale)',
}

export default function Inventory() {
  const { profile, isOwner, business, branch } = useAuth()
  const { err, ok } = useUi()
  // Modo venta: cuando el dueño entra desde "Ver catálogo" (?modo=venta),
  // Inventario se comporta como la vista del cajero para vender, sin tocar
  // la vista de administración del dueño. /catalogo sigue siendo para administrar.
  const [searchParams] = useSearchParams()
  const sellMode = searchParams.get('modo') === 'venta'
  const selling = !isOwner || sellMode
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [q, setQ] = useState('')
  const [filter, setFilter] = useState<'all' | 'low'>('all')
  const [tab, setTab] = useState<'stock' | 'moves'>('stock')
  const [action, setAction] = useState<Row | null>(null)
  const [moves, setMoves] = useState<Mov[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  // AUD-49: los movimientos se paginan de 100 en 100 (antes .limit(100) fijo).
  const [movesLimit, setMovesLimit] = useState(100)

  const load = useCallback(async () => {
    if (!business || !branch) return
    try {
      const [v, p, s] = await Promise.all([
        fetchAll<V>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,min_stock,sale_price,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
        fetchAll<P>((a, b) => supabase.from('products').select('id,name').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<{ variant_id: string; quantity: number }>((a, b) => supabase.from('stock_levels').select('variant_id,quantity').eq('branch_id', branch.id).order('variant_id').range(a, b)),
      ])
      const pm = new Map(p.map((x) => [x.id, x.name]))
      const sm = new Map(s.map((x) => [x.variant_id, x.quantity]))
      setRows(v.map((x) => ({
        id: x.id, productId: x.product_id, name: pm.get(x.product_id) ?? '', detail: [x.size, x.color].filter(Boolean).join(' · '), sku: x.sku,
        stock: sm.get(x.id) ?? 0, min: x.min_stock, price: x.sale_price ?? 0, active: x.is_active, size: x.size, color: x.color,
      })))
      if (isOwner && !sellMode) {
        const [m, pr] = await Promise.all([
          supabase.from('inventory_movements').select('id,variant_id,movement_type,quantity_delta,quantity_after,note,created_by,created_at').eq('branch_id', branch.id).order('created_at', { ascending: false }).order('id', { ascending: false }).range(0, movesLimit - 1),
          supabase.from('profiles').select('id,full_name,display_name'),
        ])
        if (m.error) throw m.error
        setMoves(m.data as Mov[])
        setNames(Object.fromEntries(((pr.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
      }
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [business, branch, isOwner, sellMode, err, movesLimit])
  useEffect(() => { void load() }, [load])

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const baseRows = useMemo(() => rows.filter((r) => (isOwner && !sellMode) || r.active), [rows, isOwner, sellMode])
  const units = useMemo(() => baseRows.reduce((s, r) => s + r.stock, 0), [baseRows])
  // La lista principal agrupa por modelo: una fila por producto, las variantes viven en su propia pantalla
  interface Group { id: string; name: string; rows: Row[]; stock: number; priceMin: number; priceMax: number; level: 'ok' | 'low' | 'out'; colors: string[]; sizes: string[] }
  const groups = useMemo(() => {
    const map = new Map<string, Group>()
    for (const r of baseRows) {
      const key = r.productId || r.name
      const g = map.get(key) ?? { id: key, name: r.name, rows: [], stock: 0, priceMin: Number.POSITIVE_INFINITY, priceMax: 0, level: 'ok' as const, colors: [], sizes: [] }
      g.rows.push(r); g.stock += r.stock
      g.priceMin = Math.min(g.priceMin, r.price); g.priceMax = Math.max(g.priceMax, r.price)
      map.set(key, g)
    }
    for (const g of map.values()) {
      if (g.priceMin === Number.POSITIVE_INFINITY) g.priceMin = 0
      g.level = g.stock <= 0 ? 'out' : g.rows.some((r) => r.stock <= r.min) ? 'low' : 'ok'
      // Desglose de colores y tallas con existencia; si el modelo está agotado, se muestran todas sus variantes
      const pool = g.rows.filter((r) => r.stock > 0)
      const src = pool.length > 0 ? pool : g.rows
      g.colors = [...new Set(src.map((r) => r.color ?? '').filter(Boolean))]
      g.sizes = [...new Set(src.map((r) => r.size ?? '').filter(Boolean))]
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [baseRows])
  const selected = selectedId ? groups.find((g) => g.id === selectedId) ?? null : null
  // Regresar del teléfono: del detalle de un modelo vuelve a la lista.
  useBackToClose(selected !== null, () => setSelectedId(null))
  const shownGroups = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean)
    return groups.filter((g) => (filter === 'low' ? g.level !== 'ok' : true)
      && terms.every((t) => g.rows.some((r) => norm(`${r.name} ${r.detail} ${r.sku ?? ''}`).includes(t))))
  }, [groups, q, filter])
  // Conteos de los filtros, ahora por modelo
  const lowGroups = groups.filter((g) => g.level === 'low').length
  const outGroups = groups.filter((g) => g.level === 'out').length
  const labelOf = (id: string) => { const r = rows.find((x) => x.id === id); return r ? `${r.name}${r.detail ? ` · ${r.detail}` : ''}` : '—' }

  // Carrito de Venta (se lee al entrar y se actualiza al agregar desde aquí)
  const [cartCount, setCartCount] = useState(0)
  useEffect(() => {
    if (!profile || !branch) { setCartCount(0); return }
    setCartCount(cartItemCount(readCart(profile.id, branch.id)))
  }, [profile, branch])

  // Desde el catálogo (cajero): llevar una variante al carrito de Venta sin salir de Inventario
  const addToSale = (r: Row) => {
    if (!profile || !branch || r.stock <= 0) return
    const inCart = readCart(profile.id, branch.id)?.lines.find((l) => l.variantId === r.id)?.qty ?? 0
    if (inCart + 1 > r.stock) { err(`Solo quedan ${r.stock} en existencia`); return }
    const cart = addToCart(profile.id, branch.id, { variantId: r.id, description: `${r.name}${r.detail ? ` · ${r.detail}` : ''}`, unitPrice: r.price })
    setCartCount(cartItemCount(cart))
    ok('Agregado a la venta')
  }

  if (!business || !branch) return null
  return (
    <div className="stack-lg">
      <div className="row between">
        <h1>Inventario · {branch.name}</h1>
        {isOwner && !sellMode && (
          <div className="tabs">
            <button className={tab === 'stock' ? 'tab on' : 'tab'} onClick={() => setTab('stock')}>Existencias</button>
            <button className={tab === 'moves' ? 'tab on' : 'tab'} onClick={() => setTab('moves')}>Movimientos</button>
          </div>
        )}
      </div>
      {sellMode && isOwner && (
        <div className="row between tabs-bar">
          <span className="role-chip">Modo venta</span>
          <Link className="link" to="/catalogo">Administrar productos</Link>
        </div>
      )}

      {tab === 'stock' ? selected ? (
        <>
          <button className="link" onClick={() => setSelectedId(null)} style={{ alignSelf: 'flex-start' }}>‹ Volver a Inventario</button>
          <div className="card inv-head">
            <span className="inv-photo"><Icon name={productIcon(selected.name)} size={22} /></span>
            <span className="grow">
              <h2>{selected.name}</h2>
              <p className="muted">{selected.rows.length} {selected.rows.length === 1 ? 'variante' : 'variantes'} · {selected.stock} piezas en total</p>
            </span>
            <span className="inv-price">{selected.priceMin === selected.priceMax ? money(selected.priceMin) : `${money(selected.priceMin)} – ${money(selected.priceMax)}`}</span>
          </div>
          <div className="inv-list">
            {selected.rows.map((r) => {
              const level = r.stock <= 0 ? 'out' : r.stock <= r.min ? 'low' : 'ok'
              const inner = (
                <>
                  <span className={`inv-stock ${level}`}><strong>{r.stock}</strong></span>
                  <span className="inv-main">
                    <strong>{r.detail || 'Única'}{!r.active && ' · Inactiva'}</strong>
                    <small>{r.sku ? `${r.sku} · ` : ''}Mín. {r.min}</small>
                  </span>
                  <span className="inv-side">
                    <span className="inv-price">{money(r.price)}</span>
                    {level !== 'ok' && (
                      <span className={`stock-chip ${level}`}>
                        {level === 'out' ? 'Sin existencias' : 'Existencia baja'}
                      </span>
                    )}
                  </span>
                  {isOwner && !sellMode && <span className="inv-chev" aria-hidden="true">›</span>}
                </>
              )
              return selling
                ? <div key={r.id} className="inv-row">{inner}<button type="button" className="btn btn-primary btn-sm inv-add" disabled={r.stock <= 0} onClick={() => addToSale(r)} aria-label={`Agregar ${r.name} ${r.detail} a la venta`}>Agregar</button></div>
                : <button key={r.id} className="inv-row" onClick={() => setAction(r)} aria-label={`Ajustar existencia de ${r.name} ${r.detail}`}>{inner}</button>
            })}
          </div>
          {isOwner && !sellMode && <p className="fine">Toca una variante para surtir, ajustar por conteo o hacer un traspaso.</p>}
          {selling && !sellMode && <p className="fine">Toca Agregar para llevar una variante a la venta.</p>}
        </>
      ) : (
        <>
          <div className="inv-summary">
            <div className="inv-stat"><strong>{units}</strong><small>Piezas</small></div>
            <div className="inv-stat"><strong>{groups.length}</strong><small>Modelos</small></div>
            <div className="inv-stat low"><strong>{lowGroups + outGroups}</strong><small>Por agotarse</small></div>
          </div>
          <div className="stack inv-tools">
            <input className="search" placeholder="Buscar producto, SKU o talla" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto por nombre, SKU o talla" />
            <div className="cat-chips">
              <button className={filter === 'all' ? 'cat-chip on' : 'cat-chip'} onClick={() => setFilter('all')}>Todo · {groups.length}</button>
              <button className={filter === 'low' ? 'cat-chip on' : 'cat-chip'} onClick={() => setFilter('low')}>Stock bajo · {lowGroups + outGroups}</button>
            </div>
          </div>
          {loading ? (
            <div className="stack" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
              ))}
            </div>
          ) : shownGroups.length === 0 ? (
            <div className="card"><p>{rows.length === 0 ? (isOwner ? 'Aún no hay productos. Créalos en Catálogo y luego registra su existencia aquí.' : 'Todavía no hay productos en este negocio.') : 'Sin resultados.'}</p></div>
          ) : (
            <div className="inv-list">
              {shownGroups.map((g) => (
                <button key={g.id} className="inv-row" onClick={() => setSelectedId(g.id)} aria-label={`Ver variantes de ${g.name}`}>
                  <span className="inv-photo"><Icon name={productIcon(g.name)} size={22} /></span>
                  <span className="inv-main">
                    <strong>{g.name}</strong>
                    <small>{g.rows.length} {g.rows.length === 1 ? 'variante' : 'variantes'}{g.sizes.length > 0 && ` · Tallas ${g.sizes.join(' · ')}`}</small>
                    {g.colors.length > 0 && (
                      <span className="inv-colors-row">
                        <span className="inv-colors-label">Colores</span>
                        <span className="inv-colors">
                          {g.colors.slice(0, 8).map((c) => <span key={c} className="color-dot" style={{ background: colorHex(c) }} title={colorLabel(c)} />)}
                          {g.colors.length > 8 && <span className="muted">+{g.colors.length - 8}</span>}
                        </span>
                      </span>
                    )}
                    <span className="inv-price">{g.priceMin === g.priceMax ? money(g.priceMin) : `${money(g.priceMin)} – ${money(g.priceMax)}`}</span>
                  </span>
                  <span className="inv-side">
                    <span className={`inv-count ${g.level}`}><strong>{g.stock}</strong><small>pzas</small></span>
                    <span className={`stock-chip ${g.level}`}>
                      {g.level === 'out' ? 'Sin existencias' : g.level === 'low' ? 'Por reponer' : 'En existencia'}
                    </span>
                  </span>
                  <span className="inv-chev" aria-hidden="true">›</span>
                </button>
              ))}
            </div>
          )}
          {shownGroups.length > 0 && !(sellMode && isOwner) && <p className="fine">Toca un modelo para ver sus variantes{selling && ' y agregarlas a la venta'}.</p>}
        </>
      ) : (
        <div className="stack">
          {moves.length === 0 && <div className="card"><p>Sin movimientos en esta sucursal.</p></div>}
          {moves.map((m) => (
            <div key={m.id} className="assign mov-row">
              <div className="row between"><strong>{labelOf(m.variant_id)}</strong><strong style={{ color: m.quantity_delta > 0 ? 'var(--ok)' : 'var(--err)' }}>{m.quantity_delta > 0 ? '+' : ''}{m.quantity_delta}</strong></div>
              <small className="muted">{TYPES[m.movement_type] ?? m.movement_type} · quedó en {m.quantity_after} · {dateTime(m.created_at)} · {m.created_by ? names[m.created_by] ?? '' : ''}</small>
              {m.note && <small>{m.note}</small>}
            </div>
          ))}
          {moves.length >= movesLimit && (
            <Button variant="ghost" onClick={() => setMovesLimit((n) => n + 100)}>Cargar más movimientos</Button>
          )}
        </div>
      )}
      {cartCount > 0 && (
        <Link className="fab btn btn-primary" to="/venta"><Icon name="cart" size={20} /> Ir a Venta · {cartCount}</Link>
      )}
      {action && <MoveModal row={action} onClose={() => setAction(null)} reload={load} />}
    </div>
  )
}

export function MoveModal({ row, onClose, reload }: { row: Row; onClose: () => void; reload: () => Promise<void> }) {
  const { branch, branchesOfBusiness } = useAuth()
  const { err, ok } = useUi()
  const [mode, setMode] = useState<'in' | 'adjust' | 'transfer'>('in')
  const [qty, setQty] = useState('')
  const [kind, setKind] = useState<'purchase_in' | 'initial'>('purchase_in')
  const [dest, setDest] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const key = useRef(crypto.randomUUID()) // si se reintenta tras un corte de internet, el servidor no repite el movimiento
  const others = branchesOfBusiness.filter((b) => b.id !== branch?.id && b.is_active)

  const submit = async () => {
    if (!branch) return
    const n = Number(qty)
    if (qty.trim() === '' || !Number.isInteger(n) || n < 0) return err('Escribe una cantidad entera')
    setBusy(true)
    try {
      if (mode === 'in') {
        if (n < 1) throw new Error('La cantidad debe ser 1 o más')
        const { error } = await supabase.rpc('adjust_stock', { p_branch: branch.id, p_variant: row.id, p_delta: n, p_type: kind, p_note: note.trim(), p_key: key.current })
        if (error) throw error
        ok(`Entrada registrada: +${n}`)
      } else if (mode === 'adjust') {
        const delta = n - row.stock
        if (delta === 0) throw new Error('El conteo coincide con la existencia actual: no hay nada que ajustar')
        if (note.trim().length < 3) throw new Error('Explica el motivo del ajuste')
        const { data, error } = await supabase.rpc('adjust_stock', { p_branch: branch.id, p_variant: row.id, p_delta: delta, p_type: 'adjustment', p_note: note.trim(), p_key: key.current })
        if (error) throw error
        ok(data === n ? `Existencia ajustada a ${n}` : `Ajustado, pero la existencia cambió mientras contabas: quedó en ${String(data)}`)
      } else {
        if (!dest) throw new Error('Elige la sucursal de destino')
        if (n < 1 || n > row.stock) throw new Error(`La cantidad debe estar entre 1 y ${row.stock}`)
        const { error } = await supabase.rpc('transfer_stock', { p_from: branch.id, p_to: dest, p_variant: row.id, p_qty: n, p_note: note.trim(), p_key: key.current })
        if (error) throw error
        ok(`Traspaso registrado: ${n}`)
      }
      // AUD-17: las existencias cambiaron; la caché del punto de venta se vacía.
      bustCatalogCache()
      await reload(); onClose()
    } catch (e) { err(errText(e)); setBusy(false) }
  }

  return (
    <Modal title={`${row.name}${row.detail ? ` · ${row.detail}` : ''}`} onClose={onClose}>
      <div className="stack">
        <p>Existencia actual en esta sucursal: <strong>{row.stock}</strong></p>
        <div className="tabs">
          <button className={mode === 'in' ? 'tab on' : 'tab'} onClick={() => setMode('in')}>Entrada</button>
          <button className={mode === 'adjust' ? 'tab on' : 'tab'} onClick={() => setMode('adjust')}>Ajuste por conteo</button>
          {others.length > 0 && <button className={mode === 'transfer' ? 'tab on' : 'tab'} onClick={() => setMode('transfer')}>Traspaso</button>}
        </div>
        {mode === 'in' && (
          <div className="field"><span>Tipo</span>
            <div className="pay-methods">
              <button type="button" className={kind === 'purchase_in' ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => setKind('purchase_in')}>Entrada de mercancía</button>
              <button type="button" className={kind === 'initial' ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => setKind('initial')}>Inventario inicial</button>
            </div>
          </div>
        )}
        {mode === 'transfer' && (
          <PickerField label="Enviar a" value={dest} onChange={setDest} options={[
            { value: '', label: 'Elige sucursal…' },
            ...others.map((b) => ({ value: b.id, label: b.name })),
          ]} />
        )}
        <Field label={mode === 'in' ? 'Cantidad que entra' : mode === 'adjust' ? 'Cantidad contada (total real)' : 'Cantidad a enviar'}>
          <input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} />
        </Field>
        <Field label={mode === 'adjust' ? 'Motivo (obligatorio)' : 'Nota (opcional)'}><input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Button onClick={submit} busy={busy}>{mode === 'in' ? 'Registrar entrada' : mode === 'adjust' ? 'Aplicar ajuste' : 'Registrar traspaso'}</Button>
        <p className="muted">El servidor registra quién lo hizo y no permite existencias negativas.</p>
      </div>
    </Modal>
  )
}
