import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { money } from '../lib/money'
import { applyTheme, logoForThemeName, themeForSlug, NEON_ACCENT, useLogos } from '../lib/theme'
import {
  addShopLine, availabilityLabel, cartCount, cartTotal, filterPublicProducts,
  parsePublicCatalog, publicVariantLabel, readShopCart,
  reconcileShopCart, setShopLineQty, SHOP_SORT_OPTIONS, sortShopProducts,
  whatsappUrl, writeShopCart,
  type PublicCatalogData, type PublicProduct, type ShopCartLine, type ShopSort,
} from '../lib/publicCatalog'
import {
  ONLINE_HOLD_HOURS, isValidCustomerName, isValidMxPhone, normalizeMxPhone,
  orderTrackingUrl, suggestedDeposit, whatsappConfirmedOrderMessage,
} from '../lib/onlineOrders'
import {
  groupDigits, hasPublicPaymentInfo, type PaymentInfo,
} from '../lib/paymentInfo'
import {
  deliveryError, deliveryFeeLabel, deliveryNeedsAddress, emptyDeliveryChoice,
  orderBreakdown, type DeliveryChoice,
} from '../lib/delivery'
import {
  couponDiscount, freeShippingLabel, freeShippingState, normalizeCouponCode,
  parseCouponValidation, productShareUrl, shareProductMessage,
  type CouponValidation,
} from '../lib/growth'
import {
  PREORDER_NOTE, canPreorder, preorderClosesLabel, preorderMissingLabel,
  preorderProgress, preorderProgressLabel, preorderState,
} from '../lib/preorder'
import { errText } from '../lib/errors'
import { Button, EmptyState, Icon, Modal, SearchBox } from '../ui/ui'

/**
 * Tienda pública en línea: /tienda/:slug sin iniciar sesión.
 * El visitante ve solo productos publicados con existencia (RPC
 * get_public_catalog), arma su pedido y lo confirma: la RPC
 * create_online_order lo registra, aparta el stock 24 horas sin anticipo
 * y devuelve el folio real; luego se abre WhatsApp con el pedido listo.
 * Sin cuenta y sin pago en línea. /tienda muestra el selector de negocios.
 */

const SHOPS = [
  { slug: 'modas-sophie', name: 'Modas Sophie', displayName: 'MODAS SOPHIE', detail: 'Ropa y moda para ti', subtitle: 'Catálogo en línea · Pedidos por WhatsApp' },
  { slug: 'sophie-phone', name: 'Sophie Phone', displayName: 'SOPHIE PHONE', detail: 'Accesorios para tu celular', subtitle: 'Catálogo en línea · Pedidos por WhatsApp' },
  { slug: 'sophie-accesorios', name: 'Sophie Accesorios', displayName: 'SOPHIE ACCESORIOS', detail: 'Accesorios para tu micro: Urvan, NV350, Hiace y más', subtitle: 'Accesorios para tu micro · Pedidos por WhatsApp' },
]

/**
 * Foto de producto con respaldo: si la URL está vacía o la imagen falla
 * al cargar (archivo borrado del storage, red, etc.), se muestra el
 * placeholder con la inicial del producto en vez del icono de imagen rota.
 */
function ProductPhoto({ src, name, className, initialClassName }: {
  src: string
  name: string
  className: string
  initialClassName: string
}) {
  const [failedSrc, setFailedSrc] = useState('')
  const url = src.trim()
  if (url && failedSrc !== url) {
    return (
      <img className={className} src={url} alt={name} loading="lazy" decoding="async" width={800} height={800}
        onError={() => setFailedSrc(url)} />
    )
  }
  return (
    <span className={`${className} shop-photo-empty`} aria-hidden="true">
      <span className={initialClassName}>
        {name.trim().charAt(0).toUpperCase() || 'S'}
      </span>
    </span>
  )
}

export default function PublicCatalog() {
  const { slug } = useParams()
  return slug ? <Shop slug={slug.toLowerCase()} /> : <ShopPicker />
}

