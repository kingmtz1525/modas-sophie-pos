import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney } from '../lib/money'
import {
  ONLINE_METHOD_LABEL, ONLINE_ORDER_STATUSES, ONLINE_STATUS_LABEL,
  adminWhatsappMessage, allowedOrderActions, customerWhatsappUrl,
  holdRemainingLabel, orderBalance, orderTrackingUrl, parseOnlineOrders,
  suggestedDeposit,
  type AdminWhatsAppKind, type OnlineOrder, type OnlineOrderStatus,
  type OnlinePaymentMethod,
} from '../lib/onlineOrders'
import {
  DELIVERY_METHODS, DELIVERY_METHOD_LABEL, customerHistoryLabel,
  deliveryFeeLabel, deliverySummary, parseDeliveryZones, trackingLabel,
  type DeliveryMethod, type DeliveryZone,
} from '../lib/delivery'
import {
  emptyPaymentInfo, parsePaymentInfo, paymentInfoError, type PaymentInfo,
} from '../lib/paymentInfo'
import {
  couponValueLabel, isValidCouponCode, normalizeCouponCode, parseCoupons,
  parseOnlineCustomers, reactivationMessage,
  type Coupon, type CouponKind, type OnlineCustomer,
} from '../lib/growth'
import { shopUrl } from '../lib/publicCatalog'
import {
  PREORDER_STATE_LABEL, parsePreorderSummary, preorderClosesLabel,
  preorderProgress, preorderProgressLabel, preorderRefundMessage,
  type PreorderSummary,
} from '../lib/preorder'
import { Button, EmptyState, Modal, SwitchToggle, useUi } from '../ui/ui'

/**
 * Pedidos en línea (fase 2): bandeja de pedidos de la tienda pública.
 * El stock ya quedó apartado al crearse el pedido; aquí se registran
 * abonos, se marca enviado/entregado (al entregar se crea la venta real)
 * o se cancela devolviendo el stock. Todo por RPCs del servidor.
 */

type Filter = 'activos' | OnlineOrderStatus

const FILTER_LABEL: Record<Filter, string> = {
  activos: 'Activos',
  ...ONLINE_STATUS_LABEL,
}

