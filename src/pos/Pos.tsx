import { Suspense, lazy, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { businessLogo, isTechTheme, useLogos } from '../lib/theme'
import type { ScanStatus } from '../ui/BarcodeScanner'

// El lector con cámara se carga aparte, solo al abrirlo (y solo existe en
// SOPHIE PHONE: en Modas Sophie ni el botón aparece).
const BarcodeScanner = lazy(() => import('../ui/BarcodeScanner'))
import { colorHex, colorLabel } from '../lib/colors'
import { norm } from '../lib/fetchAll'
import { productIcon } from '../lib/productIcon'
import { money, round2 } from '../lib/money'
import { Button, Field, Icon, Modal, useUi, EmptyState } from '../ui/ui'
import { usePosData, type VariantRow } from './data'
import PayModal, { type Cart } from './PayModal'
import { PayMethodGroups } from './PayMethodPicker'
import Ticket from './Ticket'
import { activeCart, addCart, cartItemCount, clearAmbiguousKeyAnyIf, clearAmbiguousKeyIf, MAX_CARTS, newCartState, readAmbiguousKey, readAmbiguousKeyAny, readCarts, removeCart, renameCart, setActiveCart, updateActiveCart, writeCarts, type CartState } from '../lib/cart'
import { readQueue, removeQueued, syncQueue, type QueuedSale } from '../lib/offlineQueue'
import { dateTime } from '../lib/money'

/** Un producto con todas sus variantes, para la cuadrícula del catálogo de venta. */
interface ProdGroup {
  id: string; name: string; brand: string; categoryId: string | null
  variants: VariantRow[]; priceMin: number; priceMax: number; colors: string[]; totalStock: number
}

export default function Pos() {
  const { profile, branch, business, canDiscount, isOwner } = useAuth()
  // "Ver productos" es para vender: el dueño abre Inventario en modo venta
  // (la vista del cajero, con Agregar), igual que en Inicio.
  const sellLink = isOwner ? '/inventario?modo=venta' : '/inventario'
  useLogos() // los logos se cargan en un bloque aparte (AUD-14)
  const data = usePosData()
  const { err, ok, confirm } = useUi()
  // Carritos múltiples: viven por empleado y sucursal; sobreviven a bloqueos
  // y recargas, y se borran al cambiar de sucursal o cerrar sesión.
  const [carts, setCarts] = useState<CartState>(() => (profile && branch ? readCarts(profile.id, branch.id) : newCartState()))
  const cart = activeCart(carts)
  // Cambiar el carrito activo sin tocar los demás.
  const setCart = (updater: Cart | ((c: Cart) => Cart)) => setCarts((s) => updateActiveCart(s, updater))
  // AUD-60: si el teléfono no deja guardar, se avisa una vez en vez de perder los carritos en silencio.
  const saveFailed = useRef(false)
  useEffect(() => {
    if (!profile || !branch) return
    if (writeCarts(profile.id, branch.id, carts)) { saveFailed.current = false; return }
    if (!saveFailed.current) { saveFailed.current = true; err('No se pudieron guardar los carritos en este teléfono. Revisa el espacio disponible.') }
  }, [carts, profile, branch, err])
  const [q, setQ] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  // Lector de código de barras con cámara: solo el negocio de accesorios
  // (mismo criterio que el tema tech). En Modas Sophie no hay botón.
  const scanEnabled = isTechTheme(business)
  const [scanning, setScanning] = useState(false)
  const [scanStatus, setScanStatus] = useState<ScanStatus | null>(null)
  const [cat, setCat] = useState('') // '' = todas las categorías
  const [pick, setPick] = useState<ProdGroup | null>(null)
  const [quick, setQuick] = useState(false)
  const [paying, setPaying] = useState(false)
  const [showDisc, setShowDisc] = useState(false)
  const [payMethod, setPayMethod] = useState<string | null>(null)
  // Venta a crédito: el cobro se registra sin pago y queda como saldo del cliente elegido.
  const [payCredit, setPayCredit] = useState(false)
  const [ticket, setTicket] = useState<{ saleId: string; customerName: string | null; smsPhone: string | null } | null>(null)
  // AUD-31: ventas cobradas sin internet, esperando a que vuelva la conexión.
  const [pending, setPending] = useState<QueuedSale[]>([])
  const [syncing, setSyncing] = useState(false)
  const syncingRef = useRef(false)
  const refreshPending = () => { if (profile && branch) setPending(readQueue(profile.id, branch.id)) }
  const syncNow = async (silent = false) => {
    if (!profile || !branch || syncingRef.current || !navigator.onLine) return
    syncingRef.current = true; setSyncing(true)
    try {
      const r = await syncQueue(profile.id, branch.id)
      refreshPending()
      if (r.sent > 0) { ok(`Se enviaron ${r.sent} venta(s) pendiente(s).`); void data.reload() }
      if (r.failed > 0 && !silent) err(`${r.failed} venta(s) no se pudieron enviar. Revisa el motivo en la lista.`)
    } finally { syncingRef.current = false; setSyncing(false) }
  }
  useEffect(() => {
    refreshPending()
    // Al abrir Venta y al volver internet, las pendientes se envían solas.
    if (navigator.onLine) void syncNow(true)
    const onOnline = () => { void syncNow(true) }
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
    // syncNow se recrea en cada render; el efecto corre solo al cambiar de empleado o sucursal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile, branch])
  // Descuento por línea: solo se abre el campo de la línea que se toca, el resto del carrito queda en una sola fila por producto
  const [discId, setDiscId] = useState<string | null>(null)
  // AUD-78: quitar una línea del carrito se puede deshacer (8 s).
  const [removed, setRemoved] = useState<{ line: Cart['lines'][number]; index: number } | null>(null)
  useEffect(() => {
    if (!removed) return
    const t = setTimeout(() => setRemoved(null), 8000)
    return () => clearTimeout(t)
  }, [removed])
  const removeLine = (id: string) => {
    const index = cart.lines.findIndex((l) => l.id === id)
    if (index < 0) return
    setRemoved({ line: cart.lines[index], index })
    setCart((c) => ({ ...c, lines: c.lines.filter((x) => x.id !== id) }))
  }
  const undoRemove = () => {
    if (!removed) return
    setCart((c) => {
      const lines = [...c.lines]
      lines.splice(Math.min(removed.index, lines.length), 0, removed.line)
      return { ...c, lines }
    })
    setRemoved(null)
  }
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

  // AUD-35: si el precio de una variante cambió mientras el carrito estaba
  // guardado (o tras recargar), las líneas se re-precian y se avisa.
  useEffect(() => {
    if (data.rows.length === 0) return
    const prices = new Map(data.rows.map((r) => [r.id, r.sale_price]))
    const changed = cart.lines.filter((l) => l.variantId && prices.has(l.variantId) && prices.get(l.variantId) !== l.unitPrice)
    if (changed.length === 0) return
    setCart((c) => ({
      ...c,
      lines: c.lines.map((l) => {
        const p = l.variantId ? prices.get(l.variantId) : undefined
        return p !== undefined && p !== l.unitPrice ? { ...l, unitPrice: p } : l
      }),
    }))
    ok(`El precio cambió en ${changed.slice(0, 3).map((l) => l.description).join(', ')}${changed.length > 3 ? ` y ${changed.length - 3} más` : ''}. El carrito se actualizó.`)
  }, [data.rows, cart, ok])

  // Agregar al carrito con tope de existencias (AUD-05): el servidor ya lo
  // bloquea al cobrar, pero aquí se avisa antes de que el cajero venda de más.
  const stockOf = (variantId: string | null) => (variantId ? data.stock[variantId] ?? 0 : null)
  const addLine = (c: Cart, v: VariantRow): Cart => {
    const i = c.lines.findIndex((l) => l.variantId === v.id)
    if (i >= 0) { const lines = [...c.lines]; lines[i] = { ...lines[i], qty: lines[i].qty + 1 }; return { ...c, lines } }
    return { ...c, lines: [...c.lines, { id: crypto.randomUUID(), variantId: v.id, description: v.label, unitPrice: v.sale_price, qty: 1, discount: 0 }] }
  }
  const add = (v: VariantRow) => {
    const st = data.stock[v.id] ?? 0
    const current = cart.lines.find((l) => l.variantId === v.id)?.qty ?? 0
    if (current + 1 > st) return err(`Solo hay ${st} disp. de ${v.label}`)
    setCart((c) => addLine(c, v))
  }
  // Escaneo seguido: las lecturas llegan sin re-render de por medio, así que
  // el carrito activo se espeja en una ref que se actualiza al instante con
  // cada artículo agregado; el tope de existencias es el mismo de add().
  const cartRef = useRef(cart)
  useEffect(() => { cartRef.current = cart }, [cart])
  const onScanCode = (code: string) => {
    const v = data.rows.find((r) => r.sku && norm(r.sku) === norm(code))
    if (!v) { setScanStatus({ kind: 'err', text: `Código no encontrado: ${code}` }); return }
    const st = data.stock[v.id] ?? 0
    const current = cartRef.current.lines.find((l) => l.variantId === v.id)?.qty ?? 0
    if (st <= 0) { setScanStatus({ kind: 'err', text: `Sin existencias: ${v.label}` }); return }
    if (current + 1 > st) { setScanStatus({ kind: 'err', text: `Solo hay ${st} disp. de ${v.label}` }); return }
    cartRef.current = addLine(cartRef.current, v)
    setCart((c) => addLine(c, v))
    setScanStatus({ kind: 'ok', text: `✓ ${v.label} · ${money(v.sale_price)}${current + 1 > 1 ? ` · van ${current + 1}` : ''}` })
  }
  // Cambiar la cantidad de una línea, sin pasar de las existencias.
  const setQty = (id: string, qty: number) => {
    const line = cart.lines.find((l) => l.id === id)
    if (!line) return
    const st = stockOf(line.variantId)
    const capped = st === null ? Math.max(1, qty) : Math.max(1, Math.min(st, qty))
    if (st !== null && qty > st) err(`Solo hay ${st} disp. de ${line.description}`)
    patch(id, { qty: capped })
  }
  // Carritos múltiples: cambiar, crear, eliminar y renombrar. Al cambiar de
  // carrito se resetean el descuento por línea abierto y el deshacer, que
  // pertenecen al carrito anterior.
  const switchCart = (key: string) => {
    setCarts((s) => setActiveCart(s, key))
    setDiscId(null); setRemoved(null)
  }
  const createCart = () => {
    if (carts.carts.length >= MAX_CARTS) return err(`Solo puedes tener ${MAX_CARTS} carritos a la vez. Cobra o vacía uno para abrir otro.`)
    setCarts((s) => addCart(s))
    setDiscId(null); setRemoved(null)
  }
  const deleteCart = async (key: string) => {
    const target = carts.carts.find((c) => c.key === key)
    if (!target) return
    if (target.lines.length > 0) {
      const n = cartItemCount(target)
      if (!(await confirm(`¿Eliminar "${target.name}" con ${n} artículo${n === 1 ? '' : 's'}? El carrito se descarta sin cobrar.`, { confirmText: 'Eliminar', danger: true }))) return
    }
    setCarts((s) => removeCart(s, key))
    setDiscId(null); setRemoved(null)
  }
  // Al cobrar (o encolar) un carrito se elimina de la lista y se activa otro;
  // si no queda ninguno, se crea un "Carrito 1" vacío.
  const dropCart = (key: string) => {
    setCarts((s) => removeCart(s, key))
    setDiscId(null); setRemoved(null)
  }
  const [renaming, setRenaming] = useState<Cart | null>(null)
  const [renameName, setRenameName] = useState('')
  const openRename = (c: Cart) => { setRenaming(c); setRenameName(c.name) }
  const saveRename = () => {
    if (!renaming) return
    if (!renameName.trim()) return err('Escribe un nombre para el carrito')
    setCarts((s) => renameCart(s, renaming.key, renameName))
    setRenaming(null)
  }
  /** Vaciar el carrito activo (AUD-07, AUD-22): siempre pide confirmación,
   *  y si hay un cobro sin confirmar de este carrito avisa del riesgo de
   *  duplicar la venta antes de descartar la clave. El carrito conserva su
   *  nombre pero estrena clave de cobro, como un carrito nuevo. */
  const clearCart = async () => {
    // La clave ambigua se busca por sucursal y a nivel de empleado (AUD-07):
    // si el cajero cambió de sucursal tras un cobro sin confirmar, el aviso
    // debe aparecer igual antes de vaciar.
    const ambiguous = profile
      ? ((branch ? readAmbiguousKey(profile.id, branch.id) : null) ?? readAmbiguousKeyAny(profile.id))
      : null
    const warn = ambiguous && ambiguous === cart.key
      ? 'Hay un cobro de este carrito que no se pudo confirmar (posible corte de internet). Si vacías y vuelves a cobrar la misma venta, podría cobrarse dos veces. Para no duplicarla, reintenta el cobro con este mismo carrito en vez de vaciarlo.\n\n¿Vaciar el carrito de todos modos?'
      : '¿Vaciar el carrito? Se quitan todos los artículos.'
    if (!(await confirm(warn, { confirmText: 'Vaciar', danger: true }))) return
    if (profile && branch) clearAmbiguousKeyIf(profile.id, branch.id, cart.key)
    if (profile) clearAmbiguousKeyAnyIf(profile.id, cart.key)
    setCart((c) => ({ lines: [], customerId: null, discount: 0, key: crypto.randomUUID(), name: c.name }))
    setPayCredit(false); setDiscId(null); setRemoved(null)
  }
  const onSearchKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    const exact = data.rows.find((r) => r.sku && norm(r.sku) === norm(q.trim())) // lector de código: escribe el SKU y Enter
    const pick = exact ?? (results.length === 1 ? results[0] : null)
    if (pick) { add(pick); setQ('') } else if (results.length === 0 && q.trim()) err('No se encontró ese producto')
  }
  const patch = (id: string, p: Partial<Cart['lines'][number]>) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.id === id ? { ...l, ...p } : l)) }))

  const subtotal = round2(cart.lines.reduce((s, l) => s + l.qty * l.unitPrice - l.discount, 0))
  const total = round2(subtotal - (canDiscount ? cart.discount : 0))
  const gross = round2(cart.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0))
  const discountTotal = round2(gross - total)
  const count = cart.lines.reduce((s, l) => s + l.qty, 0)
  // Total de un carrito cualquiera, para mostrarlo en su pestaña.
  const cartTotalOf = (c: Cart) => round2(c.lines.reduce((s, l) => s + l.qty * l.unitPrice - l.discount, 0) - (canDiscount ? c.discount : 0))

  // Esqueleto solo en la primera carga: al recargar tras una venta los datos
  // ya visibles se quedan en pantalla hasta que llegan los nuevos.
  if (data.loading && data.rows.length === 0) return (
    <div className="stack" aria-hidden="true">
      {[0, 1, 2].map((i) => (
        <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
      ))}
    </div>
  )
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
      {/* Carritos múltiples: una pestaña por cliente, en una sola fila baja
          (nombre · artículos · total). Tocar cambia de carrito sin perder la
          venta de nadie; "+" abre uno nuevo y "×" lo elimina. El emblema del
          negocio va fijo al extremo derecho: las pestañas scrollean a su
          izquierda y el emblema no se mueve. */}
      <div className="cart-tabs-row">
        <div className="cart-tabs" role="tablist" aria-label="Carritos de compra">
          {carts.carts.map((c) => {
            const isActive = c.key === carts.activeId
            const n = cartItemCount(c)
            return (
              <span key={c.key} className={isActive ? 'cart-tab on' : 'cart-tab'} role="tab" aria-selected={isActive}>
                <button type="button" className="cart-tab-main" onClick={() => switchCart(c.key)} aria-label={`${c.name}, ${n} artículo${n === 1 ? '' : 's'}, ${money(cartTotalOf(c))}`}>
                  <strong>{c.name}</strong>
                  <small>· {n} · {money(cartTotalOf(c))}</small>
                </button>
                {isActive && (
                  <button type="button" className="cart-tab-rename" aria-label={`Renombrar ${c.name}`} onClick={() => openRename(c)}>✎</button>
                )}
                <button type="button" className="cart-tab-x" aria-label={`Eliminar ${c.name}`} onClick={() => void deleteCart(c.key)}>×</button>
              </span>
            )
          })}
          {carts.carts.length < MAX_CARTS && (
            <button type="button" className="cart-tab cart-tab-add" onClick={createCart}>+ Nuevo</button>
          )}
        </div>
        {businessLogo(business)
          ? <img src={businessLogo(business)} alt={business?.name ?? 'Modas Sophie'} className="pos-logo" />
          : <span className="pos-brand-text">{business?.name ?? 'Modas Sophie'}</span>}
      </div>
      <section className="pos-catalog stack">
        {data.offline && (
          <div className="alert alert-warn">Sin internet: vendiendo con los datos guardados{data.offlineAt ? ` el ${dateTime(data.offlineAt)}` : ''}. Las ventas se enviarán solas cuando vuelva la conexión.</div>
        )}
        {pending.length > 0 && (
          <div className="card stack">
            <div className="row between"><strong>{pending.length} venta(s) sin enviar</strong><Button variant="ghost" busy={syncing} disabled={!navigator.onLine} onClick={() => void syncNow()}>Sincronizar ahora</Button></div>
            <p className="muted">Se enviarán solas cuando haya internet. El ticket por SMS se podrá enviar desde Ventas cuando se sincronicen.</p>
            {pending.map((s) => (
              <div key={s.key} className="assign">
                <span><strong>{money(s.total)}</strong><small className="muted"> · {dateTime(s.createdAt)}</small>{s.lastError && <><br /><small className="bad">{s.lastError}</small></>}</span>
                <button type="button" className="link" onClick={async () => { if (profile && branch && (await confirm('¿Descartar esta venta pendiente? No se registrará en el sistema.', { confirmText: 'Descartar', danger: true }))) { removeQueued(profile.id, branch.id, s.key); refreshPending() } }}>Descartar</button>
              </div>
            ))}
          </div>
        )}
        <div className="pos-search-row">
          <div className="input-icon search-box pos-search">
            <Icon name="search" size={18} />
            <input ref={searchRef} inputMode="search" enterKeyHint="search" placeholder="Buscar producto" value={q} aria-label="Buscar producto por nombre o SKU"
              onChange={(e) => { setQ(e.target.value); if (e.target.value.trim() === '') setCat('') }} onKeyDown={onSearchKey} />
            {q !== '' && (
              <button type="button" className="pos-search-clear" aria-label="Limpiar búsqueda"
                onClick={() => { setQ(''); setCat(''); searchRef.current?.focus() }}>✕</button>
            )}
          </div>
          {scanEnabled && (
            <button type="button" className="scan-open-btn" aria-label="Escanear código de barras con la cámara"
              onClick={() => { setScanStatus(null); setScanning(true) }}>
              <Icon name="barcode" size={24} />
            </button>
          )}
        </div>
        {matchCats.length > 0 && (
          <div className="cat-chips pos-cats">
            <span className="pos-cats-label">Categorías</span>
            {matchCats.map((c) => (
              <button key={c.id} type="button" className={cat === c.id ? 'cat-chip on' : 'cat-chip'} onClick={() => setCat(cat === c.id ? '' : c.id)}>{c.name} · {c.count}</button>
            ))}
          </div>
        )}
        {data.rows.length === 0 && <EmptyState icon="tag"><p>Todavía no hay productos en este negocio. Puedes vender con Venta rápida mientras se carga el catálogo.</p></EmptyState>}
        {cart.lines.length === 0 && q.trim() === '' && data.rows.length > 0 && (
          <div className="pos-quick">
            <span className="pos-quick-title">Accesos rápidos</span>
            <div className="pos-quick-chips">
              <Link className="quick-chip pos-quick-chip" to={sellLink}><span className="pos-quick-badge"><Icon name="tag" size={14} /></span> <span className="pos-quick-chip-label">Ver productos</span></Link>
              <button type="button" className="quick-chip pos-quick-chip" onClick={() => setQuick(true)}><span className="pos-quick-badge"><Icon name="cash" size={14} /></span> <span className="pos-quick-chip-label">Venta rápida</span></button>
              <Link className="quick-chip pos-quick-chip" to="/ventas"><span className="pos-quick-badge"><Icon name="receipt" size={14} /></span> <span className="pos-quick-chip-label">Ver ventas</span></Link>
            </div>
          </div>
        )}
        {q.trim() !== '' && shownGroups.length === 0 && data.rows.length > 0 && <EmptyState icon="search"><p>Sin resultados. Para algo que no está en el catálogo usa Venta rápida.</p></EmptyState>}
        <div className="prod-list">
          {shownGroups.map((g) => (
            <button key={g.id} type="button" className="prod-card" onClick={() => setPick(g)} aria-label={`Elegir ${g.name}`}>
              <span className="prod-photo"><Icon name={productIcon(g.name, catName(g.categoryId))} size={22} /></span>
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
                <Icon name="tag" size={15} /> Descuento{cart.discount > 0 ? ` −${money(cart.discount)}` : ''}
              </button>
            )}
            {business?.allow_exchanges && <Link className="cart-action" to="/cambios"><Icon name="swap" size={15} /> Cambios</Link>}
            {cart.lines.length > 0 && <button type="button" className="cart-action" onClick={() => void clearCart()}>Vaciar</button>}
          </div>
        </div>
        {removed && (
          <div className="row between">
            <span className="muted">Se quitó {removed.line.description}</span>
            <button type="button" className="link" onClick={undoRemove}>Deshacer</button>
          </div>
        )}
        {showDisc && canDiscount && cart.lines.length > 0 && (
          <label className="mini">Descuento general $<input inputMode="decimal" value={cart.discount || ''} placeholder="0"
            onChange={(e) => setCart((c) => ({ ...c, discount: Math.min(subtotal, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) }))} /></label>
        )}
        {cart.lines.length === 0 && (
          <div className="pos-empty">
            <span className="pos-empty-emblem"><Icon name="tag" size={26} /></span>
            <p>Agrega productos para empezar, o cobra algo que no está en el catálogo con <strong>Venta rápida</strong>.</p>
          </div>
        )}
        <div className="lines">
          {cart.lines.map((l) => {
            const st = l.variantId ? data.stock[l.variantId] ?? 0 : null
            const parts = l.description.split(' · ')
            const name = parts.length >= 2 ? parts[0] : l.description
            const detail = parts.length >= 2 ? parts.slice(1).join(' · ') : ''
            return (
              <div key={l.id} className="cart-line">
                <span className="cart-photo"><Icon name={productIcon(name)} size={20} /></span>
                <span className="cart-info">
                  <strong>{detail ? `${name} · ${detail}` : name}</strong>
                  <small className="muted">{money(l.unitPrice)} c/u{canDiscount && <> · <button type="button" className="link line-disc-link" onClick={() => setDiscId(discId === l.id ? null : l.id)}>{l.discount > 0 ? `desc. ${money(l.discount)}` : '+ Descuento'}</button></>}</small>
                  {st !== null && l.qty > st && <small className="bad">Solo hay {st} disp.</small>}
                </span>
                <span className="cart-right">
                  <strong className="cart-subtotal">{money(l.qty * l.unitPrice - l.discount)}</strong>
                  <button type="button" className="line-x" aria-label="Quitar" onClick={() => removeLine(l.id)}>✕</button>
                </span>
                <div className="qty">
                  {st !== null && l.qty === st && <span className="qty-stock">{st} disp.</span>}
                  <button onClick={() => setQty(l.id, l.qty - 1)} aria-label="Menos">−</button>
                  <input inputMode="numeric" value={l.qty} onChange={(e) => setQty(l.id, Number(e.target.value.replace(/\D/g, '')) || 1)} aria-label="Cantidad" />
                  <button onClick={() => setQty(l.id, l.qty + 1)} disabled={st !== null && l.qty >= st} aria-label="Más">+</button>
                </div>
                {discId === l.id && canDiscount && (
                  <label className="mini">Descuento $<input inputMode="decimal" value={l.discount || ''} placeholder="0"
                    onChange={(e) => patch(l.id, { discount: Math.min(l.qty * l.unitPrice, Number(e.target.value.replace(/[^0-9.]/g, '')) || 0) })} /></label>
                )}
              </div>
            )
          })}
        </div>
        {cart.lines.length > 0 && (
          <div className={discountTotal > 0 ? 'sum-box' : 'sum-box sum-box-solo'}>
            {discountTotal > 0 && <div className="sum-row"><span>Subtotal</span><strong>{money(gross)}</strong></div>}
            {discountTotal > 0 && <div className="sum-row sum-disc"><span>Descuento</span><strong>−{money(discountTotal)}</strong></div>}
            <div className="sum-row sum-total"><span>Total</span><strong>{money(total)}</strong></div>
          </div>
        )}
        {data.methods.length > 0 && cart.lines.length > 0 && (
          <div className="stack pos-pay">
            <h3>Método de pago</h3>
            <PayMethodGroups methods={data.methods} methodId={payCredit ? null : payMethod} onMethod={(id) => { setPayMethod(id); setPayCredit(false) }} credit={{ active: payCredit, onSelect: () => setPayCredit(true) }} />
            {payCredit && <p className="muted">Venta a crédito: al cobrar eliges el cliente que debe el total.</p>}
          </div>
        )}
        <Button disabled={cart.lines.length === 0 || total <= 0} onClick={() => setPaying(true)}>{payCredit ? `A crédito · ${money(total)}` : `Confirmar y Cobrar · ${money(total)}`}</Button>
      </aside>

      {/* Tira de pistas del estado vacío: dos píldoras chicas con filete
          dorado para que la pantalla se vea terminada sin meter ruido.
          Solo con el carrito vacío y sin búsqueda, como los accesos rápidos. */}
      {cart.lines.length === 0 && q.trim() === '' && data.rows.length > 0 && (
        <div className="pos-hints" aria-hidden="true">
          <span className="pos-hint"><Icon name="search" size={13} /> Búsqueda por talla, color o SKU</span>
          <span className="pos-hint"><Icon name="cash" size={13} /> Cobro inmediato con Venta rápida</span>
        </div>
      )}

      {/* Botón flotante de cobro (AUD-21): en el teléfono el carrito queda
          abajo de todo, así que el cobro siempre está a un toque, sin tener
          que bajar hasta el final de la pantalla. Se esconde mientras haya
          un modal abierto: con z-index por encima del overlay tapaba el
          botón del modal (p. ej. "Guardar nombre" al renombrar) y no se
          podía usar. */}
      {cart.lines.length > 0 && !paying && !pick && !quick && !renaming && !ticket && !scanning && (
        <button type="button" className="btn btn-primary pos-fab" disabled={total <= 0} onClick={() => setPaying(true)}>
          {payCredit ? `A crédito · ${money(total)}` : `Cobrar · ${money(total)}`}
        </button>
      )}

      {pick && (
        <ProductSheet key={pick.id} group={pick} categoryName={catName(pick.categoryId)} stock={data.stock} onClose={() => setPick(null)}
          onAdd={(v) => { add(v); ok(`${v.label} agregada a la venta`); setPick(null) }} />
      )}
      {quick && <QuickModal onClose={() => setQuick(false)} onAdd={(line) => { setCart((c) => ({ ...c, lines: [...c.lines, line] })); setQuick(false) }} />}
      {paying && data.session && (
        <PayModal cart={{ ...cart, discount: canDiscount ? cart.discount : 0 }} total={total} methods={data.methods} customers={data.customers} sessionId={data.session.id} initialMethodId={payMethod ?? undefined} initialCredit={payCredit}
          canDiscount={canDiscount} onDiscount={(d) => setCart((c) => ({ ...c, discount: d }))}
          onCustomer={(id) => setCart((c) => ({ ...c, customerId: id }))} onNewCustomer={(c) => data.setCustomers((x) => [...x, c])}
          onClose={() => setPaying(false)}
          onDone={(saleId, smsPhone) => {
            const c = data.customers.find((c) => c.id === cart.customerId)
            if (profile && branch) clearAmbiguousKeyIf(profile.id, branch.id, cart.key)
            if (profile) clearAmbiguousKeyAnyIf(profile.id, cart.key)
            setPaying(false); dropCart(cart.key); setPayCredit(false); setTicket({ saleId, customerName: c?.name ?? null, smsPhone: smsPhone ?? c?.phone ?? null }); void data.reload()
          }}
          onQueued={() => {
            setPaying(false); dropCart(cart.key); setPayCredit(false); refreshPending()
            ok('Sin internet. La venta quedó guardada y se enviará sola cuando vuelva la conexión.')
          }} />
      )}
      {renaming && (
        <Modal title="Renombrar carrito" onClose={() => setRenaming(null)}>
          <div className="stack">
            <Field label="Nombre del carrito" hint="Ponle el nombre del cliente o de lo que está comprando, por ejemplo María o Blusa rosa.">
              <input value={renameName} maxLength={40} onChange={(e) => setRenameName(e.target.value)} aria-label="Nombre del carrito" />
            </Field>
            <Button onClick={saveRename}>Guardar nombre</Button>
          </div>
        </Modal>
      )}
      {ticket && <Ticket saleId={ticket.saleId} customerName={ticket.customerName} smsPhone={ticket.smsPhone} onClose={() => setTicket(null)} />}
      {scanning && scanEnabled && (
        <Suspense fallback={null}>
          <BarcodeScanner title={`Escanear código · ${business?.name ?? ''}`} status={scanStatus}
            hint="Apunta al código de cada artículo; se agregan a la venta uno tras otro"
            onScan={onScanCode} onClose={() => setScanning(false)} />
        </Suspense>
      )}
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
      <div className="stack sheet-pos">
        <div className="sheet-prod">
          <span className="prod-photo prod-photo-sm"><Icon name={productIcon(group.name, categoryName)} size={24} /></span>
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
  // AUD-68: el precio mínimo de una venta rápida es $5 (decisión del dueño,
  // 2026-12-03). El servidor también lo exige en create_sale.
  const valid = Number(qty) >= 1 && Number(price) >= 5
  return (
    <Modal title="Venta rápida" onClose={onClose}>
      <div className="stack">
        <p className="muted">Para artículos que no están en el catálogo. No se crea ningún producto ni se mueve el inventario.</p>
        <Field label="Descripción (opcional)"><input maxLength={200} value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
        <div className="row">
          <Field label="Cantidad"><input inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Precio de venta"><input inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^0-9.]/g, ''))} /></Field>
        </div>
        {price !== '' && Number(price) < 5 && <p className="bad">El precio mínimo de una venta rápida es $5.</p>}
        <Button disabled={!valid} onClick={() => onAdd({ id: crypto.randomUUID(), variantId: null, description: desc.trim() || 'Venta rápida', unitPrice: round2(Number(price)), qty: Math.floor(Number(qty)), discount: 0 })}>Agregar a la venta</Button>
      </div>
    </Modal>
  )
}