function ShopPicker() {
  useLogos()
  useEffect(() => { applyTheme('boutique', '#C81D66') }, [])
  return (
    <main className="shop shop-picker">
      <div className="shop-picker-head">
        <h1>Nuestras tiendas en línea</h1>
        <p className="muted">Elige un negocio para ver su catálogo y hacer tu pedido por WhatsApp.</p>
      </div>
      <div className="shop-picker-grid">
        {SHOPS.map((s) => {
          const logo = logoForThemeName(themeForSlug(s.slug))
          return (
            <Link key={s.slug} className="card shop-picker-card" to={`/tienda/${s.slug}`}>
              {logo
                ? <img className="shop-picker-logo" src={logo} alt="" decoding="async" width={168} height={168} />
                : <span className="empty-icon"><Icon name="store" size={22} /></span>}
              <strong>{s.name}</strong>
              <span className="muted">{s.detail}</span>
              <span className="shop-picker-cta">Ver catálogo <Icon name="chevron" size={16} /></span>
            </Link>
          )
        })}
      </div>
    </main>
  )
}

type LoadState =
  | { kind: 'loading' }
  | { kind: 'error' }
  | { kind: 'notfound' }
  | { kind: 'ready'; data: PublicCatalogData }

function Shop({ slug }: { slug: string }) {
  useLogos()
  const [searchParams] = useSearchParams()
  const sharedProductId = searchParams.get('p') ?? ''
  const [state, setState] = useState<LoadState>({ kind: 'loading' })
  const [q, setQ] = useState('')
  const [category, setCategory] = useState('')
  const [sort, setSort] = useState<ShopSort>('destacados')
  const [picked, setPicked] = useState<Record<string, string>>({})
  const [cart, setCart] = useState<ShopCartLine[]>(() => readShopCart(slug))
  const [cartOpen, setCartOpen] = useState(false)
  const [customerName, setCustomerName] = useState('')
  const [customerPhone, setCustomerPhone] = useState('')
  const [placing, setPlacing] = useState(false)
  const [orderError, setOrderError] = useState('')
  const [delivery, setDelivery] = useState<DeliveryChoice>(emptyDeliveryChoice())
  const [couponInput, setCouponInput] = useState('')
  const [coupon, setCoupon] = useState<CouponValidation | null>(null)
  const [couponError, setCouponError] = useState('')
  const [applyingCoupon, setApplyingCoupon] = useState(false)
  const [placed, setPlaced] = useState<{
    folio: string; total: number; subtotal: number; lines: ShopCartLine[]
    delivery: DeliveryChoice; couponCode: string; discount: number
  } | null>(null)

  // Tema del negocio desde el slug, antes de que llegue el catálogo, para
  // que la tienda no parpadee de rosa a azul (o al revés).
  useEffect(() => {
    const theme = themeForSlug(slug)
    applyTheme(theme, theme === 'neon' ? NEON_ACCENT : theme === 'tech' ? '#0369a1' : '#C81D66')
  }, [slug])

  const load = useCallback(async () => {
    setState({ kind: 'loading' })
    const { data, error } = await supabase.rpc('get_public_catalog', { p_slug: slug })
    if (error) { setState({ kind: 'error' }); return }
    const parsed = parsePublicCatalog(data)
    if (!parsed) { setState({ kind: 'notfound' }); return }
    const theme = themeForSlug(parsed.business.slug)
    applyTheme(theme, theme === 'neon' ? NEON_ACCENT : theme === 'tech' ? '#0369a1' : '#C81D66')
    document.title = `${parsed.business.name} · Tienda en línea`
    setCart((lines) => reconcileShopCart(lines, parsed.products))
    setDelivery((prev) => {
      if (prev.zoneId && parsed.delivery_zones.some((z) => z.id === prev.zoneId)) return prev
      const first = parsed.delivery_zones[0]
      return first
        ? { ...prev, method: first.method, zoneId: first.id, zoneName: first.name, fee: first.fee }
        : prev
    })
    setState({ kind: 'ready', data: parsed })
  }, [slug])
  useEffect(() => { void load() }, [load])
  useEffect(() => { writeShopCart(slug, cart) }, [slug, cart])

  const data = state.kind === 'ready' ? state.data : null
  const shown = useMemo(
    () => (data ? filterPublicProducts(sortShopProducts(data.products, sort), q, category) : []),
    [data, q, category, sort],
  )
  const count = cartCount(cart)
  const subtotal = cartTotal(cart)
  // Cupón aplicado: el descuento se recalcula si cambia el carrito; el
  // servidor lo revalida al confirmar (mínimo, vigencia, usos).
  const discount = coupon?.valid && coupon.kind
    ? couponDiscount(coupon.kind, coupon.value, subtotal) : 0
  const shipState = freeShippingState(
    data?.free_shipping_from, subtotal - discount, delivery.method)
  const effectiveFee = shipState.free ? 0 : delivery.fee
  const breakdown = orderBreakdown(subtotal, effectiveFee, discount)
  const total = breakdown.total
  const shipLabel = freeShippingLabel(shipState)

  // Link directo ?p=<id>: al cargar, resalta y lleva a ese producto.
  useEffect(() => {
    if (!data || !sharedProductId) return
    if (!data.products.some((p) => p.id === sharedProductId)) return
    setQ('')
    setCategory('')
    const t = window.setTimeout(() => {
      document.getElementById(`producto-${sharedProductId}`)
        ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 150)
    return () => window.clearTimeout(t)
  }, [data, sharedProductId])

  const applyCoupon = async () => {
    const code = normalizeCouponCode(couponInput)
    if (!code || applyingCoupon) return
    setApplyingCoupon(true)
    setCouponError('')
    const { data: result, error } = await supabase.rpc('validate_coupon', {
      p_slug: slug, p_code: code, p_subtotal: subtotal,
    })
    setApplyingCoupon(false)
    if (error) {
      setCoupon(null)
      setCouponError('No se pudo validar el cupón. Inténtalo otra vez.')
      return
    }
    const parsed = parseCouponValidation(result)
    if (!parsed.valid) { setCoupon(null); setCouponError(parsed.message); return }
    setCoupon(parsed)
    setCouponInput(parsed.code)
  }
  const removeCoupon = () => { setCoupon(null); setCouponInput(''); setCouponError('') }
  const logo = logoForThemeName(themeForSlug(slug))

  const add = (product: PublicProduct) => {
    const variant = product.variants.find((v) => v.id === picked[product.id]) ?? product.variants[0]
    setCart((lines) => addShopLine(lines, {
      variantId: variant.id, productId: product.id, productName: product.name,
      size: variant.size, color: variant.color, price: variant.price,
      maxQty: variant.max_qty, imageUrl: product.image_url,
      isPreorder: product.preorder.sale_mode === 'preventa',
    }))
  }
  const openCart = () => { setOrderError(''); setCartOpen(true) }

  const placeOrder = async () => {
    if (!data || placing) return
    if (!isValidCustomerName(customerName)) {
      setOrderError('Escribe tu nombre para hacer el pedido.')
      return
    }
    if (!isValidMxPhone(customerPhone)) {
      setOrderError('Escribe tu WhatsApp a 10 dígitos para poder confirmarte el pedido.')
      return
    }
    const dError = deliveryError(delivery)
    if (dError) { setOrderError(dError); return }
    setPlacing(true)
    setOrderError('')
    const { data: created, error } = await supabase.rpc('create_online_order', {
      p_slug: slug,
      p_name: customerName.trim(),
      p_phone: normalizeMxPhone(customerPhone),
      p_items: cart.map((l) => ({ variant_id: l.variantId, qty: l.qty })),
      p_delivery: {
        method: delivery.method, zone_id: delivery.zoneId,
        address: delivery.address.trim(), reference: delivery.reference.trim(),
        coupon_code: coupon?.valid ? coupon.code : '',
      },
    })
    setPlacing(false)
    if (error || !created) {
      // Sin folio inventado: se avisa claro y se refresca el catálogo,
      // porque la causa típica es que alguien apartó la última pieza.
      setOrderError(errText(error, 'No se pudo confirmar tu pedido. Inténtalo otra vez.'))
      void load()
      return
    }
    const createdRow = created as {
      folio?: unknown; total?: unknown; subtotal?: unknown
      delivery_fee?: unknown; coupon_code?: unknown; discount?: unknown
    }
    const folio = String(createdRow.folio ?? '')
    const orderTotal = Number(createdRow.total ?? total) || 0
    const orderSubtotal = Number(createdRow.subtotal) || subtotal
    const orderFee = Number(createdRow.delivery_fee ?? effectiveFee) || 0
    setPlaced({
      folio, total: orderTotal, subtotal: orderSubtotal, lines: cart,
      delivery: { ...delivery, fee: orderFee },
      couponCode: typeof createdRow.coupon_code === 'string'
        ? createdRow.coupon_code : (coupon?.code ?? ''),
      discount: Number(createdRow.discount ?? discount) || 0,
    })
    setCart([])
    removeCoupon()
  }

  const shopInfo = SHOPS.find((s) => s.slug === slug)
  const displayName = data?.business.name ?? shopInfo?.displayName ?? 'Tienda en línea'

  return (
    <main className="shop">
      <header className="shop-head">
        <div className="shop-head-main">
          {logo && <img className="shop-logo" src={logo} alt="" decoding="async" width={152} height={152} />}
          <div className="shop-head-text">
            <h1>{displayName}</h1>
            <span className="muted">{shopInfo?.subtitle ?? 'Catálogo en línea · Pedidos por WhatsApp'}</span>
          </div>
        </div>
        <div className="shop-head-actions">
          <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
            href={whatsappUrl(`Hola, ${data?.business.name ?? ''}. Tengo una duda sobre un producto de su catálogo en línea.`)}>
            WhatsApp
          </a>
          <button type="button" className="btn btn-primary btn-sm shop-cart-btn" onClick={openCart}
            aria-label={`Ver tu pedido, ${count} ${count === 1 ? 'pieza' : 'piezas'}`}>
            <Icon name="cart" size={18} />
            <span>Pedido</span>
            {count > 0 && <span className="shop-cart-count">{count}</span>}
          </button>
        </div>
      </header>

      {state.kind === 'loading' && (
        <>
          <p className="shop-loading" role="status">Cargando el catálogo…</p>
          <div className="shop-grid" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="card shop-card shop-card-skel">
                <span className="skel shop-skel-photo" />
                <span className="skel skel-b" />
                <span className="skel skel-c" />
                <span className="skel shop-skel-btn" />
              </div>
            ))}
          </div>
        </>
      )}

      {state.kind === 'error' && (
        <EmptyState icon="refresh">
          <p>No se pudo cargar el catálogo. Revisa tu conexión e inténtalo otra vez.</p>
          <Button onClick={() => void load()}>Reintentar</Button>
        </EmptyState>
      )}

      {state.kind === 'notfound' && (
        <EmptyState icon="store">
          <p>Esta tienda no existe o ya no está disponible.</p>
        </EmptyState>
      )}

      {data && data.products.length === 0 && (
        <div className="card shop-empty">
          <span className="empty-icon"><Icon name="tag" size={24} /></span>
          <strong>Catálogo en preparación</strong>
          <p className="muted">
            Pronto habrá productos aquí. Mientras tanto, pregúntanos por
            WhatsApp qué tenemos disponible o qué pieza ocupas y te la buscamos.
          </p>
          <a className="btn btn-primary" target="_blank" rel="noreferrer"
            href={whatsappUrl(`Hola, ${data.business.name}. ¿Qué productos tienen disponibles?`)}>
            Preguntar por WhatsApp
          </a>
        </div>
      )}

      {data && data.products.length > 0 && (
        <>
          {data.free_shipping_from !== null && (
            <p className="shop-free-shipping">
              Envío gratis a domicilio en compras desde {money(data.free_shipping_from)} de productos.
            </p>
          )}
          <div className="shop-toolbar">
            <SearchBox value={q} onChange={setQ} placeholder="Buscar producto, marca o modelo"
              ariaLabel="Buscar en el catálogo" />
            <div className="shop-toolbar-row">
              {data.categories.length > 0 && (
                <div className="cat-chips shop-cats" role="group" aria-label="Categorías">
                  <button type="button" className={category === '' ? 'cat-chip shop-cat-all on' : 'cat-chip shop-cat-all'}
                    aria-pressed={category === ''} onClick={() => setCategory('')}>
                    <Icon name="grid" size={16} /> Categorías
                  </button>
                  {data.categories.map((c) => (
                    <button key={c} type="button" aria-pressed={category === c}
                      className={category === c ? 'cat-chip on' : 'cat-chip'}
                      onClick={() => setCategory(category === c ? '' : c)}>{c}</button>
                  ))}
                </div>
              )}
              <label className="shop-sort">
                <span>Ordenar</span>
                <select value={sort} aria-label="Ordenar productos"
                  onChange={(e) => setSort(e.target.value as ShopSort)}>
                  {SHOP_SORT_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <p className="shop-count muted" role="status">
              {shown.length} {shown.length === 1 ? 'producto' : 'productos'}
              {category ? ` en ${category}` : ''}
            </p>
          </div>

          {shown.length === 0 ? (
            <EmptyState icon="search">
              <p>Sin resultados para tu búsqueda.</p>
              <Button variant="ghost" onClick={() => { setQ(''); setCategory('') }}>Ver todo el catálogo</Button>
            </EmptyState>
          ) : (
            <div className="shop-grid">
              {shown.map((p) => (
                <ProductCard key={p.id} product={p} slug={slug}
                  businessName={data.business.name}
                  highlighted={p.id === sharedProductId}
                  pickedId={picked[p.id] ?? p.variants[0].id}
                  onPick={(variantId) => setPicked((prev) => ({ ...prev, [p.id]: variantId }))}
                  inCart={cart.filter((l) => l.productId === p.id).reduce((s, l) => s + l.qty, 0)}
                  onAdd={() => add(p)} />
              ))}
            </div>
          )}
        </>
      )}

      <footer className="shop-foot">
        <div className="shop-trust">
          <strong>Compra con confianza</strong>
          <ul>
            <li>Tu pedido se aparta {ONLINE_HOLD_HOURS} horas sin anticipo; con el 50% de anticipo queda asegurado.</li>
            <li>Aceptamos transferencia para tu anticipo y efectivo contra entrega en punto acordado o a domicilio.</li>
            <li>Cambios dentro de 7 días con tu ticket.</li>
            <li>Los productos marcados <strong>Preventa</strong> se apartan con el 50% y se entregan al llegar el pedido, si se alcanza la meta.</li>
            {data?.free_shipping_from != null && (
              <li>Envío gratis a domicilio en compras desde {money(data.free_shipping_from)} de productos.</li>
            )}
            <li>Atención por WhatsApp: 771 755 39 67.</li>
          </ul>
          <p className="muted">Los precios y la disponibilidad se confirman por WhatsApp al hacer tu pedido.</p>
        </div>
      </footer>

      {count > 0 && !cartOpen && (
        <button type="button" className="btn btn-primary shop-fab" onClick={openCart}>
          <Icon name="cart" size={19} />
          Ver pedido · {count} {count === 1 ? 'pieza' : 'piezas'} · {money(total)}
        </button>
      )}

      {cartOpen && data && (
        <Modal title={placed ? 'Pedido confirmado' : 'Tu pedido'} onClose={() => { setCartOpen(false); setPlaced(null) }}>
          {placed ? (
            <div className="stack">
              <p>
                Tu pedido <strong>{placed.folio}</strong> quedó apartado por{' '}
                {ONLINE_HOLD_HOURS} horas.
              </p>
              <div className="stack order-items">
                <div className="order-item"><span>Productos</span><strong>{money(placed.subtotal)}</strong></div>
                {placed.discount > 0 && (
                  <div className="order-item">
                    <span>Descuento{placed.couponCode ? ` (cupón ${placed.couponCode})` : ''}</span>
                    <strong>-{money(placed.discount)}</strong>
                  </div>
                )}
                <div className="order-item">
                  <span>Envío · {placed.delivery.zoneName || 'Punto acordado'}</span>
                  <strong>{deliveryFeeLabel(placed.delivery.method, placed.delivery.fee)}</strong>
                </div>
                <div className="shop-total"><span>Total</span><strong>{money(placed.total)}</strong></div>
                <p className="muted">
                  Anticipo sugerido (50%): {money(suggestedDeposit(placed.total))}.
                  {placed.delivery.method === 'paqueteria' && placed.delivery.fee === 0
                    ? ' El costo de paquetería te lo confirmamos por WhatsApp.'
                    : ''}
                </p>
              </div>
              {placed.lines.some((l) => l.isPreorder) && (
                <p className="shop-preorder-note">{PREORDER_NOTE}</p>
              )}
              <PaymentInfoBox info={data.payment_info} />
              <p className="muted">
                Mándanos el pedido por WhatsApp para confirmar la entrega y el
                anticipo. Sin anticipo, el apartado se libera solo al vencer.
              </p>
              <p>
                <Link className="link" to={`/pedido/${placed.folio}`}>
                  Seguir mi pedido {placed.folio}
                </Link>
                <span className="muted"> con tu WhatsApp.</span>
              </p>
              <a className="btn btn-primary shop-send" target="_blank" rel="noreferrer"
                href={whatsappUrl(whatsappConfirmedOrderMessage({
                  businessName: data.business.name, folio: placed.folio,
                  lines: placed.lines, total: placed.total, customerName,
                  delivery: placed.delivery, subtotal: placed.subtotal,
                  couponCode: placed.couponCode, discount: placed.discount,
                  hasPaymentInfo: hasPublicPaymentInfo(data.payment_info),
                  trackingUrl: orderTrackingUrl(window.location.origin, placed.folio),
                }))}>
                Mandar mi pedido por WhatsApp
              </a>
              <Button variant="ghost" onClick={() => { setCartOpen(false); setPlaced(null) }}>
                Seguir viendo el catálogo
              </Button>
            </div>
          ) : cart.length === 0 ? (
            <div className="stack">
              <p className="muted">Tu pedido está vacío. Agrega productos del catálogo y mándanoslo por WhatsApp.</p>
              <Button variant="ghost" onClick={() => setCartOpen(false)}>Seguir viendo el catálogo</Button>
            </div>
          ) : (
            <div className="stack">
              {cart.map((l) => {
                const label = publicVariantLabel(l.size, l.color)
                return (
                  <div key={l.variantId} className="shop-line">
                    <ProductPhoto src={l.imageUrl} name={l.productName}
                      className="shop-line-photo" initialClassName="shop-line-initial" />
                    <div className="shop-line-main">
                      <strong>{l.productName}</strong>
                      {label && <small className="muted">{label}</small>}
                      {l.isPreorder && (
                        <small className="shop-preorder-line">
                          Preventa · se entrega al llegar el pedido
                        </small>
                      )}
                      <small className="muted">{money(l.price)} c/u</small>
                    </div>
                    <div className="shop-line-side">
                      <strong>{money(l.price * l.qty)}</strong>
                      <div className="stepper sm">
                        <button type="button" aria-label={`Quitar una pieza de ${l.productName}`}
                          onClick={() => setCart((lines) => setShopLineQty(lines, l.variantId, l.qty - 1))}>−</button>
                        <span className="var-qty">{l.qty}</span>
                        <button type="button" aria-label={`Agregar una pieza de ${l.productName}`}
                          disabled={l.qty >= l.maxQty}
                          onClick={() => setCart((lines) => setShopLineQty(lines, l.variantId, l.qty + 1))}>+</button>
                      </div>
                      <button type="button" className="link shop-line-remove"
                        onClick={() => setCart((lines) => setShopLineQty(lines, l.variantId, 0))}>Quitar</button>
                    </div>
                  </div>
                )
              })}
              <div className="online-section stack">
                <strong>¿Cómo quieres recibirlo?</strong>
                {data.delivery_zones.length === 0 ? (
                  <p className="muted">La entrega se acuerda por WhatsApp al confirmar tu pedido.</p>
                ) : (
                  <div className="delivery-options" role="radiogroup" aria-label="Forma de entrega">
                    {data.delivery_zones.map((z) => (
                      <button key={z.id} type="button" role="radio"
                        aria-checked={delivery.zoneId === z.id}
                        className={delivery.zoneId === z.id ? 'delivery-option on' : 'delivery-option'}
                        onClick={() => setDelivery((prev) => ({
                          ...prev, method: z.method, zoneId: z.id, zoneName: z.name, fee: z.fee,
                        }))}>
                        <span>{z.name}</span>
                        <strong>{z.method === 'domicilio' && shipState.free
                          ? 'Gratis' : deliveryFeeLabel(z.method, z.fee)}</strong>
                      </button>
                    ))}
                  </div>
                )}
                {deliveryNeedsAddress(delivery.method) && (
                  <>
                    <label className="field">
                      <span>Dirección de entrega</span>
                      <input maxLength={300} placeholder="Calle, número, colonia y ciudad"
                        value={delivery.address} autoComplete="street-address"
                        onChange={(e) => setDelivery((prev) => ({ ...prev, address: e.target.value }))} />
                    </label>
                    <label className="field">
                      <span>Referencia (opcional)</span>
                      <input maxLength={200} placeholder="Ej. casa azul, entre dos calles"
                        value={delivery.reference}
                        onChange={(e) => setDelivery((prev) => ({ ...prev, reference: e.target.value }))} />
                    </label>
                  </>
                )}
              </div>
              <div className="online-section stack">
                <strong>¿Tienes un cupón?</strong>
                {coupon?.valid ? (
                  <div className="order-item">
                    <span>Cupón <strong>{coupon.code}</strong> aplicado</span>
                    <button type="button" className="link" onClick={removeCoupon}>Quitar</button>
                  </div>
                ) : (
                  <div className="coupon-row">
                    <input maxLength={24} placeholder="Código del cupón" value={couponInput}
                      autoCapitalize="characters" aria-label="Código del cupón"
                      onChange={(e) => setCouponInput(e.target.value.toUpperCase())} />
                    <Button variant="ghost" busy={applyingCoupon}
                      disabled={couponInput.trim() === ''}
                      onClick={() => void applyCoupon()}>Aplicar</Button>
                  </div>
                )}
                {couponError && <p className="form-error" role="alert">{couponError}</p>}
              </div>
              {cart.some((l) => l.isPreorder) && (
                <p className="shop-preorder-note">{PREORDER_NOTE}</p>
              )}
              {shipLabel && <p className="shop-free-shipping">{shipLabel}</p>}
              <div className="stack order-items">
                <div className="order-item"><span>Productos</span><strong>{money(breakdown.subtotal)}</strong></div>
                {breakdown.discount > 0 && (
                  <div className="order-item">
                    <span>Descuento (cupón {coupon?.code})</span>
                    <strong>-{money(breakdown.discount)}</strong>
                  </div>
                )}
                <div className="order-item">
                  <span>Envío</span>
                  <strong>{shipState.free ? 'Gratis' : deliveryFeeLabel(delivery.method, breakdown.deliveryFee)}</strong>
                </div>
                <div className="shop-total"><span>Total</span><strong>{money(total)}</strong></div>
              </div>
              <label className="field">
                <span>Tu nombre</span>
                <input maxLength={80} placeholder="Para saber quién hace el pedido" value={customerName}
                  autoComplete="name"
                  onChange={(e) => setCustomerName(e.target.value)} />
              </label>
              <label className="field">
                <span>Tu WhatsApp (10 dígitos)</span>
                <input maxLength={16} placeholder="Ej. 771 123 4567" value={customerPhone}
                  inputMode="tel" autoComplete="tel"
                  onChange={(e) => setCustomerPhone(e.target.value)} />
              </label>
              {orderError && <p className="form-error" role="alert">{orderError}</p>}
              <Button className="shop-send" busy={placing} onClick={() => void placeOrder()}>
                Confirmar pedido
              </Button>
              <p className="fine">
                Al confirmar, tu pedido se aparta {ONLINE_HOLD_HOURS} horas.
                Anticipo sugerido (50% del total): {money(suggestedDeposit(total))}.
                {delivery.method === 'paqueteria' && delivery.fee === 0
                  ? ' El costo de paquetería se confirma por WhatsApp antes de enviar.'
                  : ' El pago se confirma por WhatsApp.'}
              </p>
            </div>
          )}
        </Modal>
      )}
    </main>
  )
}