export default function OnlineOrders() {
  const { business, isOwner } = useAuth()
  const { ok, err, confirm } = useUi()
  const [orders, setOrders] = useState<OnlineOrder[] | null>(null)
  const [filter, setFilter] = useState<Filter>('activos')
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [zonesOpen, setZonesOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [couponsOpen, setCouponsOpen] = useState(false)
  const [customersOpen, setCustomersOpen] = useState(false)
  const [preorders, setPreorders] = useState<PreorderSummary[]>([])
  const [paymentInfo, setPaymentInfo] = useState<PaymentInfo | null>(null)
  const [freeShippingFrom, setFreeShippingFrom] = useState<number | null>(null)

  const load = useCallback(async () => {
    if (!business) return
    const { data, error } = await supabase.rpc('list_online_orders', { p_business: business.id })
    if (error) { err(errText(error)); setOrders([]); return }
    setOrders(parseOnlineOrders(data))
    // Resumen de preventas: si la migración 0036 aún no se aplica, la
    // sección simplemente no aparece.
    const { data: summary, error: summaryError } = await supabase
      .rpc('list_preorder_summary', { p_business: business.id })
    setPreorders(summaryError ? [] : parsePreorderSummary(summary))
  }, [business, err])
  useEffect(() => { void load() }, [load])

  // Datos de pago del negocio: van en los mensajes de anticipo. Si la
  // migración 0034 aún no se aplica, simplemente no se incluyen.
  const loadPaymentInfo = useCallback(async () => {
    if (!business) return
    const { data, error } = await supabase.from('business_payment_info')
      .select('bank_name,account_holder,clabe,card_number,payment_link,instructions,free_shipping_from')
      .eq('business_id', business.id).maybeSingle()
    setPaymentInfo(error ? null : parsePaymentInfo(data))
    const threshold = Number(
      (data as { free_shipping_from?: unknown } | null)?.free_shipping_from)
    setFreeShippingFrom(!error && threshold > 0 ? threshold : null)
  }, [business])
  useEffect(() => { void loadPaymentInfo() }, [loadPaymentInfo])

  const counts = useMemo(() => {
    const c: Record<Filter, number> = {
      activos: 0, nuevo: 0, apartado: 0, pagado: 0, enviado: 0, entregado: 0, cancelado: 0,
    }
    for (const o of orders ?? []) {
      c[o.status]++
      if (o.status !== 'entregado' && o.status !== 'cancelado') c.activos++
    }
    return c
  }, [orders])

  const shown = useMemo(() => (orders ?? []).filter((o) =>
    filter === 'activos'
      ? o.status !== 'entregado' && o.status !== 'cancelado'
      : o.status === filter), [orders, filter])

  const open = orders?.find((o) => o.id === openId) ?? null

  const setStatus = async (order: OnlineOrder, status: 'enviado' | 'entregado' | 'cancelado') => {
    if (busy) return
    if (status === 'cancelado') {
      const refund = order.paid > 0
        ? ` Tiene ${money(order.paid)} de abonos: la devolución al cliente se hace a mano.`
        : ''
      if (!await confirm(
        `¿Cancelar el pedido ${order.folio}? ${order.has_preorder
          ? 'El apartado deja de contar para la meta de la preventa.'
          : 'Las piezas vuelven a existencias.'}${refund}`,
        { confirmText: 'Cancelar pedido', danger: true })) return
    }
    if (status === 'entregado' && orderBalance(order) > 0) {
      if (!await confirm(
        `El pedido ${order.folio} tiene saldo de ${money(orderBalance(order))}. ` +
        'Al entregarlo, ese saldo queda como crédito del cliente. ¿Entregar?',
        { confirmText: 'Marcar entregado' })) return
    }
    setBusy(true)
    const { data, error } = await supabase.rpc('set_online_order_status', {
      p_order: order.id, p_status: status,
    })
    setBusy(false)
    if (error) { err(errText(error)); return }
    const ticket = (data as { ticket_no?: unknown } | null)?.ticket_no
    ok(status === 'entregado'
      ? `Pedido ${order.folio} entregado${ticket ? ` · venta #${String(ticket)}` : ''}`
      : status === 'enviado'
        ? `Pedido ${order.folio} marcado como enviado`
        : `Pedido ${order.folio} cancelado, piezas devueltas`)
    if (status !== 'enviado') setOpenId(null)
    void load()
  }

  if (!business) return null

  return (
    <div className="stack-lg">
      {isOwner && (
        <div className="catalog-shop-actions">
          <Button variant="ghost" onClick={() => setZonesOpen(true)}>Zonas de entrega</Button>
          <Button variant="ghost" onClick={() => setPayOpen(true)}>Datos de pago y envío</Button>
          <Button variant="ghost" onClick={() => setCouponsOpen(true)}>Cupones</Button>
          <Button variant="ghost" onClick={() => setCustomersOpen(true)}>Clientes en línea</Button>
        </div>
      )}
      {preorders.length > 0 && (
        <section className="stack preorder-summary" aria-label="Preventas">
          <strong>Preventas</strong>
          {preorders.map((pre) => (
            <article key={pre.product_id} className="card preorder-card">
              <div className="order-card-top">
                <strong>{pre.product_name}</strong>
                <span className={`order-badge preorder-state-${pre.state}`}>
                  {PREORDER_STATE_LABEL[pre.state]}
                </span>
                {!pre.published && <span className="muted">No publicada</span>}
              </div>
              <div className="shop-preorder-bar" role="progressbar"
                aria-valuemin={0} aria-valuemax={100}
                aria-valuenow={preorderProgress({ ...pre, sale_mode: 'preventa' })}
                aria-label={preorderProgressLabel({ ...pre, sale_mode: 'preventa' })}>
                <span style={{ width: `${preorderProgress({ ...pre, sale_mode: 'preventa' })}%` }} />
              </div>
              <p className="muted preorder-card-meta">
                {preorderProgressLabel({ ...pre, sale_mode: 'preventa' })}
                {pre.closes_at && <> · {preorderClosesLabel({ ...pre, sale_mode: 'preventa' })}</>}
              </p>
              {pre.state === 'meta-alcanzada' && (
                <p className="order-history">
                  ¡Meta alcanzada! Ya puedes programar la compra del lote.
                </p>
              )}
              {pre.refunds.length > 0 && (
                <div className="stack preorder-refunds">
                  <strong>Anticipos por devolver</strong>
                  {pre.refunds.map((r) => (
                    <div key={r.order_id} className="order-item">
                      <span>
                        {r.customer_name} · {r.folio}
                        <small className="muted"> · anticipo {money(r.paid)}</small>
                      </span>
                      <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
                        href={customerWhatsappUrl(r, preorderRefundMessage(
                          business.name, pre.product_name, r))}>
                        WhatsApp
                      </a>
                    </div>
                  ))}
                </div>
              )}
            </article>
          ))}
        </section>
      )}
      <div className="cat-chips" role="group" aria-label="Filtrar pedidos por estado">
        {(['activos', ...ONLINE_ORDER_STATUSES] as Filter[]).map((f) => (
          <button key={f} type="button" aria-pressed={filter === f}
            className={filter === f ? 'cat-chip on' : 'cat-chip'}
            onClick={() => setFilter(f)}>
            {FILTER_LABEL[f]} · {counts[f]}
          </button>
        ))}
      </div>

      {orders === null ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => <div key={i} className="card"><span className="skel skel-b" /><span className="skel skel-c" /></div>)}
        </div>
      ) : shown.length === 0 ? (
        <EmptyState icon="cart">
          <p>
            {filter === 'activos'
              ? 'No hay pedidos en línea activos. Cuando un cliente confirme un pedido en tu tienda, aparecerá aquí y las piezas quedarán apartadas.'
              : `No hay pedidos en estado ${FILTER_LABEL[filter].toLowerCase()}.`}
          </p>
        </EmptyState>
      ) : (
        <div className="stack">
          {shown.map((o) => (
            <OrderCard key={o.id} order={o} businessName={business.name}
              paymentInfo={paymentInfo}
              onOpen={() => setOpenId(o.id)} />
          ))}
        </div>
      )}

      {zonesOpen && (
        <DeliveryZones businessId={business.id} onClose={() => setZonesOpen(false)} />
      )}

      {payOpen && (
        <PaymentInfoForm businessId={business.id} initial={paymentInfo}
          initialFreeShippingFrom={freeShippingFrom}
          onClose={() => setPayOpen(false)}
          onSaved={() => { setPayOpen(false); void loadPaymentInfo() }} />
      )}

      {couponsOpen && (
        <CouponsAdmin businessId={business.id} onClose={() => setCouponsOpen(false)} />
      )}

      {customersOpen && (
        <OnlineCustomers businessId={business.id} businessName={business.name}
          shopLink={shopUrl(business.slug, window.location.origin)}
          onClose={() => setCustomersOpen(false)} />
      )}

      {open && (
        <OrderDetail order={open} businessName={business.name} busy={busy}
          paymentInfo={paymentInfo}
          onClose={() => setOpenId(null)}
          onChanged={() => void load()}
          onStatus={(s) => void setStatus(open, s)} />
      )}
    </div>
  )
}

