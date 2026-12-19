import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { dateTime, money } from '../lib/money'
import { applyTheme, logoForTheme, themeForFolio, NEON_ACCENT, useLogos } from '../lib/theme'
import { whatsappUrl } from '../lib/publicCatalog'
import {
  ONLINE_STATUS_LABEL, ORDER_PROGRESS_STEPS, holdRemainingLabel,
  isValidMxPhone, normalizeMxPhone, orderProgressIndex, parseOrderTracking,
  type OrderTracking as Tracking,
} from '../lib/onlineOrders'
import { DELIVERY_METHOD_LABEL, deliveryFeeLabel, trackingLabel } from '../lib/delivery'
import { PREORDER_NOTE } from '../lib/preorder'
import { Button, EmptyState, Icon } from '../ui/ui'

/**
 * Seguimiento público del pedido en línea: /pedido/:folio sin iniciar
 * sesión. Pide el WhatsApp con el que se hizo el pedido y la RPC
 * get_order_status solo responde si folio y teléfono coinciden; sin
 * coincidencia no se revela nada. No muestra la dirección de entrega.
 */
export default function OrderTracking() {
  const { folio: rawFolio } = useParams()
  const folio = (rawFolio ?? '').toUpperCase()
  useLogos()
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [order, setOrder] = useState<Tracking | null>(null)

  // Tema por prefijo del folio (MS- rosa, SP- azul, SA- neón) antes de consultar.
  const theme = themeForFolio(folio)
  useEffect(() => {
    applyTheme(theme, theme === 'neon' ? NEON_ACCENT : theme === 'tech' ? '#0369a1' : '#C81D66')
    document.title = `Seguimiento ${folio}`
  }, [theme, folio])

  const logo = theme === 'neon' ? undefined : logoForTheme(theme === 'tech')

  const lookup = async () => {
    if (busy) return
    if (!isValidMxPhone(phone)) {
      setError('Escribe el WhatsApp de 10 dígitos con el que hiciste tu pedido.')
      return
    }
    setBusy(true)
    setError('')
    const { data, error: rpcError } = await supabase.rpc('get_order_status', {
      p_folio: folio, p_phone: normalizeMxPhone(phone),
    })
    setBusy(false)
    const parsed = rpcError ? null : parseOrderTracking(data)
    if (!parsed) {
      setOrder(null)
      setError('No encontramos un pedido con ese folio y WhatsApp. Revisa que sean los mismos de tu pedido.')
      return
    }
    setOrder(parsed)
  }

  const progress = order ? orderProgressIndex(order.status) : -1
  const hold = order ? holdRemainingLabel(order.expires_at, order.paid) : null
  const tracking = order ? trackingLabel(order.carrier, order.tracking_number) : ''

  return (
    <main className="shop">
      <header className="shop-head">
        <div className="shop-head-main">
          {logo && <img className="shop-logo" src={logo} alt="" />}
          <div className="shop-head-text">
            <h1>{order?.business_name ?? 'Seguimiento de pedido'}</h1>
            <span className="muted">Pedido {folio}</span>
          </div>
        </div>
        <div className="shop-head-actions">
          <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
            href={whatsappUrl(`Hola. Tengo una duda sobre mi pedido en línea ${folio}.`)}>
            WhatsApp
          </a>
        </div>
      </header>

      {!order ? (
        <section className="card stack tracking-lookup">
          <strong>¿Cómo va tu pedido?</strong>
          <p className="muted">
            Escribe el WhatsApp con el que hiciste el pedido {folio} y te
            mostramos su estado, saldo y guía si ya va en camino.
          </p>
          <label className="field">
            <span>Tu WhatsApp (10 dígitos)</span>
            <input maxLength={16} placeholder="Ej. 771 123 4567" value={phone}
              inputMode="tel" autoComplete="tel"
              onChange={(e) => setPhone(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void lookup() }} />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <Button busy={busy} onClick={() => void lookup()}>Ver mi pedido</Button>
          <p className="fine">Solo tú puedes verlo: pedimos tu WhatsApp para cuidar tus datos.</p>
        </section>
      ) : (
        <section className="stack">
          <div className="card stack">
            <div className="order-detail-head">
              <span className={`order-badge order-${order.status}`}>
                {ONLINE_STATUS_LABEL[order.status]}
              </span>
              <span className="muted">{dateTime(order.created_at)}</span>
            </div>
            {order.status === 'cancelado' ? (
              <p className="muted">
                Este pedido fue cancelado y las piezas se liberaron. Si fue un
                error, escríbenos por WhatsApp y lo volvemos a apartar.
              </p>
            ) : (
              <ol className="order-progress" aria-label={`Estado: ${ONLINE_STATUS_LABEL[order.status]}`}>
                {ORDER_PROGRESS_STEPS.map((step, i) => (
                  <li key={step.status} className={i <= progress ? 'done' : ''}>
                    <span className="order-progress-dot">
                      {i < progress ? <Icon name="check" size={12} /> : i + 1}
                    </span>
                    <span>{step.label}</span>
                  </li>
                ))}
              </ol>
            )}
            {hold && <p className="order-hold">{hold}.</p>}
            {order.has_preorder && order.status !== 'cancelado' && (
              <p className="shop-preorder-note">{PREORDER_NOTE}</p>
            )}
            {tracking && <p><strong>{tracking}</strong></p>}
          </div>

          <div className="card stack">
            <strong>Tu pedido</strong>
            <div className="stack order-items">
              {order.items.map((i, idx) => (
                <div key={idx} className="order-item">
                  <span>
                    {i.product_name}
                    {i.variant_label && <small className="muted"> · {i.variant_label}</small>}
                    {i.is_preorder && <small className="shop-preorder-line"> · Preventa</small>}
                  </span>
                  <strong>x{i.qty} · {money(i.unit_price * i.qty)}</strong>
                </div>
              ))}
              <div className="order-item"><span>Productos</span><strong>{money(order.subtotal)}</strong></div>
              {order.discount > 0 && (
                <div className="order-item">
                  <span>Descuento{order.coupon_code ? ` (cupón ${order.coupon_code})` : ''}</span>
                  <strong>-{money(order.discount)}</strong>
                </div>
              )}
              <div className="order-item">
                <span>
                  Envío · {order.delivery_zone_name || DELIVERY_METHOD_LABEL[order.delivery_method]}
                </span>
                <strong>{deliveryFeeLabel(order.delivery_method, order.delivery_fee)}</strong>
              </div>
              <div className="shop-total"><span>Total</span><strong>{money(order.total)}</strong></div>
              <div className="order-item"><span>Pagado</span><strong>{money(order.paid)}</strong></div>
              <div className="order-item"><span>Saldo</span><strong>{money(order.balance)}</strong></div>
            </div>
            {order.balance > 0 && order.status !== 'cancelado' && (
              <p className="muted">
                Tu saldo es {money(order.balance)}. Puedes abonarlo por
                transferencia; mándanos tu comprobante por WhatsApp.
              </p>
            )}
            <a className="btn btn-primary shop-send" target="_blank" rel="noreferrer"
              href={whatsappUrl(`Hola, ${order.business_name}. Es sobre mi pedido en línea ${order.folio}.`)}>
              Escribir por WhatsApp
            </a>
            {order.business_slug && (
              <Link className="btn btn-ghost" to={`/tienda/${order.business_slug}`}>
                Volver a la tienda
              </Link>
            )}
          </div>
        </section>
      )}

      {!folio && (
        <EmptyState icon="cart">
          <p>Este enlace no trae folio de pedido.</p>
          <Link className="btn btn-ghost" to="/tienda">Ver nuestras tiendas</Link>
        </EmptyState>
      )}
    </main>
  )
}