/** Datos para el anticipo en el pedido confirmado (fase 4). Si César no
 *  ha capturado datos, se avisa que se pasan por WhatsApp. */
function PaymentInfoBox({ info }: { info: PaymentInfo }) {
  const [copied, setCopied] = useState('')
  if (!hasPublicPaymentInfo(info)) {
    return (
      <div className="online-section stack">
        <strong>Tu anticipo</strong>
        <p className="muted">Te pasamos los datos para tu anticipo por WhatsApp.</p>
      </div>
    )
  }
  const copy = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(label)
    } catch { setCopied('') }
  }
  const row = (label: string, value: string, copyValue?: string) => (
    <div className="order-item" key={label}>
      <span>{label}<br /><strong className="pay-value">{value}</strong></span>
      {copyValue && (
        <button type="button" className="btn btn-ghost btn-sm"
          onClick={() => void copy(label, copyValue)}>
          {copied === label ? 'Copiado' : 'Copiar'}
        </button>
      )}
    </div>
  )
  return (
    <div className="online-section stack">
      <strong>Datos para tu anticipo</strong>
      {info.bank_name && row('Banco', info.bank_name)}
      {info.account_holder && row('Titular', info.account_holder)}
      {info.clabe && row('CLABE', groupDigits(info.clabe), info.clabe)}
      {info.card_number && row('Tarjeta', groupDigits(info.card_number), info.card_number)}
      {info.instructions && <p className="muted">{info.instructions}</p>}
      {info.payment_link && (
        <a className="btn btn-primary shop-send" target="_blank" rel="noreferrer"
          href={info.payment_link}>
          Pagar con link de pago
        </a>
      )}
      <p className="fine">Al transferir, mándanos tu comprobante por WhatsApp con tu folio.</p>
    </div>
  )
}