function StatusBadge({ status }: { status: OnlineOrderStatus }) {
  return <span className={`order-badge order-${status}`}>{ONLINE_STATUS_LABEL[status]}</span>
}

function OrderCard({ order, businessName, paymentInfo, onOpen }: {
  order: OnlineOrder
  businessName: string
  paymentInfo: PaymentInfo | null
  onOpen: () => void
}) {
  const hold = holdRemainingLabel(order.expires_at, order.paid)
  const waKind: AdminWhatsAppKind = order.status === 'nuevo' ? 'confirmar' : 'anticipo'
  return (
    <article className="card order-card">
      <button type="button" className="order-card-main" onClick={onOpen}
        aria-label={`Ver pedido ${order.folio} de ${order.customer_name}`}>
        <span className="order-card-top">
          <strong>{order.folio}</strong>
          <StatusBadge status={order.status} />
          {order.has_preorder && <span className="online-badge preorder-badge">Preventa</span>}
          <span className="muted">{dateTime(order.created_at)}</span>
        </span>
        <span className="order-card-customer">
          {order.customer_name} · {order.customer_phone}
        </span>
        <span className="muted order-card-items">
          {order.items.map((i) => `${i.product_name}${i.variant_label ? ` (${i.variant_label})` : ''} x${i.qty}`).join(' · ')}
        </span>
        {order.discount > 0 && (
          <span className="order-history">
            Cupón {order.coupon_code} · -{money(order.discount)}
          </span>
        )}
        <span className="muted order-card-items">
          Entrega: {deliverySummary({ method: order.delivery_method, zoneName: order.delivery_zone_name, fee: order.delivery_fee })}
          {order.delivery_address ? ` · ${order.delivery_address}` : ''}
        </span>
        {customerHistoryLabel(order.customer_orders_count, order.customer_total_spent) && (
          <span className="order-history">
            {customerHistoryLabel(order.customer_orders_count, order.customer_total_spent)}
          </span>
        )}
        <span className="order-card-money">
          <span>Total <strong>{money(order.total)}</strong></span>
          <span>Pagado <strong>{money(order.paid)}</strong></span>
          <span>Saldo <strong>{money(orderBalance(order))}</strong></span>
        </span>
        {hold && <span className="order-hold">{hold}</span>}
      </button>
      {(order.status !== 'entregado' && order.status !== 'cancelado') && (
        <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
          href={customerWhatsappUrl(order, adminWhatsappMessage(waKind, businessName, order, {
            paymentInfo, trackingUrl: orderTrackingUrl(window.location.origin, order.folio),
          }))}>
          WhatsApp al cliente
        </a>
      )}
    </article>
  )
}

