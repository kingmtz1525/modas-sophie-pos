import { useEffect, useMemo, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { branchKey, readJson, writeJson } from '../lib/storage'
import { businessLogo } from '../lib/theme'
import { colorHex, colorLabel } from '../lib/colors'
import { norm } from '../lib/fetchAll'
import { productIcon } from '../lib/productIcon'
import { money, round2 } from '../lib/money'
import { Button, Field, Icon, Modal, useUi } from '../ui/ui'
import { usePosData, type VariantRow } from './data'
import PayModal, { type Cart } from './PayModal'
import Ticket from './Ticket'

const newCart = (): Cart => ({ lines: [], customerId: null, note: '', discount: 0, key: crypto.randomUUID() })

/** Un producto con todas sus variantes, para la cuadrícula del catálogo de venta. */
interface ProdGroup {
  id: string; name: string; brand: string; categoryId: string | null
  variants: VariantRow[]; priceMin: number; priceMax: number; colors: string[]; totalStock: number
}

export default function Pos() {
  const { profile, branch, business, canDiscount } = useAuth()
  const data = usePosData()
  const { err, ok } = useUi()
  const cartKey = profile && branch ? branchKey(profile.id, branch.id, 'cart') : null
  // El carrito vive por empleado y sucursal; sobrevive a bloqueos y recargas, y se borra al cambiar de sucursal o cerrar sesión.
  const [cart, setCart] = useState<Cart>(() => (cartKey && readJson<Cart>(cartKey)) || newCart())
  useEffect(() => { if (cartKey) writeJson(cartKey, cart) }, [cart, cartKey])
  const [q, setQ] = useState('')
  const [cat, setCat] = useState('') // '' = todas las categorías
  const [pick, setPick] = useState<ProdGroup | null>(null)
  const [quick, setQuick] = useState(false)
  const [paying, setPaying] = useState(false)
  const [showDisc, setShowDisc] = useState(false)
  const [payMethod, setPayMethod] = useState<string | null>(null)
  const [ticket, setTicket] = useState<{ saleId: string; customerName: string | null } | null>(null)
  // Descuento por línea: solo se abre el campo de la línea que se toca, el resto del carrito queda en una sola fila por producto
  const [discId, setDiscId] = useState<string | null>(null)
  // Método de pago del resumen: efectivo por defecto, si no el primero disponible
  useEffect(() => {
    if (payMethod === null && data.methods.length > 0) {
      setPayMethod(data.methods.find((m) => m.kind === 'cash')?.id ?? data.methods[0].id)
    }
  }, [data.methods, payMethod])

  const results = useMemo(() => {
    const tokens = norm(q).split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return []
    return data.rows.filter((r) => tokens.every((t) => r.haystack.includes(t))).slice(0, 30)
  }, [q, data.rows])
  const catName = useMemo(() => {
    const m = new Map(data.categories.map((c) => [c.id, c.name]))
    return (id: string | null) => (id ? m.get(id) ?? '' : '')
  }, [data.categories])
  // Catálogo agrupado por prenda: una tarjeta por producto con sus colores y su precio
  const groups = useMemo(() => {
    const byId = new Map(data.products.map((p) => [p.id, p]))
    const map = new Map<string, ProdGroup>()
    for (const r of data.rows) {
      const p = byId.get(r.product_id)
      if (!p) continue
      let g = map.get(p.id)
      if (!g) { g = { id: p.id, name: p.name, brand: p.brand, categoryId: p.category_id, variants: [], priceMin: Number.POSITIVE_INFINITY, priceMax: 0, colors: [], totalStock: 0 }; map.set(p.id, g) }
      g.variants.push(r)
      g.priceMin = Math.min(g.priceMin, r.sale_price)
      g.priceMax = Math.max(g.priceMax, r.sale_price)
    }
    for (const g of map.values()) {
      if (g.priceMin === Number.POSITIVE_INFINITY) g.priceMin = 0
      const withStock = g.variants.filter((v) => (data.stock[v.id] ?? 0) > 0)
      const pool = withStock.length > 0 ? withStock : g.variants
      g.colors = [...new Set(pool.map((v) => v.color).filter(Boolean))]
      g.totalStock = g.variants.reduce((s, v) => s + (data.stock[v.id] ?? 0), 0)
      g.variants.sort((a, b) => a.label.localeCompare(b.label))
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name))
  }, [data.rows, data.products, data.stock])
  const shownGroups = useMemo(() => {
    const tokens = norm(q).split(/\s+/).filter(Boolean)
    // Sin búsqueda no se muestra ningún producto: primero se escribe, luego aparecen las coincidencias
    if (tokens.length === 0) return []
    // Solo se muestra el producto cuando UNA variante coincide con toda la búsqueda (no pedazos sueltos de varias variantes)
    return groups.filter((g) => (!cat || g.categoryId === cat)
      && g.variants.some((r) => tokens.every((t) => r.haystack.includes(t))))
  }, [groups, q, cat])
  // Categorías posibles según lo que se está buscando: solo aparecen al escribir,
  // con el conteo de productos que coinciden; tocar una filtra, tocarla otra vez la quita.
  const matchCats = useMemo(() => {
    const tokens = norm(q).split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return []
    const matched = groups.filter((g) => g.variants.some((r) => tokens.every((t) => r.haystack.includes(t))))
    return data.categories
      .map((c) => ({ ...c, count: matched.filter((g) => g.categoryId === c.id).length }))
      .filter((c) => c.count > 0)
  }, [data.categories, groups, q])

  const add = (v: VariantRow) => {
    setCart((c) => {
      const i = c.lines.findIndex((l) => l.variantId === v.id)
      if (i >= 0) { const lines = [...c.lines]; lines[i] = { ...lines[i], qty: lines[i].qty + 1 }; return { ...c, lines } }
      return { ...c, lines: [...c.lines, { id: crypto.randomUUID(), variantId: v.id, description: v.label, unitPrice: v.sale_price, qty: 1, discount: 0 }] }
    })
  }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const exact = data.rows.find((r) => norm(r.sku) === norm(q.trim())) // lector de código: escribe el SKU y Enter
    const pick = exact ?? (results.length === 1 ? results[0] : null)
    if (pick) { add(pick); setQ('') } else if (results.length === 0 && q.trim()) err('No se encontró ese producto')
  }
  const patch = (id: string, p: Partial<Cart['lines'][number]>) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, ...p } : l)) }))

  const subtotal = round2(cart.lines.reduce((s, l) => s + l.qty * l.unitPrice - l.discount, 0))
  const total = round2(subtotal - (canDiscount ? cart.discount : 0))
  const gross = round2(cart.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0))
  const discountTotal = round2(gross - total)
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
        <div className="pos-brand">
          <img src={businessLogo(business)} alt={business?.name ?? 'Modas Sophie'} className="pos-logo" />
        </div>
        <div className="row row-search">
          <input className="search grow" inputMode="search" enterKeyHint="search" placeholder="Buscar producto" value={q}
            onChange={(e) => { setQ(e.target.value); if (e.target.value.trim() === '') setCat('') }} onKeyDown={onSearchKey} />
          <Button variant="ghost" onClick={() => setQuick(true)}>Venta rápida</Button>
        </div>
        {matchCats.length > 0 && (
          <div className="cat-chips pos-cats">
            <span className="pos-cats-label">Categorías</span>
            {matchCats.map((c) => (
              <button key={c.id} type="button" className={cat === c.id ? 'cat-chip on' : 'cat-chip'} onClick={() => setCat(cat === c.id ? '' : c.id)}>{c.name} · {c.count}</button>
            ))}
          </div>
        )}
        {data.rows.length === 0 && <div className="card"><p>Todavía no hay productos en este negocio. Puedes vender con Venta rápida mientras se carga el catálogo.</p></div>}
        {q.trim() === '' && data.rows.length > 0 && <p className="muted">Escribe para buscar un producto.</p>}
        {q.trim() !== '' && shownGroups.length === 0 && data.rows.length > 0 && <p className="muted">Sin resultados. Para algo que no está en el catálogo usa Venta rápida.</p>}
        <div className="prod-list">
          {shownGroups.map((g) => (
            <button key={g.id} type="button" className="prod-card" onClick={() => setPick(g)} aria-label={`Elegir ${g.name}`}>
              <span className="prod-photo"><Icon name={productIcon(g.name, catName(g.categoryId))} size={26} /></span>
              <span className="prod-body">
                <strong>{g.name}</strong>
                <small className="muted">{[catName(g.categoryId), `${g.variants.length} variante${g.variants.length === 1 ? '' : 's'}`, `${g.totalStock} disp.`].filter(Boolean).join(' · ')}</small>
                {g.colors.length > 0 && (
                  <span className="prod-colors">
                    {g.colors.slice(0, 8).map((c) => <span key={c} className="color-dot" style={{ background: colorHex(c) }} title={colorLabel(c)} />)}
                    {g.colors.length > 8 && <small className="muted">+{g.colors.length - 8}</small>}
                  </span>
                )}
              </span>
              <span className="prod-price">{g.priceMin === g.priceMax ? money(g.priceMin) : `desde ${money(g.priceMin)}`}</span>
            </button>
          ))}
        </div>
      </section>

      <aside className="pos-cart card">
        <div className="row between cart-head">
          <h2>Venta <span className="cart-count">{count}</span></h2>
          <div className="cart-actions">
            {canDiscount && (
              <button type="button" className={showDisc || cart.discount > 0 ? 'cart-action on' : 'cart-action'} onClick={() => setShowDisc(!showDisc)}>
                Descuento{cart.discount > 0 ? ` −${money(cart.discount)}` : ''}
              </button>
            )}
            {business?.allow_exchanges && <Link className="cart-action" to="/cambios">Cambio</Link>}
            {cart.lines.length > 0 && <button type="button" className="link" onClick={() => setCart(newCart())}>Vaciar</button>}
          </div>
        </div>
        {showDisc && canDiscount && cart.lines.length > 0 && (
          <label className="mini">Descuento general $<input inputMode="decimal" value={cart.discount || ''} placeholder="0" autoFocus
            onChange={(e) => setCart((c) => ({ ...c, discount: Math.min(subtotal, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) }))} /></label>
        )}
        {cart.lines.length === 0 && (
          <p className="muted">Agrega productos para empezar, o cobra algo que no está en el catálogo con Venta rápida.</p>
        )}
        <div className="lines">
          {cart.lines.map((l) => {
            const st = l.variantId ? data.stock[l.variantId] ?? 0 : null
            const parts = l.description.split(' · ')
            const name = parts.length >= 2 ? parts[0] : l.description
            const detail = parts.length >= 2 ? parts.slice(1).join(' · ') : ''
            return (
              <div key={l.id} className="cart-line">
                <span className="cart-photo"><Icon name={productIcon(name)} size={26} /></span>
                <span className="cart-info">
                  <strong>{name}</strong>
                  {detail && <small className="muted">{detail}</small>}
                  <small className="muted">{money(l.unitPrice)} c/u{canDiscount && <> · <button type="button" className="link line-disc-link" onClick={() => setDiscId(discId === l.id ? null : l.id)}>{l.discount > 0 ? `desc. ${money(l.discount)}` : 'descuento'}</button></>}</small>
                  {st !== null && l.qty > st && <small className="bad">Solo hay {st} disp.</small>}
                  <div className="qty">
                    <button onClick={() => patch(l.id, { qty: Math.max(1, l.qty - 1) })} aria-label="Menos">−</button>
                    <input inputMode="numeric" value={l.qty} onChange={(e) => patch(l.id, { qty: Math.max(1, Math.min(100000, Number(e.target.value.replace(/\D/g, '')) || 1)) })} aria-label="Cantidad" />
                    <button onClick={() => patch(l.id, { qty: l.qty + 1 })} aria-label="Más">+</button>
                  </div>
                </span>
                <span className="cart-right">
                  <button type="button" className="line-x" aria-label="Quitar" onClick={() => setCart((c) => ({ ...c, lines: c.lines.filter((x) => x.id !== l.id) }))}>✕</button>
                  <strong className="cart-subtotal">{money(l.qty * l.unitPrice - l.discount)}</strong>
                </span>
                {discId === l.id && canDiscount && (
                  <label className="mini">Descuento $<input inputMode="decimal" value={l.discount || ''} placeholder="0" autoFocus
                    onChange={(e) => patch(l.id, { discount: Math.min(l.qty * l.unitPrice, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) })} /></label>
                )}
              </div>
            )
          })}
        </div>
        {cart.lines.length > 0 && (
          <div className="sum-box">
            <div className="sum-row"><span>Subtotal</span><strong>{money(gross)}</strong></div>
            {discountTotal > 0 && <div className="sum-row sum-disc"><span>Descuento</span><strong>−{money(discountTotal)}</strong></div>}
            <div className="sum-row sum-total"><span>Total</span><strong>{money(total)}</strong></div>
          </div>
        )}
        {data.methods.length > 0 && cart.lines.length > 0 && (
          <div className="stack">
            <h3>Método de pago</h3>
            <div className="pay-chips">
              {data.methods.map((m) => (
                <button key={m.id} type="button" className={payMethod === m.id ? 'pay-chip on' : 'pay-chip'} onClick={() => setPayMethod(m.id)}>{m.name}</button>
              ))}
            </div>
          </div>
        )}
        <Button disabled={cart.lines.length === 0 || total <= 0 || !navigator.onLine} onClick={() => setPaying(true)}>Confirmar y Cobrar · {money(total)}</Button>
      </aside>

      {pick && (
        <ProductSheet key={pick.id} group={pick} categoryName={catName(pick.categoryId)} stock={data.stock} onClose={() => setPick(null)}
          onAdd={(v) => { add(v); ok(`${v.label} agregada a la venta`); setPick(null) }} />
      )}
      {quick && <QuickModal onClose={() => setQuick(false)} onAdd={(line) => { setCart((c) => ({ ...c, lines: [...c.lines, line] })); setQuick(false) }} />}
      {paying && data.session && (
        <PayModal cart={{ ...cart, discount: canDiscount ? cart.discount : 0 }} total={total} methods={data.methods} customers={data.customers} sessionId={data.session.id} initialMethodId={payMethod ?? undefined}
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

/** Panel inferior para elegir color y talla de una prenda y agregarla a la venta. */
function ProductSheet({ group, categoryName, stock, onClose, onAdd }: {
  group: ProdGroup; categoryName: string; stock: Record<string, number>; onClose: () => void; onAdd: (v: VariantRow) => void
}) {
  const colors = useMemo(() => {
    const withStock = group.variants.filter((v) => v.color && (stock[v.id] ?? 0) > 0)
    const pool = withStock.length > 0 ? withStock : group.variants.filter((v) => v.color)
    return [...new Set(pool.map((v) => v.color))]
  }, [group, stock])
  const [color, setColor] = useState(colors[0] ?? '')
  const sizes = useMemo(() => group.variants.filter((v) => !color || v.color === color), [group, color])
  const [sizeId, setSizeId] = useState<string | null>(null)
  useEffect(() => {
    const first = sizes.find((v) => (stock[v.id] ?? 0) > 0) ?? sizes[0] ?? null
    setSizeId(first?.id ?? null)
  }, [color, sizes, stock])
  const selected = sizes.find((v) => v.id === sizeId) ?? null
  const price = selected?.sale_price ?? group.priceMin
  const selectedStock = selected ? stock[selected.id] ?? 0 : 0
  return (
    <Modal title={group.name} onClose={onClose}>
      <div className="stack">
        <div className="sheet-prod">
          <span className="prod-photo prod-photo-sm"><Icon name={productIcon(group.name, categoryName)} size={28} /></span>
          <span className="grow">
            <strong>{group.name}</strong>
            {group.brand && <><br /><small className="muted">{group.brand}</small></>}
          </span>
          <strong className="sheet-price">{money(price)}</strong>
        </div>
        {colors.length > 0 && (
          <>
            <h3>Color</h3>
            <div className="color-opts">
              {colors.map((c) => (
                <button key={c} type="button" className={c === color ? 'color-opt on' : 'color-opt'} onClick={() => setColor(c)}>
                  <span className="color-dot lg" style={{ background: colorHex(c) }} />
                  {colorLabel(c)}
                </button>
              ))}
            </div>
          </>
        )}
        <h3>Talla</h3>
        <div className="size-opts">
          {sizes.map((v) => {
            const st = stock[v.id] ?? 0
            return (
              <button key={v.id} type="button" className={v.id === sizeId ? 'size-opt on' : 'size-opt'} disabled={st <= 0} onClick={() => setSizeId(v.id)}>
                <strong>{v.size || 'Única'}</strong>
                <small>{st <= 0 ? 'Agotado' : `${st} disp.`}</small>
              </button>
            )
          })}
        </div>
        {group.totalStock <= 0 && <p className="muted">Sin existencias de este producto en esta sucursal.</p>}
      </div>
      <div className="modal-foot">
        <Button disabled={!selected || selectedStock <= 0} onClick={() => { if (selected) onAdd(selected) }}>
          Agregar a la venta · {money(price)}
        </Button>
      </div>
    </Modal>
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
