import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { fetchAll, norm } from '../lib/fetchAll'
import { bustCatalogCache } from '../lib/catalogCache'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney, round2 } from '../lib/money'
import { todayLocal } from '../lib/dates'
import { Button, Field, Modal, PickerField, useUi } from '../ui/ui'

interface Supplier { id: string; name: string; phone: string; notes: string; is_active: boolean }
interface Purchase { id: string; supplier_id: string | null; invoice_ref: string; purchase_date: string; total: number; note: string; status: string; created_at: string }
interface Item { id: string; variant_id: string; quantity: number; unit_cost: number; line_total: number }
interface Opt { id: string; label: string; sku: string | null; cost: number | null }

export default function Purchases() {
  const { business, branch, isOwner } = useAuth()
  const { err } = useUi()
  const [tab, setTab] = useState<'purchases' | 'suppliers'>('purchases')
  const [suppliers, setSuppliers] = useState<Supplier[]>([])
  const [purchases, setPurchases] = useState<Purchase[]>([])
  const [pieces, setPieces] = useState<Map<string, number>>(new Map())
  const [options, setOptions] = useState<Opt[]>([])
  const [loading, setLoading] = useState(true)
  const [newPurchase, setNewPurchase] = useState(false)
  const [detail, setDetail] = useState<Purchase | null>(null)
  const [editSupplier, setEditSupplier] = useState<string | 'new' | null>(null)

  const load = useCallback(async () => {
    if (!business || !branch) return
    try {
      const [s, p, v, pr, k] = await Promise.all([
        fetchAll<Supplier>((a, b) => supabase.from('suppliers').select('id,name,phone,notes,is_active').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<Purchase>((a, b) => supabase.from('purchases').select('id,supplier_id,invoice_ref,purchase_date,total,note,status,created_at').eq('branch_id', branch.id).order('created_at', { ascending: false }).order('id', { ascending: false }).range(a, b)),
        fetchAll<{ id: string; product_id: string; sku: string | null; size: string; color: string; is_active: boolean }>((a, b) => supabase.from('product_variants').select('id,product_id,sku,size,color,is_active').eq('business_id', business.id).order('sku').order('id').range(a, b)),
        fetchAll<{ id: string; name: string }>((a, b) => supabase.from('products').select('id,name').eq('business_id', business.id).order('name').order('id').range(a, b)),
        fetchAll<{ variant_id: string; cost_price: number }>((a, b) => supabase.from('variant_costs').select('variant_id,cost_price').eq('business_id', business.id).order('variant_id').range(a, b)),
      ])
      const names = new Map(pr.map((x) => [x.id, x.name]))
      const costs = new Map(k.map((x) => [x.variant_id, Number(x.cost_price)]))
      setSuppliers(s)
      setPurchases(p.map((x) => ({ ...x, total: Number(x.total) })))
      // Piezas por compra: una sola lectura adicional sobre purchase_items
      // (solo de las compras de esta sucursal) para mostrar "N pzas" en la tarjeta.
      if (p.length > 0) {
        const it = await fetchAll<{ purchase_id: string; quantity: number }>((a, b) => supabase.from('purchase_items').select('purchase_id,quantity').in('purchase_id', p.map((x) => x.id)).order('purchase_id').range(a, b))
        const m = new Map<string, number>()
        it.forEach((x) => m.set(x.purchase_id, (m.get(x.purchase_id) ?? 0) + Number(x.quantity)))
        setPieces(m)
      } else setPieces(new Map())
      setOptions(v.filter((x) => x.is_active).map((x) => ({
        id: x.id, sku: x.sku, cost: costs.get(x.id) ?? null,
        label: `${names.get(x.product_id) ?? ''}${[x.size, x.color].filter(Boolean).length ? ` · ${[x.size, x.color].filter(Boolean).join(' · ')}` : ''}`,
      })))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [business, branch, err])
  useEffect(() => { void load() }, [load])

  const supplierName = (id: string | null) => suppliers.find((s) => s.id === id)?.name ?? 'Sin proveedor'
  if (!business || !branch) return null
  return (
    <div className="stack-lg">
      <h1>Compras · {branch.name}</h1>
      {/* Pestañas y botón principal en una sola fila (clase tabs-bar: ver CSS
          a agregar; el estilo en línea es el respaldo hasta que se agregue). */}
      <div className="row between tabs-bar" style={{ flexDirection: 'row', flexWrap: 'nowrap' }}>
        <div className="tabs" style={{ flex: '1 1 auto', minWidth: 0 }}>
          <button className={tab === 'purchases' ? 'tab on' : 'tab'} onClick={() => setTab('purchases')}>Compras</button>
          <button className={tab === 'suppliers' ? 'tab on' : 'tab'} onClick={() => setTab('suppliers')}>Proveedores</button>
        </div>
        {tab === 'purchases' ? <Button onClick={() => setNewPurchase(true)}>+ Nueva compra</Button> : <Button onClick={() => setEditSupplier('new')}>+ Nuevo proveedor</Button>}
      </div>

      {loading ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : tab === 'purchases' ? (
        purchases.length === 0 ? (
          <div className="card empty-state">
            <p>Todavía no hay compras en esta sucursal. Cada compra suma existencias y puede actualizar el costo de los productos.</p>
            <Button onClick={() => setNewPurchase(true)}>+ Nueva compra</Button>
          </div>
        ) : (
          <div className="stack">
            {purchases.map((p) => (
              <button key={p.id} className="assign card-btn" style={{ textAlign: 'left' }} onClick={() => setDetail(p)}>
                <div className="row between"><strong>{supplierName(p.supplier_id)}{p.status === 'voided' ? <span className="badge"> Anulada</span> : ''}</strong><strong className="amt-accent">{money(p.total)}</strong></div>
                <small className="muted">{p.purchase_date}{p.invoice_ref ? ` · Factura ${p.invoice_ref}` : ''} · {pieces.get(p.id) ?? 0} pzas</small>
                <small className="muted">registrada {dateTime(p.created_at)}</small>
              </button>
            ))}
          </div>
        )
      ) : suppliers.length === 0 ? (
        <div className="card empty-state">
          <p>Aún no hay proveedores. Agrégalos para llevar el historial de tus compras.</p>
          <Button onClick={() => setEditSupplier('new')}>+ Nuevo proveedor</Button>
        </div>
      ) : (
        <div className="grid">
          {suppliers.map((s) => (
            <button key={s.id} className="card card-btn" onClick={() => setEditSupplier(s.id)}>
              <div className="row between"><strong>{s.name}</strong>{!s.is_active && <span className="badge">Inactivo</span>}</div>
              {s.phone ? (
                // Acceso rápido: marca al tocar sin abrir el modal de edición.
                // Es un span (no un <a>) porque la tarjeta ya es un <button>.
                <span className="link" style={{ alignSelf: 'flex-start' }} aria-label={`Llamar a ${s.name}`} onClick={(e) => { e.stopPropagation(); window.location.href = `tel:${s.phone.replace(/[^+\d]/g, '')}` }}>{s.phone}</span>
              ) : <small className="muted">Sin teléfono</small>}
              {s.notes && <small className="muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{s.notes}</small>}
              <small>{purchases.filter((p) => p.supplier_id === s.id).length} compra(s) recientes</small>
            </button>
          ))}
        </div>
      )}

      {newPurchase && <NewPurchase branchId={branch.id} suppliers={suppliers.filter((s) => s.is_active)} options={options} onClose={() => setNewPurchase(false)} onDone={() => { setNewPurchase(false); void load() }} />}
      {detail && <PurchaseDetail purchase={detail} supplier={supplierName(detail.supplier_id)} options={options} isOwner={isOwner} onClose={() => setDetail(null)} onVoided={() => { setDetail(null); void load() }} />}
      {editSupplier && <SupplierModal supplier={suppliers.find((s) => s.id === editSupplier) ?? null} businessId={business.id} onClose={() => setEditSupplier(null)} reload={load} />}
    </div>
  )
}

function SupplierModal({ supplier, businessId, onClose, reload }: { supplier: Supplier | null; businessId: string; onClose: () => void; reload: () => Promise<void> }) {
  const { isOwner } = useAuth()
  const { err, ok, confirm } = useUi()
  const [name, setName] = useState(supplier?.name ?? '')
  const [phone, setPhone] = useState(supplier?.phone ?? '')
  const [notes, setNotes] = useState(supplier?.notes ?? '')
  const [active, setActive] = useState(supplier?.is_active ?? true)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!name.trim()) return err('Escribe el nombre del proveedor')
    setBusy(true)
    const row = { name: name.trim(), phone: phone.trim(), notes: notes.trim(), is_active: active }
    const { error } = supplier
      ? await supabase.from('suppliers').update(row).eq('id', supplier.id)
      : await supabase.from('suppliers').insert({ business_id: businessId, ...row })
    setBusy(false)
    if (error) return err(/duplicate/i.test(error.message) ? 'Ya existe un proveedor con ese nombre' : errText(error))
    ok('Proveedor guardado'); await reload(); onClose()
  }
  /** AUD-44: eliminar el proveedor (solo el dueño, solo sin compras). */
  const deleteSupplier = async () => {
    if (!supplier) return
    if (!(await confirm(`¿Eliminar al proveedor «${supplier.name}»? Solo se puede si no tiene compras registradas. No se puede deshacer.`, { confirmText: 'Eliminar', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('delete_supplier', { p_business: businessId, p_supplier: supplier.id })
    setBusy(false)
    if (error) return err(errText(error))
    ok('Proveedor eliminado'); await reload(); onClose()
  }
  return (
    <Modal title={supplier ? 'Proveedor' : 'Nuevo proveedor'} onClose={onClose}>
      <div className="stack">
        <div className="row row-2">
          <Field label="Nombre"><input maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Teléfono"><input inputMode="tel" maxLength={30} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
        </div>
        {/* Notas como textarea de 2 filas. OJO: index.css no tiene regla base
            para textarea (solo la de inputs); el estilo en línea es el
            respaldo hasta agregar la regla .field textarea del reporte. */}
        <Field label="Notas"><textarea rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} style={{ minHeight: 44, padding: '.5rem .8rem', border: '1px solid #DCD2C6', borderRadius: 10, fontSize: '.98rem', fontWeight: 500, background: '#fff', color: 'var(--ink)', width: '100%', fontFamily: 'inherit', resize: 'vertical' }} /></Field>
        {supplier && <label className="check"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Proveedor activo</label>}
      </div>
      <div className="modal-foot">
        <Button onClick={save} busy={busy}>Guardar proveedor</Button>
        {isOwner && supplier && <button type="button" className="link" style={{ color: 'var(--err)' }} onClick={() => void deleteSupplier()}>Eliminar proveedor</button>}
      </div>
    </Modal>
  )
}

function PurchaseDetail({ purchase, supplier, options, isOwner, onClose, onVoided }: { purchase: Purchase; supplier: string; options: Opt[]; isOwner: boolean; onClose: () => void; onVoided: () => void }) {
  const { err, ok, confirm } = useUi()
  const [items, setItems] = useState<Item[] | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    supabase.from('purchase_items').select('id,variant_id,quantity,unit_cost,line_total').eq('purchase_id', purchase.id).order('id')
      .then(({ data, error }) => { if (error) err(errText(error)); else setItems(data as Item[]) })
  }, [purchase.id, err])
  /** AUD-04: anular la compra revierte el stock y marca la compra como
   *  anulada. Si el stock ya se vendió, la anulación falla sin dejar nada
   *  a medias. Los costos de variante no se revierten. */
  const voidPurchase = async () => {
    if (!(await confirm('¿Anular esta compra? Se descuentan del inventario las unidades que entraron con ella y los costos vuelven a los de la compra anterior vigente.', { confirmText: 'Anular compra', danger: true }))) return
    setBusy(true)
    const { error } = await supabase.rpc('void_purchase', { p_purchase: purchase.id })
    setBusy(false)
    if (error) return err(errText(error))
    bustCatalogCache()
    ok('Compra anulada: el inventario ya se actualizó')
    onVoided()
  }
  return (
    <Modal title="Detalle de compra" onClose={onClose}>
      <div className="stack">
        <p><strong>{supplier}</strong> · {purchase.purchase_date}{purchase.invoice_ref ? ` · Factura ${purchase.invoice_ref}` : ''}{purchase.status === 'voided' ? <span className="badge"> Anulada</span> : ''}</p>
        {purchase.note && <p className="muted">{purchase.note}</p>}
        {!items ? (
          <div className="stack" aria-hidden="true">
            {[0, 1].map((i) => (
              <div key={i} className="assign"><span className="skel skel-a" /><span className="skel skel-b" /></div>
            ))}
          </div>
        ) : items.map((i) => (
          <div key={i.id} className="assign">
            <div className="row between"><span>{options.find((o) => o.id === i.variant_id)?.label ?? 'Producto'}</span><strong>{money(Number(i.line_total))}</strong></div>
            <small className="muted">{i.quantity} × {money(Number(i.unit_cost))}</small>
          </div>
        ))}
        <div className="trow total"><span>Total</span><span>{money(purchase.total)}</span></div>
        {isOwner && purchase.status !== 'voided' && (
          <button type="button" className="link" style={{ color: 'var(--err)', alignSelf: 'flex-start' }} onClick={() => void voidPurchase()} disabled={busy}>Anular compra</button>
        )}
      </div>
    </Modal>
  )
}

interface Line { variantId: string; label: string; qty: string; cost: string }

function NewPurchase({ branchId, suppliers, options, onClose, onDone }: {
  branchId: string; suppliers: Supplier[]; options: Opt[]; onClose: () => void; onDone: () => void
}) {
  const { err, ok } = useUi()
  const [supplier, setSupplier] = useState('')
  const [date, setDate] = useState(todayLocal())
  const [ref, setRef] = useState('')
  const [note, setNote] = useState('')
  const [updateCosts, setUpdateCosts] = useState(true)
  const [lines, setLines] = useState<Line[]>([])
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica la compra

  const found = useMemo(() => {
    const terms = norm(q).split(/\s+/).filter(Boolean)
    if (terms.length === 0) return []
    return options.filter((o) => terms.every((t) => norm(`${o.label} ${o.sku ?? ''}`).includes(t))).slice(0, 8)
  }, [q, options])

  const parsed = lines.map((l) => ({ ...l, n: Number(l.qty), c: parseMoney(l.cost) }))
  const total = round2(parsed.reduce((s, l) => s + (Number.isInteger(l.n) && l.n > 0 && !Number.isNaN(l.c) ? l.n * l.c : 0), 0))
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, k) => (k === i ? { ...l, ...patch } : l)))

  const submit = async () => {
    if (lines.length === 0) return err('Agrega al menos un producto')
    if (parsed.some((l) => !Number.isInteger(l.n) || l.n < 1 || Number.isNaN(l.c))) return err('Revisa cantidades (enteras, 1 o más) y costos de cada línea')
    setBusy(true)
    const { error } = await supabase.rpc('create_purchase', {
      p_branch: branchId, p_supplier: supplier || null, p_date: date, p_ref: ref.trim(), p_note: note.trim(), p_update_costs: updateCosts, p_key: key.current,
      p_items: parsed.map((l) => ({ variant_id: l.variantId, quantity: l.n, unit_cost: l.c })),
    })
    setBusy(false)
    if (error) return err(errText(error))
    bustCatalogCache()
    ok('Compra registrada: las existencias ya se actualizaron'); onDone()
  }

  return (
    <Modal title="Nueva compra" onClose={onClose}>
      <div className="stack">
        <div className="row row-2">
          <PickerField label="Proveedor" value={supplier} onChange={setSupplier} options={[
            { value: '', label: 'Sin proveedor' },
            ...suppliers.map((s) => ({ value: s.id, label: s.name })),
          ]} />
          <Field label="Fecha"><input type="date" value={date} max={todayLocal()} onChange={(e) => setDate(e.target.value)} /></Field>
        </div>
        <div className="row row-2">
          <Field label="Factura o referencia"><input maxLength={60} value={ref} onChange={(e) => setRef(e.target.value)} /></Field>
          <Field label="Nota"><input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>

        <h3>Productos comprados</h3>
        <input className="search" placeholder="Buscar producto o SKU" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto por nombre o SKU" />
        {found.map((o) => (
          <button key={o.id} className="assign card-btn" style={{ textAlign: 'left' }} onClick={() => {
            if (!lines.some((l) => l.variantId === o.id)) setLines([...lines, { variantId: o.id, label: o.label, qty: '1', cost: o.cost === null ? '' : String(o.cost) }])
            setQ('')
          }}>
            <strong>{o.label}</strong><small className="muted">{[o.sku ? `SKU ${o.sku}` : null, o.cost !== null ? `costo actual ${money(o.cost)}` : null].filter(Boolean).join(' · ')}</small>
          </button>
        ))}
        {options.length === 0 && <p className="muted">Primero crea productos en el Catálogo.</p>}
        {lines.map((l, i) => (
          <div key={l.variantId} className="assign">
            <div className="row between"><strong>{l.label}</strong><button className="icon-btn" aria-label="Quitar" onClick={() => setLines(lines.filter((_, k) => k !== i))}>✕</button></div>
            <div className="row row-2">
              <Field label="Cantidad"><input inputMode="numeric" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} /></Field>
              <Field label="Costo unitario"><input inputMode="decimal" value={l.cost} onChange={(e) => setLine(i, { cost: e.target.value })} /></Field>
            </div>
          </div>
        ))}
        <label className="check"><input type="checkbox" checked={updateCosts} onChange={(e) => setUpdateCosts(e.target.checked)} /> Actualizar el costo de estos productos <small className="muted">(solo afecta ventas futuras)</small></label>
        <div className="total-box"><span>Total de la compra</span><strong>{money(total)}</strong></div>
      </div>
      <div className="modal-foot">
        <Button onClick={submit} busy={busy}>Registrar compra</Button>
      </div>
    </Modal>
  )
}