function OrderDetail({ order, businessName, busy, paymentInfo, onClose, onChanged, onStatus }: {
  order: OnlineOrder
  businessName: string
  busy: boolean
  paymentInfo: PaymentInfo | null
  onClose: () => void
  onChanged: () => void
  onStatus: (status: 'enviado' | 'entregado' | 'cancelado') => void
}) {
  const { ok, err } = useUi()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<OnlinePaymentMethod>('transferencia')
  const [note, setNote] = useState('')
  const [paying, setPaying] = useState(false)
  const [fee, setFee] = useState(String(order.delivery_fee))
  const [carrier, setCarrier] = useState(order.carrier)
  const [tracking, setTracking] = useState(order.tracking_number)
  const [address, setAddress] = useState(order.delivery_address)
  const [savingDelivery, setSavingDelivery] = useState(false)
  const actions = allowedOrderActions(order.status)
  const hold = holdRemainingLabel(order.expires_at, order.paid)
  const balance = orderBalance(order)

  const registerPayment = async () => {
    const value = parseMoney(amount)
    if (!Number.isFinite(value) || value <= 0) { err('Escribe el monto del abono.'); return }
    if (value > balance) { err(`El abono no puede pasar del saldo de ${money(balance)}.`); return }
    setPaying(true)
    const { error } = await supabase.rpc('register_online_payment', {
      p_order: order.id, p_amount: value, p_method: method, p_note: note.trim(),
    })
    setPaying(false)
    if (error) { err(errText(error)); return }
    ok(`Abono de ${money(value)} registrado en ${order.folio}`)
    setAmount('')
    setNote('')
    onChanged()
  }

  const saveDelivery = async () => {
    const value = parseMoney(fee)
    if (!Number.isFinite(value) || value < 0) { err('Escribe el costo de envío (puede ser 0).'); return }
    setSavingDelivery(true)
    const { error } = await supabase.rpc('update_online_order_delivery', {
      p_order: order.id, p_fee: value, p_carrier: carrier.trim(),
      p_tracking: tracking.trim(), p_address: address.trim(),
    })
    setSavingDelivery(false)
    if (error) { err(errText(error)); return }
    ok(`Entrega del pedido ${order.folio} actualizada`)
    onChanged()
  }

  const waButtons: { kind: AdminWhatsAppKind; label: string }[] = [
    ...(order.status === 'nuevo' ? [{ kind: 'confirmar' as const, label: 'Confirmar pedido' }] : []),
    ...(balance > 0 && actions.pay ? [{ kind: 'anticipo' as const, label: 'Pedir abono' }] : []),
    ...(actions.ship ? [{ kind: 'envio' as const, label: 'Avisar envío' }] : []),
    ...(actions.deliver ? [{ kind: 'entrega' as const, label: 'Avisar entrega' }] : []),
  ]

  return (
    <Modal title={`Pedido ${order.folio}`} onClose={onClose}>
      <div className="stack">
        <div className="order-detail-head">
          <StatusBadge status={order.status} />
          <span className="muted">{dateTime(order.created_at)}</span>
        </div>
        <p>
          <strong>{order.customer_name}</strong> · {order.customer_phone}
          {customerHistoryLabel(order.customer_orders_count, order.customer_total_spent) && (
            <><br /><span className="order-history">
              {customerHistoryLabel(order.customer_orders_count, order.customer_total_spent)}
            </span></>
          )}
          {hold && <><br /><span className="order-hold">{hold}</span></>}
          {order.notes && <><br /><span className="muted">{order.notes}</span></>}
        </p>

        <div className="stack order-items">
          {order.items.map((i, idx) => (
            <div key={idx} className="order-item">
              <span>
                {i.product_name}
                {i.variant_label && <small className="muted"> · {i.variant_label}</small>}
                {i.is_preorder && <small className="shop-preorder-line"> · Preventa</small>}
                <small className="muted"> · {money(i.unit_price)} c/u</small>
              </span>
              <strong>x{i.qty} · {money(i.unit_price * i.qty)}</strong>
            </div>
          ))}
          {order.has_preorder && (
            <p className="shop-preorder-note">
              Trae preventa: se entrega al llegar el pedido, cuando se alcance la meta.
            </p>
          )}
          <div className="order-item"><span>Productos</span><strong>{money(order.subtotal)}</strong></div>
          {order.discount > 0 && (
            <div className="order-item">
              <span>Descuento (cupón {order.coupon_code})</span>
              <strong>-{money(order.discount)}</strong>
            </div>
          )}
          <div className="order-item">
            <span>Envío · {order.delivery_zone_name || DELIVERY_METHOD_LABEL[order.delivery_method]}</span>
            <strong>{deliveryFeeLabel(order.delivery_method, order.delivery_fee)}</strong>
          </div>
          <div className="shop-total"><span>Total</span><strong>{money(order.total)}</strong></div>
          <div className="order-item"><span>Pagado</span><strong>{money(order.paid)}</strong></div>
          <div className="order-item"><span>Saldo</span><strong>{money(balance)}</strong></div>
        </div>

        <div className="online-section stack">
          <strong>Entrega</strong>
          <p className="muted">
            {deliverySummary({ method: order.delivery_method, zoneName: order.delivery_zone_name, fee: order.delivery_fee })}
            {order.delivery_address ? <><br />{order.delivery_address}
              {order.delivery_reference ? ` (${order.delivery_reference})` : ''}</> : null}
            {trackingLabel(order.carrier, order.tracking_number)
              ? <><br />{trackingLabel(order.carrier, order.tracking_number)}</> : null}
          </p>
          {(actions.pay || order.status === 'enviado') && (
            <>
              <div className="order-pay-grid">
                <label className="field">
                  <span>Costo de envío</span>
                  <input inputMode="decimal" value={fee} onChange={(e) => setFee(e.target.value)} />
                </label>
                <label className="field">
                  <span>Paquetería</span>
                  <input maxLength={80} placeholder="Ej. Estafeta" value={carrier}
                    onChange={(e) => setCarrier(e.target.value)} />
                </label>
              </div>
              <label className="field">
                <span>Número de guía</span>
                <input maxLength={80} value={tracking} onChange={(e) => setTracking(e.target.value)} />
              </label>
              <label className="field">
                <span>Dirección de entrega</span>
                <input maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} />
              </label>
              <Button variant="ghost" busy={savingDelivery} onClick={() => void saveDelivery()}>
                Guardar entrega
              </Button>
              <p className="fine">
                Al cambiar el costo se recalcula el total y el saldo. En paquetería,
                captura aquí el costo real cuando lo sepas.
              </p>
            </>
          )}
        </div>

        {order.payments.length > 0 && (
          <div className="stack">
            <strong>Abonos</strong>
            {order.payments.map((p) => (
              <div key={p.id} className="order-item">
                <span>
                  {ONLINE_METHOD_LABEL[p.method]}
                  {p.note && <small className="muted"> · {p.note}</small>}
                  <small className="muted"> · {dateTime(p.created_at)}</small>
                </span>
                <strong>{money(p.amount)}</strong>
              </div>
            ))}
          </div>
        )}

        {waButtons.length > 0 && (
          <div className="order-wa-row">
            {waButtons.map((b) => (
              <a key={b.kind} className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
                href={customerWhatsappUrl(order, adminWhatsappMessage(b.kind, businessName, order, {
                  paymentInfo,
                  trackingUrl: orderTrackingUrl(window.location.origin, order.folio),
                }))}>
                {b.label} por WhatsApp
              </a>
            ))}
          </div>
        )}

        {actions.pay && balance > 0 && (
          <div className="online-section stack">
            <strong>Registrar anticipo o abono</strong>
            <p className="muted">
              Anticipo sugerido (50%): {money(suggestedDeposit(order.total))}.
              Puedes registrar cualquier monto; con el primer abono el apartado ya no vence.
            </p>
            <div className="order-pay-grid">
              <label className="field">
                <span>Monto</span>
                <input inputMode="decimal" placeholder={String(suggestedDeposit(order.total))}
                  value={amount} onChange={(e) => setAmount(e.target.value)} />
              </label>
              <label className="field">
                <span>Método</span>
                <select value={method} onChange={(e) => setMethod(e.target.value as OnlinePaymentMethod)}>
                  <option value="transferencia">Transferencia</option>
                  <option value="efectivo">Efectivo</option>
                  <option value="tarjeta">Tarjeta</option>
                </select>
              </label>
            </div>
            <label className="field">
              <span>Nota o referencia del comprobante (opcional)</span>
              <input maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} />
            </label>
            <Button busy={paying} onClick={() => void registerPayment()}>Registrar abono</Button>
          </div>
        )}

        {(actions.ship || actions.deliver || actions.cancel) && (
          <div className="stack">
            {actions.ship && (
              <Button variant="ghost" disabled={busy} onClick={() => onStatus('enviado')}>
                Marcar enviado
              </Button>
            )}
            {actions.deliver && (
              <Button disabled={busy} onClick={() => onStatus('entregado')}>
                Marcar entregado{balance > 0 ? ' (saldo a crédito)' : ''}
              </Button>
            )}
            {actions.cancel && (
              <Button variant="danger" disabled={busy} onClick={() => onStatus('cancelado')}>
                Cancelar pedido
              </Button>
            )}
            {order.paid > 0 && actions.cancel && (
              <p className="fine">
                Si cancelas, las piezas vuelven a existencias y los {money(order.paid)} de
                abonos se devuelven al cliente a mano.
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  )
}

/** Zonas de entrega del negocio (solo dueño): costos que César fija. */
function DeliveryZones({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const { ok, err, confirm } = useUi()
  const [zones, setZones] = useState<DeliveryZone[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('delivery_zones')
      .select('id,name,method,fee,is_active,sort_order')
      .eq('business_id', businessId)
    if (error) { err(errText(error)); setZones([]); return }
    setZones(parseDeliveryZones(data))
  }, [businessId, err])
  useEffect(() => { void load() }, [load])


  const save = async (zone: DeliveryZone) => {
    setBusyId(zone.id)
    const { error } = await supabase.rpc('save_delivery_zone', {
      p_business: businessId,
      p_id: zone.id.startsWith('new-') ? null : zone.id,
      p_name: zone.name.trim(), p_method: zone.method, p_fee: zone.fee,
      p_active: zone.is_active, p_sort: zone.sort_order,
    })
    setBusyId(null)
    if (error) { err(errText(error)); return }
    ok(`Zona "${zone.name.trim()}" guardada`)
    void load()
  }

  const remove = async (zone: DeliveryZone) => {
    if (zone.id.startsWith('new-')) {
      setZones((prev) => (prev ?? []).filter((z) => z.id !== zone.id))
      return
    }
    if (!await confirm(
      `¿Quitar la zona "${zone.name}"? Si ya se usó en pedidos, solo se desactiva.`,
      { confirmText: 'Quitar zona', danger: true })) return
    setBusyId(zone.id)
    const { data, error } = await supabase.rpc('delete_delivery_zone', {
      p_business: businessId, p_id: zone.id,
    })
    setBusyId(null)
    if (error) { err(errText(error)); return }
    ok((data as { deactivated?: unknown } | null)?.deactivated
      ? `Zona "${zone.name}" desactivada (ya se usó en pedidos)`
      : `Zona "${zone.name}" eliminada`)
    void load()
  }

  const patch = (id: string, changes: Partial<DeliveryZone>) =>
    setZones((prev) => (prev ?? []).map((z) => (z.id === id ? { ...z, ...changes } : z)))

  return (
    <Modal title="Zonas de entrega" onClose={onClose}>
      <div className="stack">
        <p className="muted">
          Estos costos se suman al pedido en la tienda. Las zonas nacen en $0:
          ajusta cada costo a lo que tú cobras. La paquetería en $0 se muestra
          como "costo por confirmar" y lo capturas en cada pedido.
        </p>
        {zones === null ? (
          <div className="stack" aria-hidden="true">
            {[0, 1].map((i) => <div key={i} className="card"><span className="skel skel-b" /></div>)}
          </div>
        ) : (
          <>
            {zones.map((z) => (
              <div key={z.id} className="online-section stack">
                <label className="field">
                  <span>Nombre de la zona</span>
                  <input maxLength={80} value={z.name}
                    onChange={(e) => patch(z.id, { name: e.target.value })} />
                </label>
                <div className="order-pay-grid">
                  <label className="field">
                    <span>Tipo de entrega</span>
                    <select value={z.method}
                      onChange={(e) => patch(z.id, { method: e.target.value as DeliveryMethod })}>
                      {DELIVERY_METHODS.map((m) => (
                        <option key={m} value={m}>{DELIVERY_METHOD_LABEL[m]}</option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span>Costo de envío</span>
                    <input inputMode="decimal" value={String(z.fee)}
                      onChange={(e) => patch(z.id, { fee: parseMoney(e.target.value) || 0 })} />
                  </label>
                </div>
                <SwitchToggle label="Activa en la tienda" checked={z.is_active}
                  onChange={(v) => patch(z.id, { is_active: v })} />
                <div className="order-wa-row">
                  <Button busy={busyId === z.id} onClick={() => void save(z)}>Guardar zona</Button>
                  <Button variant="danger" disabled={busyId === z.id}
                    onClick={() => void remove(z)}>Quitar</Button>
                </div>
              </div>
            ))}
            <Button variant="ghost" onClick={() => setZones((prev) => [...(prev ?? []), {
              id: `new-${Date.now()}`, name: '', method: 'domicilio', fee: 0,
              is_active: true, sort_order: (prev?.length ?? 0) + 1,
            }])}>
              Agregar zona nueva
            </Button>
          </>
        )}
      </div>
    </Modal>
  )
}

/** Datos de pago para anticipos (solo dueño, fase 4). Lo que se capture
 *  aquí se muestra PÚBLICO en la tienda: la advertencia va en el formulario. */
function PaymentInfoForm({ businessId, initial, initialFreeShippingFrom, onClose, onSaved }: {
  businessId: string
  initial: PaymentInfo | null
  initialFreeShippingFrom: number | null
  onClose: () => void
  onSaved: () => void
}) {
  const { ok, err } = useUi()
  const [info, setInfo] = useState<PaymentInfo>(initial ?? emptyPaymentInfo())
  const [freeFrom, setFreeFrom] = useState(
    initialFreeShippingFrom !== null ? String(initialFreeShippingFrom) : '')
  const [saving, setSaving] = useState(false)
  const patch = (changes: Partial<PaymentInfo>) =>
    setInfo((prev) => ({ ...prev, ...changes }))

  const save = async () => {
    const problem = paymentInfoError(info)
    if (problem) { err(problem); return }
    const threshold = freeFrom.trim() === '' ? null : parseMoney(freeFrom)
    if (threshold !== null && (!Number.isFinite(threshold) || threshold <= 0)) {
      err('El monto de envío gratis debe ser mayor a cero o quedar vacío.')
      return
    }
    setSaving(true)
    const { error } = await supabase.rpc('save_payment_info', {
      p_business: businessId,
      p_bank_name: info.bank_name.trim(),
      p_account_holder: info.account_holder.trim(),
      p_clabe: info.clabe.replace(/[^0-9]/g, ''),
      p_card_number: info.card_number.replace(/[^0-9]/g, ''),
      p_payment_link: info.payment_link.trim(),
      p_instructions: info.instructions.trim(),
      p_free_shipping_from: threshold,
    })
    setSaving(false)
    if (error) { err(errText(error)); return }
    ok('Datos de pago y envío guardados')
    onSaved()
  }

  return (
    <Modal title="Datos de pago y envío" onClose={onClose}>
      <div className="stack">
        <p className="alert alert-err">
          Ojo: estos datos se verán <strong>públicos en tu tienda en línea</strong> y
          en el pedido confirmado, para que el cliente te mande su anticipo sin
          preguntar. Captura solo lo que quieras publicar; si dejas todo vacío,
          los datos se pasan por WhatsApp como hasta ahora.
        </p>
        <label className="field">
          <span>Banco</span>
          <input maxLength={80} placeholder="Ej. BBVA" value={info.bank_name}
            onChange={(e) => patch({ bank_name: e.target.value })} />
        </label>
        <label className="field">
          <span>Titular de la cuenta</span>
          <input maxLength={120} value={info.account_holder}
            onChange={(e) => patch({ account_holder: e.target.value })} />
        </label>
        <label className="field">
          <span>CLABE (18 dígitos)</span>
          <input maxLength={24} inputMode="numeric" placeholder="0123 4567 8901 2345 67"
            value={info.clabe}
            onChange={(e) => patch({ clabe: e.target.value })} />
        </label>
        <label className="field">
          <span>Número de tarjeta (16 dígitos, opcional)</span>
          <input maxLength={24} inputMode="numeric" value={info.card_number}
            onChange={(e) => patch({ card_number: e.target.value })} />
        </label>
        <label className="field">
          <span>Link de pago (opcional)</span>
          <input maxLength={500} inputMode="url" placeholder="https://…"
            value={info.payment_link}
            onChange={(e) => patch({ payment_link: e.target.value })} />
        </label>
        <label className="field">
          <span>Instrucciones (opcional)</span>
          <input maxLength={500} placeholder="Ej. En el concepto pon tu folio de pedido"
            value={info.instructions}
            onChange={(e) => patch({ instructions: e.target.value })} />
        </label>
        <label className="field">
          <span>Envío gratis a domicilio desde (opcional)</span>
          <input inputMode="decimal" placeholder="Ej. 500, o déjalo vacío para apagarlo"
            value={freeFrom}
            onChange={(e) => setFreeFrom(e.target.value)} />
        </label>
        <p className="fine">
          Si el cliente compra ese monto o más en productos (ya con descuento
          de cupón), el envío a domicilio le sale gratis y la tienda lo anuncia.
          No aplica a paquetería.
        </p>
        <Button busy={saving} onClick={() => void save()}>Guardar datos de pago y envío</Button>
        <p className="fine">
          Con datos capturados, los mensajes de anticipo por WhatsApp los
          incluyen solos.
        </p>
      </div>
    </Modal>
  )
}

/** Cupones de descuento del negocio (solo dueño, fase 5). */
function CouponsAdmin({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const { ok, err, confirm } = useUi()
  const [coupons, setCoupons] = useState<Coupon[] | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const load = useCallback(async () => {
    const { data, error } = await supabase.from('coupons')
      .select('id,code,kind,value,min_subtotal,max_uses,used_count,expires_at,is_active')
      .eq('business_id', businessId)
    if (error) { err(errText(error)); setCoupons([]); return }
    setCoupons(parseCoupons(data))
  }, [businessId, err])
  useEffect(() => { void load() }, [load])

  const patch = (id: string, changes: Partial<Coupon>) =>
    setCoupons((prev) => (prev ?? []).map((c) => (c.id === id ? { ...c, ...changes } : c)))

  const save = async (coupon: Coupon) => {
    if (!isValidCouponCode(coupon.code)) {
      err('El código debe tener de 3 a 24 caracteres: letras, números, guion o guion bajo.')
      return
    }
    if (!(coupon.value > 0)) { err('El descuento debe ser mayor a cero.'); return }
    if (coupon.kind === 'percent' && coupon.value > 100) {
      err('El porcentaje no puede pasar de 100.')
      return
    }
    setBusyId(coupon.id)
    const { error } = await supabase.rpc('save_coupon', {
      p_business: businessId,
      p_id: coupon.id.startsWith('new-') ? null : coupon.id,
      p_code: normalizeCouponCode(coupon.code),
      p_kind: coupon.kind,
      p_value: coupon.value,
      p_min_subtotal: coupon.min_subtotal,
      p_max_uses: coupon.max_uses,
      p_expires_at: coupon.expires_at,
      p_active: coupon.is_active,
    })
    setBusyId(null)
    if (error) { err(errText(error)); return }
    ok(`Cupón ${normalizeCouponCode(coupon.code)} guardado`)
    void load()
  }

  const remove = async (coupon: Coupon) => {
    if (coupon.id.startsWith('new-')) {
      setCoupons((prev) => (prev ?? []).filter((c) => c.id !== coupon.id))
      return
    }
    if (!await confirm(
      `¿Quitar el cupón ${coupon.code}? Si ya se usó, solo se desactiva.`,
      { confirmText: 'Quitar cupón', danger: true })) return
    setBusyId(coupon.id)
    const { data, error } = await supabase.rpc('delete_coupon', {
      p_business: businessId, p_id: coupon.id,
    })
    setBusyId(null)
    if (error) { err(errText(error)); return }
    ok((data as { deactivated?: unknown } | null)?.deactivated
      ? `Cupón ${coupon.code} desactivado (ya se usó)`
      : `Cupón ${coupon.code} eliminado`)
    void load()
  }

  return (
    <Modal title="Cupones" onClose={onClose}>
      <div className="stack">
        <p className="muted">
          El cliente escribe el código en su pedido y el descuento se aplica
          solo. Compártelo por WhatsApp o en tus estados; si un pedido con
          cupón se cancela, el uso se devuelve.
        </p>
        {coupons === null ? (
          <div className="stack" aria-hidden="true">
            {[0, 1].map((i) => <div key={i} className="card"><span className="skel skel-b" /></div>)}
          </div>
        ) : (
          <>
            {coupons.length === 0 && (
              <p className="muted">Aún no hay cupones. Crea el primero, por ejemplo BIENVENIDA con 10%.</p>
            )}
            {coupons.map((c) => (
              <div key={c.id} className="online-section stack">
                <div className="order-item">
                  <strong>{c.code || 'Cupón nuevo'}</strong>
                  <span className="muted">
                    {couponValueLabel(c.kind, c.value)} · usado {c.used_count}
                    {c.max_uses !== null ? ` de ${c.max_uses}` : ''} veces
                  </span>
                </div>
                <label className="field">
                  <span>Código</span>
                  <input maxLength={24} placeholder="Ej. BIENVENIDA" value={c.code}
                    autoCapitalize="characters"
                    onChange={(e) => patch(c.id, { code: e.target.value.toUpperCase() })} />
                </label>
                <div className="order-pay-grid">
                  <label className="field">
                    <span>Tipo de descuento</span>
                    <select value={c.kind}
                      onChange={(e) => patch(c.id, { kind: e.target.value as CouponKind })}>
                      <option value="percent">Porcentaje (%)</option>
                      <option value="fixed">Monto fijo ($)</option>
                    </select>
                  </label>
                  <label className="field">
                    <span>{c.kind === 'percent' ? 'Porcentaje' : 'Monto'}</span>
                    <input inputMode="decimal" value={String(c.value)}
                      onChange={(e) => patch(c.id, { value: parseMoney(e.target.value) || 0 })} />
                  </label>
                </div>
                <div className="order-pay-grid">
                  <label className="field">
                    <span>Compra mínima de productos ($)</span>
                    <input inputMode="decimal" value={String(c.min_subtotal)}
                      onChange={(e) => patch(c.id, { min_subtotal: parseMoney(e.target.value) || 0 })} />
                  </label>
                  <label className="field">
                    <span>Usos máximos (vacío = sin límite)</span>
                    <input inputMode="numeric"
                      value={c.max_uses === null ? '' : String(c.max_uses)}
                      onChange={(e) => patch(c.id, {
                        max_uses: e.target.value.trim() === ''
                          ? null : Math.max(1, Math.floor(Number(e.target.value) || 1)),
                      })} />
                  </label>
                </div>
                <label className="field">
                  <span>Vigencia (vacío = sin vencimiento)</span>
                  <input type="date"
                    value={c.expires_at ? c.expires_at.slice(0, 10) : ''}
                    onChange={(e) => patch(c.id, {
                      expires_at: e.target.value
                        ? new Date(`${e.target.value}T23:59:59`).toISOString() : null,
                    })} />
                </label>
                <SwitchToggle label="Activo en la tienda" checked={c.is_active}
                  onChange={(v) => patch(c.id, { is_active: v })} />
                <div className="order-wa-row">
                  <Button busy={busyId === c.id} onClick={() => void save(c)}>Guardar cupón</Button>
                  <Button variant="danger" disabled={busyId === c.id}
                    onClick={() => void remove(c)}>Quitar</Button>
                </div>
              </div>
            ))}
            <Button variant="ghost" onClick={() => setCoupons((prev) => [...(prev ?? []), {
              id: `new-${Date.now()}`, code: '', kind: 'percent', value: 10,
              min_subtotal: 0, max_uses: null, used_count: 0,
              expires_at: null, is_active: true,
            }])}>
              Crear cupón nuevo
            </Button>
          </>
        )}
      </div>
    </Modal>
  )
}

/** Clientes que han pedido en línea, para reactivarlos por WhatsApp. */
function OnlineCustomers({ businessId, businessName, shopLink, onClose }: {
  businessId: string
  businessName: string
  shopLink: string
  onClose: () => void
}) {
  const { err } = useUi()
  const [customers, setCustomers] = useState<OnlineCustomer[] | null>(null)

  useEffect(() => {
    void (async () => {
      const { data, error } = await supabase.rpc('list_online_customers', {
        p_business: businessId,
      })
      if (error) { err(errText(error)); setCustomers([]); return }
      setCustomers(parseOnlineCustomers(data))
    })()
  }, [businessId, err])

  return (
    <Modal title="Clientes en línea" onClose={onClose}>
      <div className="stack">
        <p className="muted">
          Quienes ya te pidieron en la tienda. Mándales un mensaje con el
          link para que vuelvan a comprar.
        </p>
        {customers === null ? (
          <div className="stack" aria-hidden="true">
            {[0, 1].map((i) => <div key={i} className="card"><span className="skel skel-b" /></div>)}
          </div>
        ) : customers.length === 0 ? (
          <p className="muted">
            Aún no hay clientes en línea. Cuando alguien confirme un pedido
            en tu tienda, aparecerá aquí.
          </p>
        ) : customers.map((c) => (
          <div key={c.customer_phone} className="online-section stack">
            <div className="order-item">
              <span>
                <strong>{c.customer_name || 'Cliente'}</strong>
                <br /><small className="muted">{c.customer_phone}</small>
              </span>
              <strong>{money(c.total_spent)}</strong>
            </div>
            <p className="muted">
              {c.orders_count} {c.orders_count === 1 ? 'pedido' : 'pedidos'}
              {' · '}{c.delivered_count} entregado{c.delivered_count === 1 ? '' : 's'}
              {c.pending_balance > 0 ? ` · saldo pendiente ${money(c.pending_balance)}` : ''}
              {c.last_order_at ? ` · último ${dateTime(c.last_order_at)}` : ''}
            </p>
            <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
              href={`https://wa.me/52${c.customer_phone}?text=${encodeURIComponent(
                reactivationMessage(businessName, c.customer_name, shopLink))}`}>
              Reactivar por WhatsApp
            </a>
          </div>
        ))}
      </div>
    </Modal>
  )
}
