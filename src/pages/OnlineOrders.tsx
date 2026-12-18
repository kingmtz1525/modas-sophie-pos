import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney } from '../lib/money'
import {
  ONLINE_METHOD_LABEL, ONLINE_ORDER_STATUSES, ONLINE_STATUS_LABEL,
  adminWhatsappMessage, allowedOrderActions, customerWhatsappUrl,
  holdRemainingLabel, orderBalance, parseOnlineOrders, suggestedDeposit,
  type AdminWhatsAppKind, type OnlineOrder, type OnlineOrderStatus,
  type OnlinePaymentMethod,
} from '../lib/onlineOrders'
import { Button, EmptyState, Modal, useUi } from '../ui/ui'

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
  const { business } = useAuth()
  const { ok, err, confirm } = useUi()
  const [orders, setOrders] = useState<OnlineOrder[] | null>(null)
  const [filter, setFilter] = useState<Filter>('activos')
  const [openId, setOpenId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    if (!business) return
    const { data, error } = await supabase.rpc('list_online_orders', { p_business: business.id })
    if (error) { err(errText(error)); setOrders([]); return }
    setOrders(parseOnlineOrders(data))
  }, [business, err])
  useEffect(() => { void load() }, [load])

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
        `¿Cancelar el pedido ${order.folio}? Las piezas vuelven a existencias.${refund}`,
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
              onOpen={() => setOpenId(o.id)} />
          ))}
        </div>
      )}

      {open && (
        <OrderDetail order={open} businessName={business.name} busy={busy}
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

function OrderCard({ order, businessName, onOpen }: {
  order: OnlineOrder
  businessName: string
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
          <span className="muted">{dateTime(order.created_at)}</span>
        </span>
        <span className="order-card-customer">
          {order.customer_name} · {order.customer_phone}
        </span>
        <span className="muted order-card-items">
          {order.items.map((i) => `${i.product_name}${i.variant_label ? ` (${i.variant_label})` : ''} x${i.qty}`).join(' · ')}
        </span>
        <span className="order-card-money">
          <span>Total <strong>{money(order.total)}</strong></span>
          <span>Pagado <strong>{money(order.paid)}</strong></span>
          <span>Saldo <strong>{money(orderBalance(order))}</strong></span>
        </span>
        {hold && <span className="order-hold">{hold}</span>}
      </button>
      {(order.status !== 'entregado' && order.status !== 'cancelado') && (
        <a className="btn btn-ghost btn-sm" target="_blank" rel="noreferrer"
          href={customerWhatsappUrl(order, adminWhatsappMessage(waKind, businessName, order))}>
          WhatsApp al cliente
        </a>
      )}
    </article>
  )
}

function OrderDetail({ order, businessName, busy, onClose, onChanged, onStatus }: {
  order: OnlineOrder
  businessName: string
  busy: boolean
  onClose: () => void
  onChanged: () => void
  onStatus: (status: 'enviado' | 'entregado' | 'cancelado') => void
}) {
  const { ok, err } = useUi()
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState<OnlinePaymentMethod>('transferencia')
  const [note, setNote] = useState('')
  const [paying, setPaying] = useState(false)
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
          {hold && <><br /><span className="order-hold">{hold}</span></>}
          {order.notes && <><br /><span className="muted">{order.notes}</span></>}
        </p>

        <div className="stack order-items">
          {order.items.map((i, idx) => (
            <div key={idx} className="order-item">
              <span>
                {i.product_name}
                {i.variant_label && <small className="muted"> · {i.variant_label}</small>}
                <small className="muted"> · {money(i.unit_price)} c/u</small>
              </span>
              <strong>x{i.qty} · {money(i.unit_price * i.qty)}</strong>
            </div>
          ))}
          <div className="shop-total"><span>Total</span><strong>{money(order.total)}</strong></div>
          <div className="order-item"><span>Pagado</span><strong>{money(order.paid)}</strong></div>
          <div className="order-item"><span>Saldo</span><strong>{money(balance)}</strong></div>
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
                href={customerWhatsappUrl(order, adminWhatsappMessage(b.kind, businessName, order))}>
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
