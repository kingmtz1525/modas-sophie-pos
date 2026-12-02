import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { branchKey, readJson, writeJson } from '../lib/storage'
import { money, round2 } from '../lib/money'
import { Button, Field, Modal, useUi } from '../ui/ui'
import { usePosData, type VariantRow } from './data'
import PayModal, { type Cart } from './PayModal'
import Ticket from './Ticket'

const newCart = (): Cart => ({ lines: [], customerId: null, note: '', discount: 0, key: crypto.randomUUID() })

export default function Pos() {
  const { profile, branch, canDiscount } = useAuth()
  const data = usePosData()
  const { err } = useUi()
  const cartKey = profile && branch ? branchKey(profile.id, branch.id, 'cart') : null
  // El carrito vive por empleado y sucursal; sobrevive a bloqueos y recargas, y se borra al cambiar de sucursal o cerrar sesión.
  const [cart, setCart] = useState<Cart>(() => (cartKey && readJson<Cart>(cartKey)) || newCart())
  useEffect(() => { if (cartKey) writeJson(cartKey, cart); window.dispatchEvent(new Event('pos-cart-changed')) }, [cart, cartKey])
  const [q, setQ] = useState('')
  const [quick, setQuick] = useState(false)
  const [paying, setPaying] = useState(false)
  const [ticket, setTicket] = useState<{ saleId: string; customerName: string | null } | null>(null)
  // Descuento por línea: solo se abre el campo de la línea que se toca, el resto del carrito queda en una sola fila por producto
  const [discId, setDiscId] = useState<string | null>(null)

  const results = useMemo(() => {
    const tokens = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return []
    return data.rows.filter((r) => tokens.every((t) => r.haystack.includes(t))).slice(0, 30)
  }, [q, data.rows])
  // Sin buscar nada, muestra los primeros productos con existencias para vender en un toque
  const suggested = useMemo(() => {
    const inStock = data.rows.filter((r) => (data.stock[r.id] ?? 0) > 0)
    return (inStock.length > 0 ? inStock : data.rows).slice(0, 8)
  }, [data.rows, data.stock])

  const add = (v: VariantRow) => {
    setCart((c) => {
      const i = c.lines.findIndex((l) => l.variantId === v.id)
      if (i >= 0) { const lines = [...c.lines]; lines[i] = { ...lines[i], qty: lines[i].qty + 1 }; return { ...c, lines } }
      return { ...c, lines: [...c.lines, { id: crypto.randomUUID(), variantId: v.id, description: v.label, unitPrice: v.sale_price, qty: 1, discount: 0 }] }
    })
  }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const exact = data.rows.find((r) => r.sku.toLowerCase() === q.trim().toLowerCase()) // lector de código: escribe el SKU y Enter
    const pick = exact ?? (results.length === 1 ? results[0] : null)
    if (pick) { add(pick); setQ('') } else if (results.length === 0 && q.trim()) err('No se encontró ese producto')
  }
  const patch = (id: string, p: Partial<Cart['lines'][number]>) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, ...p } : l)) }))

  const subtotal = round2(cart.lines.reduce((s, l) => s + l.qty * l.unitPrice - l.discount, 0))
  const total = round2(subtotal - (canDiscount ? cart.discount : 0))
  const count = cart.lines.reduce((s, l) => s + l.qty, 0)

  if (data.loading) return <p className="muted">Cargando…</p>
  if (data.error) return <div className="alert alert-err">{data.error} <button className="link" onClick={() => void data.reload()}>Reintentar</button></div>
  if (!data.session) {
    return (
      <div className="card narrow">
        <h2>Abre tu caja para vender</h2>
        <p>Necesitas una caja abierta en esta sucursal para registrar ventas.</p>
        <Link className="btn btn-primary" to="/caja">Ir a Caja</Link>
      </div>
    )
  }

  return (
    <div className="pos">
      <section className="pos-catalog stack">
        <div className="row">
          <input className="search grow" autoFocus placeholder="Buscar por nombre, SKU, marca o modelo (o escanea el código)" value={q}
            onChange={(e) => setQ(e.target.value)} onKeyDown={onSearchKey} />
          <Button onClick={() => setQuick(true)}>Venta rápida</Button>
        </div>
        {q.trim() && results.length === 0 && <p className="muted">Sin resultados. Para algo que no está en el catálogo usa Venta rápida.</p>}
        {!q.trim() && data.rows.length === 0 && <div className="card"><p>Todavía no hay productos en este negocio. Puedes vender con Venta rápida mientras se carga el catálogo.</p></div>}
        {!q.trim() && suggested.length > 0 && (
          <>
            <p className="suggest-title">Toca un producto para agregarlo</p>
            <div className="results">
              {suggested.map((r) => {
                const st = data.stock[r.id] ?? 0
                return (
                  <button key={r.id} className="result" onClick={() => { add(r); setQ('') }}>
                    <span><strong>{r.label}</strong><br /><small className="muted">{r.sku}{r.brand ? ` · ${r.brand}` : ''}</small></span>
                    <span className="right"><strong>{money(r.sale_price)}</strong><br /><small className={st <= 0 ? 'bad' : st <= r.min_stock ? 'warn' : 'muted'}>{st} disp.</small></span>
                  </button>
                )
              })}
            </div>
          </>
        )}
        <div className="results">
          {results.map((r) => {
            const st = data.stock[r.id] ?? 0
            return (
              <button key={r.id} className="result" onClick={() => { add(r); setQ('') }}>
                <span><strong>{r.label}</strong><br /><small className="muted">{r.sku}{r.brand ? ` · ${r.brand}` : ''}</small></span>
                <span className="right"><strong>{money(r.sale_price)}</strong><br /><small className={st <= 0 ? 'bad' : st <= r.min_stock ? 'warn' : 'muted'}>{st} disp.</small></span>
              </button>
            )
          })}
        </div>
      </section>

      <aside className="pos-cart card">
        <div className="row between"><h2>Venta actual</h2>{cart.lines.length > 0 && <button className="link" onClick={() => setCart(newCart())}>Vaciar</button>}</div>
        {cart.lines.length === 0 && (
          <div className="stack">
            <p className="muted">Agrega productos para empezar, o cobra algo que no está en el catálogo.</p>
            <Button variant="ghost" onClick={() => setQuick(true)}>Venta rápida</Button>
          </div>
        )}
        <div className="lines">
          {cart.lines.map((l) => {
            const st = l.variantId ? data.stock[l.variantId] ?? 0 : null
            return (
              <div key={l.id} className="line">
                <div className="line-main">
                  <div className="qty">
                    <button onClick={() => patch(l.id, { qty: Math.max(1, l.qty - 1) })} aria-label="Menos">−</button>
                    <input inputMode="numeric" value={l.qty} onChange={(e) => patch(l.id, { qty: Math.max(1, Math.min(100000, Number(e.target.value.replace(/\D/g, '')) || 1)) })} aria-label="Cantidad" />
                    <button onClick={() => patch(l.id, { qty: l.qty + 1 })} aria-label="Más">+</button>
                  </div>
                  <span className="line-info">
                    <strong>{l.description}</strong>
                    <small className="muted">{money(l.unitPrice)} c/u{canDiscount && <> · <button type="button" className="link line-disc-link" onClick={() => setDiscId(discId === l.id ? null : l.id)}>{l.discount > 0 ? `desc. ${money(l.discount)}` : 'descuento'}</button></>}</small>
                    {st !== null && l.qty > st && <small className="bad">Solo hay {st} disp.</small>}
                  </span>
                  <span className="line-total"><strong>{money(l.qty * l.unitPrice - l.discount)}</strong></span>
                  <button type="button" className="line-x" aria-label="Quitar" onClick={() => setCart((c) => ({ ...c, lines: c.lines.filter((x) => x.id !== l.id) }))}>✕</button>
                </div>
                {discId === l.id && canDiscount && (
                  <label className="mini">Descuento $<input inputMode="decimal" value={l.discount || ''} placeholder="0" autoFocus
                    onChange={(e) => patch(l.id, { discount: Math.min(l.qty * l.unitPrice, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) })} /></label>
                )}
              </div>
            )
          })}
        </div>
        {canDiscount && cart.lines.length > 0 && (
          <label className="mini">Descuento general $<input inputMode="decimal" value={cart.discount || ''} placeholder="0"
            onChange={(e) => setCart((c) => ({ ...c, discount: Math.min(subtotal, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) }))} /></label>
        )}
        <div className="total-box"><span>{count} artículo(s)</span><strong>{money(total)}</strong></div>
        <Button disabled={cart.lines.length === 0 || total <= 0 || !navigator.onLine} onClick={() => setPaying(true)}>Cobrar {money(total)}</Button>
      </aside>

      {quick && <QuickModal onClose={() => setQuick(false)} onAdd={(line) => { setCart((c) => ({ ...c, lines: [...c.lines, line] })); setQuick(false) }} />}
      {paying && data.session && (
        <PayModal cart={{ ...cart, discount: canDiscount ? cart.discount : 0 }} total={total} methods={data.methods} customers={data.customers} sessionId={data.session.id}
          onCustomer={(id) => setCart((c) => ({ ...c, customerId: id }))} onNewCustomer={(c) => data.setCustomers((x) => [...x, c])}
          onClose={() => setPaying(false)}
          onDone={(saleId) => {
            const name = data.customers.find((c) => c.id === cart.customerId)?.name ?? null
            setPaying(false); setCart(newCart()); setTicket({ saleId, customerName: name }); void data.reload()
          }} />
      )}
      {ticket && <Ticket saleId={ticket.saleId} customerName={ticket.customerName} onClose={() => setTicket(null)} />}
    </div>
  )
}

function QuickModal({ onClose, onAdd }: { onClose: () => void; onAdd: (l: Cart['lines'][number]) => void }) {
  const [desc, setDesc] = useState('')
  const [qty, setQty] = useState('1')
  const [price, setPrice] = useState('')
  const valid = Number(qty) >= 1 && Number(price) > 0
  return (
    <Modal title="Venta rápida" onClose={onClose}>
      <div className="stack">
        <p className="muted">Para artículos que no están en el catálogo. No se crea ningún producto ni se mueve el inventario.</p>
        <Field label="Descripción (opcional)"><input autoFocus maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="row">
          <Field label="Cantidad"><input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Precio de venta"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        </div>
        <Button disabled={!valid} onClick={() => onAdd({ id: crypto.randomUUID(), variantId: null, description: desc.trim() || 'Venta rápida', unitPrice: round2(Number(price)), qty: Math.floor(Number(qty)), discount: 0 })}>Agregar a la venta</Button>
      </div>
    </Modal>
  )
}