function ProductCard({ product, slug, businessName, highlighted, pickedId, onPick, inCart, onAdd }: {
  product: PublicProduct
  slug: string
  businessName: string
  highlighted: boolean
  pickedId: string
  onPick: (variantId: string) => void
  inCart: number
  onAdd: () => void
}) {
  const [copied, setCopied] = useState(false)
  const shareUrl = productShareUrl(window.location.origin, slug, product.id)
  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl)
      setCopied(true)
    } catch { setCopied(false) }
  }
  const variant = product.variants.find((v) => v.id === pickedId) ?? product.variants[0]
  const pre = product.preorder
  const isPreorder = pre.sale_mode === 'preventa'
  const preState = preorderState(pre)
  const preClosed = isPreorder && !canPreorder(pre)
  const hasVariants = product.variants.some((v) => publicVariantLabel(v.size, v.color) !== '')
  const pricesDiffer = new Set(product.variants.map((v) => v.price)).size > 1
  return (
    <article id={`producto-${product.id}`}
      className={highlighted ? 'card shop-card shop-card-highlight' : 'card shop-card'}>
      <div className="shop-photo-wrap">
        <ProductPhoto src={product.image_url} name={product.name}
          className="shop-photo" initialClassName="shop-photo-initial" />
        {product.online_featured && <span className="shop-featured">Destacado</span>}
        {isPreorder && (
          <span className="shop-preorder-badge">
            {preClosed ? 'Preventa cerrada' : 'Preventa'}
          </span>
        )}
      </div>
      <div className="shop-card-body">
        <div className="shop-card-top">
          {product.category
            ? <span className="shop-cat-tag">{product.category}</span>
            : product.brand
              ? <span className="shop-cat-tag">{product.brand}</span>
              : <span />}
          <span className="shop-card-share">
            <a className="shop-icon-btn" target="_blank" rel="noreferrer"
              aria-label={`Compartir ${product.name} por WhatsApp`}
              title="Compartir por WhatsApp"
              href={`https://wa.me/?text=${encodeURIComponent(
                shareProductMessage(businessName, product.name, variant.price, shareUrl))}`}>
              <Icon name="share" size={17} />
            </a>
            <button type="button" className="shop-icon-btn"
              aria-label={`Copiar link de ${product.name}`}
              title={copied ? 'Link copiado' : 'Copiar link'}
              onClick={() => void copyLink()}>
              <Icon name={copied ? 'check' : 'link'} size={17} />
            </button>
          </span>
        </div>
        {product.brand && product.category && <span className="shop-brand">{product.brand}</span>}
        <strong className="shop-name">{product.name}</strong>
        {product.description && <p className="shop-desc muted">{product.description}</p>}
        {product.compatible_models.length > 0 && (
          <p className="shop-models muted">Para: {product.compatible_models.join(', ')}</p>
        )}
        {isPreorder && (
          <div className="shop-preorder">
            <div className="shop-preorder-bar" role="progressbar"
              aria-valuemin={0} aria-valuemax={100}
              aria-valuenow={preorderProgress(pre)}
              aria-label={preorderProgressLabel(pre)}>
              <span style={{ width: `${preorderProgress(pre)}%` }} />
            </div>
            <p className="muted shop-preorder-meta">
              {preorderClosesLabel(pre)}
              {preorderMissingLabel(pre) && <> · {preorderMissingLabel(pre)}</>}
              {preState === 'meta-alcanzada' && ' · ¡Ya se alcanzó la meta!'}
              {preState === 'cerrada-sin-meta' && ' · No se alcanzó la meta'}
            </p>
          </div>
        )}
        <div className="shop-price-row">
          <span className="shop-price">
            {pricesDiffer && <small className="shop-price-from">desde</small>}
            {money(variant.price)}
          </span>
        </div>
        <p className={`shop-availability ${preClosed ? 'is-closed'
          : isPreorder ? 'is-preorder'
          : variant.availability === 'low' ? 'is-low' : 'is-ok'}`}>
          <span className="shop-availability-dot" aria-hidden="true" />
          {preClosed
            ? 'Preventa cerrada'
            : isPreorder
              ? `Preventa · ${preorderProgressLabel(pre).toLowerCase()}`
              : availabilityLabel(variant)}
        </p>
        {hasVariants && (
          <div className="chip-row shop-variants" role="group" aria-label={`Talla y color de ${product.name}`}>
            {product.variants.map((v) => (
              <button key={v.id} type="button" aria-pressed={v.id === variant.id}
                className={v.id === variant.id ? 'cat-chip on' : 'cat-chip'}
                onClick={() => onPick(v.id)}>
                {publicVariantLabel(v.size, v.color) || 'Única'}
              </button>
            ))}
          </div>
        )}
        <button type="button" className="shop-add-btn" onClick={onAdd} disabled={preClosed}>
          <Icon name="cart" size={18} />
          <span>
            {preClosed
              ? 'Preventa cerrada'
              : `${isPreorder ? 'Apartar' : 'Agregar'}${inCart > 0 ? ` · ${inCart} en tu pedido` : ''}`}
          </span>
        </button>
        {copied && <p className="shop-copied" role="status">Link copiado</p>}
      </div>
    </article>
  )
}
