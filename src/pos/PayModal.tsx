import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText, isNetworkError } from '../lib/errors'
import { cleanAmountInput, money, parseMoney, round2 } from '../lib/money'
import { grossUpSurcharge, methodFee } from '../lib/fees'
import { clearAmbiguousKeyAnyIf, clearAmbiguousKeyIf, writeAmbiguousKey, writeAmbiguousKeyAny } from '../lib/cart'
import { queueSale, type QueuedSale } from '../lib/offlineQueue'
import { withTimeout } from '../lib/timeout'
import { Button, Field, Icon, Modal, useUi } from '../ui/ui'
import { PayMethodGroups } from './PayMethodPicker'
import type { Customer, PayMethod } from '../types'

export interface CartLine { id: string; variantId: string | null; description: string; unitPrice: number; qty: number; discount: number }
export interface Cart { lines: CartLine[]; customerId: string | null; discount: number; key: string; name: string }

interface Props {
  cart: Cart; total: number; methods: PayMethod[]; customers: Customer[]; sessionId: string; initialMethodId?: string
  /** Venta a crédito: el cobro abre sin pago y con el saldo completo a crédito. */
  initialCredit?: boolean
  /** Descuento total editable desde el cobro (solo si quien cobra puede descontar). */
  canDiscount?: boolean
  onDiscount?: (d: number) => void
  onCustomer: (id: string | null) => void; onNewCustomer: (c: Customer) => void
  onClose: () => void; onDone: (saleId: string, smsPhone: string | null) => void
  /** AUD-31: cuando el cobro no llega al servidor por falta de internet, la venta queda en cola. */
  onQueued: (sale: QueuedSale) => void
}

export default function PayModal({ cart, total, methods, customers, sessionId, initialMethodId, initialCredit, canDiscount, onDiscount, onCustomer, onNewCustomer, onClose, onDone, onQueued }: Props) {
  const { business, branch, profile } = useAuth()
  const { err } = useUi()
  const [rows, setRows] = useState<{ methodId: string; amount: string }[]>(() => (
    initialCredit ? [] : initialMethodId ? [{ methodId: initialMethodId, amount: total.toFixed(2) }] : []
  ))
  const [received, setReceived] = useState('')
  const [busy, setBusy] = useState(false)
  const [smsPhone, setSmsPhone] = useState('')
  const [newName, setNewName] = useState('')
  const [newPhone, setNewPhone] = useState('')
  const [adding, setAdding] = useState(false)
  const [cq, setCq] = useState('')
  // Recargo por pago con tarjeta: apagado por defecto; el cliente decide
  // si lo paga. Solo aparece cuando hay un renglón con Clip o Stori.
  const [chargeFee, setChargeFee] = useState(false)
  // Renglón cuyo método se está cambiando (abre el selector agrupado en
  // un modal; al elegir se cambia solo ese renglón y se cierra).
  const [editRow, setEditRow] = useState<number | null>(null)

  // Los importes se validan de verdad (AUD-06): un valor mal escrito como
  // "12.34.56" ya no se convierte en 0 y desaparece en silencio; el cobro se
  // bloquea con un mensaje claro hasta que se corrija.
  const rowAmounts = rows.map((r) => parseMoney(r.amount))
  const hasInvalid = rowAmounts.some((a) => Number.isNaN(a)) || (received !== '' && Number.isNaN(parseMoney(received)))
  const paid = round2(rowAmounts.reduce((s, a) => s + (Number.isNaN(a) ? 0 : a), 0))
  const credit = round2(total - paid)
  const cashPaid = round2(rows.reduce((s, r, i) => s + (methods.find((m) => m.id === r.methodId)?.kind === 'cash' && !Number.isNaN(rowAmounts[i]) ? rowAmounts[i] : 0), 0))
  const receivedAmt = received === '' ? null : parseMoney(received)
  const change = receivedAmt !== null && cashPaid > 0 ? round2(receivedAmt - cashPaid) : null
  // Recargo por pago con tarjeta: los renglones guardan el monto BASE de
  // mercancía; si el cliente acepta pagar la comisión, lo cobrado de cada
  // renglón con tarjeta es base + recargo exacto (gross-up) y el total a
  // cobrar sube con la suma de recargos. Apagado, la comisión la absorbe el
  // dueño y el cobro es el normal. Sin renglones con tarjeta no hay bloque
  // (tampoco si todo queda a crédito).
  const methodById = useMemo(() => new Map(methods.map((m) => [m.id, m])), [methods])
  const feeRows = rows
    .map((r, i) => ({ method: methodById.get(r.methodId), base: Number.isNaN(rowAmounts[i]) ? 0 : rowAmounts[i] }))
    .filter((x): x is { method: PayMethod; base: number } => !!x.method && x.method.fee_percent !== null && x.method.fee_percent !== undefined && x.base > 0)
  const showFee = feeRows.length > 0
  // Lo que se le cobraría al cliente si acepta (recargo exacto) y lo que
  // pagaría el dueño si la absorbe (comisión sobre lo cobrado sin recargo).
  const feeIfCharged = round2(feeRows.reduce((s, x) => s + grossUpSurcharge(x.base, x.method), 0))
  const feeIfAbsorbed = round2(feeRows.reduce((s, x) => s + methodFee(x.base, x.method), 0))
  const surcharge = chargeFee ? feeIfCharged : 0
  const chargeTotal = round2(total + surcharge)
  const chargedPaid = round2(paid + surcharge)
  const shownCustomers = useMemo(() => {
    const t = cq.trim().toLowerCase()
    return customers.filter((c) => !t || c.name.toLowerCase().includes(t) || c.phone.includes(t)).slice(0, 6)
  }, [customers, cq])

  const payAll = (m: PayMethod) => setRows([{ methodId: m.id, amount: total.toFixed(2) }])
  const payAllById = (id: string) => { const m = methodById.get(id); if (m) payAll(m) }
  const setRow = (i: number, patch: Partial<{ methodId: string; amount: string }>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)))

  // Descuento total desde el cobro: se limita al subtotal (total + descuento
  // actual) y se re-basan las filas a una sola con el método principal y el
  // nuevo total; si estaba todo a crédito, las filas siguen vacías y el
  // crédito es el nuevo total. El total y la comisión se recalculan solos
  // cuando Pos pasa el total nuevo.
  const changeDiscount = (raw: string) => {
    if (!onDiscount) return
    const subtotal = round2(total + cart.discount)
    const d = Math.min(subtotal, Number(raw.replace(/[^0-9.]/g, '')) || 0)
    onDiscount(d)
    if (rows.length === 0) return
    setRows([{ methodId: rows[0].methodId, amount: round2(subtotal - d).toFixed(2) }])
  }

  const addCustomer = async () => {
    if (!business || !branch || newName.trim().length < 1) return
    setBusy(true)
    const { data, error } = await supabase.from('customers').insert({ business_id: business.id, branch_id: branch.id, name: newName.trim(), phone: newPhone.trim() }).select('id,name,phone').single()
    setBusy(false)
    if (error) return err(errText(error))
    onNewCustomer(data as Customer); onCustomer((data as Customer).id)
    setAdding(false); setNewName(''); setNewPhone('')
  }

  const submit = async () => {
    if (!branch) return
    if (hasInvalid) return err('Revisa los importes: hay un valor que no es un número válido')
    if (paid > total) return err('El pago es mayor al total')
    // AUD-41: si se escribió efectivo recibido y no alcanza para cubrir el
    // pago en efectivo, el cobro se bloquea: antes la venta se registraba
    // como si el efectivo completo se hubiera recibido.
    if (change !== null && change < 0) return err('El efectivo recibido no alcanza para cubrir el pago en efectivo')
    if (credit > 0 && !cart.customerId) return err('Elige un cliente para dejar saldo a crédito')
    setBusy(true)
    const items = cart.lines.map((l) => (l.variantId
      ? { variant_id: l.variantId, quantity: l.qty, discount: l.discount }
      : { description: l.description, quantity: l.qty, unit_price: l.unitPrice, discount: l.discount }))
    // Lo que se cobra de cada renglón: la base, más el recargo exacto si el
    // cliente aceptó pagar la comisión de ese método.
    const payments = rows.map((r, i) => {
      const m = methodById.get(r.methodId)
      const base = rowAmounts[i]
      const extra = chargeFee && m && m.fee_percent !== null && m.fee_percent !== undefined ? grossUpSurcharge(base, m) : 0
      return { method_id: r.methodId, amount: round2(base + extra) }
    }).filter((r) => r.amount > 0)
    // La clave del carrito evita ventas duplicadas si hay reintentos o cortes de internet
    // AUD-12: si el servidor no responde en 30 s, se avisa en vez de quedarse en "ocupado".
    const { data, error } = await withTimeout(Promise.resolve(supabase.rpc('create_sale', {
      p_branch: branch.id, p_session: sessionId, p_items: items, p_payments: payments,
      p_customer: cart.customerId, p_discount: cart.discount, p_key: cart.key,
      // AUD-41: el efectivo recibido y el cambio quedan guardados en la venta.
      p_received: cashPaid > 0 && receivedAmt !== null ? receivedAmt : null,
      p_change: cashPaid > 0 && change !== null && change > 0 ? change : null,
      p_surcharge: surcharge,
    })), 30000, 'El cobro').catch((e: unknown) => ({ data: null, error: e }))
    setBusy(false)
    if (error) {
      // AUD-31: sin internet la venta queda guardada en el teléfono y se
      // envía sola cuando vuelva la conexión. La clave del carrito es la
      // misma, así que si la venta sí se registró, el reintento no la duplica.
      if (isNetworkError(error) && profile) {
        const queued: QueuedSale = {
          key: cart.key, branchId: branch.id, sessionId,
          items: items as QueuedSale['items'], payments,
          customerId: cart.customerId, discount: cart.discount,
          received: cashPaid > 0 && receivedAmt !== null ? receivedAmt : null,
          change: cashPaid > 0 && change !== null && change > 0 ? change : null,
          smsPhone: smsPhone.trim() || null, total: chargeTotal, surcharge,
          createdAt: new Date().toISOString(), lastError: null,
        }
        if (queueSale(profile.id, branch.id, queued)) { onQueued(queued); return }
        // Si el teléfono no deja guardarla, se usa el aviso de cobro ambiguo
        // de antes: reintentar con este mismo carrito en vez de reconstruirla.
        // La clave se guarda también a nivel de empleado (AUD-07): si cambia
        // de sucursal y vuelve a cobrar ahí, el aviso debe seguir ahí.
        writeAmbiguousKey(profile.id, branch.id, cart.key)
        writeAmbiguousKeyAny(profile.id, cart.key)
        return err('No se pudo confirmar el cobro ni guardar la venta en este teléfono. No la vuelvas a cobrar: reintenta con este mismo carrito o revisa Ventas.')
      }
      if (isNetworkError(error) && profile) { writeAmbiguousKey(profile.id, branch.id, cart.key); writeAmbiguousKeyAny(profile.id, cart.key) }
      return err(isNetworkError(error)
        ? 'No se pudo confirmar el cobro. Es posible que la venta ya se haya registrado: no la vuelvas a cobrar. Reintenta con este mismo carrito o revisa Ventas.'
        : errText(error))
    }
    // Con varios carritos, la clave ambigua solo se limpia si es la de este
    // carrito: borrarla sin comprobar quitaría el aviso de otro carrito.
    if (profile) { clearAmbiguousKeyIf(profile.id, branch.id, cart.key); clearAmbiguousKeyAnyIf(profile.id, cart.key) }
    onDone(data as string, smsPhone.trim() || null)
  }

  const customer = customers.find((c) => c.id === cart.customerId)
  // Si el cliente elegido tiene teléfono, se usa para el ticket por SMS
  // (el cajero puede cambiarlo antes de cobrar).
  useEffect(() => { if (customer?.phone) setSmsPhone(customer.phone) }, [customer?.id, customer?.phone])
  return (
    <Modal title="Cobrar" onClose={onClose}>
      <div className="stack-lg pay-modal">
        <div className="total-box pay-total"><span className="pay-total-label"><span className="pay-total-badge"><Icon name="tag" size={15} /></span>Total a cobrar</span><strong>{money(total)}</strong></div>
        {canDiscount && (
          <label className="mini pay-discount">Descuento total $<input inputMode="decimal" value={cart.discount || ''} placeholder="0" onChange={(e) => changeDiscount(e.target.value)} /></label>
        )}
        <section className="stack">
          <h3>Forma de pago</h3>
          {/* Selector unificado: 4 grupos en una línea; Tarjeta abre Clip/Stori.
              La selección se deriva de las filas, así que refleja también el
              método con el que se abrió el cobro desde Venta. */}
          <PayMethodGroups methods={methods} methodId={rows[0]?.methodId ?? null} onMethod={payAllById} credit={{ active: rows.length === 0, onSelect: () => setRows([]) }} />
          {rows.length === 0 && <p className="muted">Toca una forma de pago para cubrir el total, o deja el saldo a crédito eligiendo un cliente abajo.</p>}
          {rows.map((r, i) => (
            <div key={i} className="stack">
              {/* El método del renglón solo se muestra cuando hay pago
                  combinado (2+ renglones): con un solo renglón el selector
                  de arriba ya dice el método, y repetirlo aquí es justo
                  lo que se veía duplicado. */}
              {rows.length > 1 && (
                <button type="button" className="pay-row-method" onClick={() => setEditRow(i)}>
                  <span>{methodById.get(r.methodId)?.name ?? 'Método de pago'}</span>
                  <span className="chev" aria-hidden="true">›</span>
                </button>
              )}
              <div className="row pay-amount-row">
                <input inputMode="decimal" value={r.amount} onChange={(e) => setRow(i, { amount: cleanAmountInput(e.target.value) })} aria-label="Importe" />
                <button className="link" onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Quitar</button>
              </div>
            </div>
          ))}
          {editRow !== null && rows[editRow] && (
            <Modal title="Forma de pago" onClose={() => setEditRow(null)}>
              <PayMethodGroups methods={methods} methodId={rows[editRow].methodId} onMethod={(id) => { setRow(editRow, { methodId: id }); setEditRow(null) }} />
            </Modal>
          )}
          {hasInvalid && <p className="bad">Revisa los importes: hay un valor que no es un número válido.</p>}
          {methods.length > 0 && (
            <button className="link pay-add" onClick={() => setRows((r) => [...r, { methodId: methods[0].id, amount: Math.max(0, credit).toFixed(2) }])}>+ Agregar otro pago (pago combinado)</button>
          )}
          {showFee && (
            <div className="sum-box">
              <div className="sum-row"><span>Total</span><strong>{money(total)}</strong></div>
              <div className="sum-row"><span>Comisión por pago con tarjeta</span><strong>{money(chargeFee ? feeIfCharged : feeIfAbsorbed)}</strong></div>
              <div className="sum-row sum-total"><span>A cobrar</span><strong>{money(chargeTotal)}</strong></div>
              <label className="fee-toggle">
                <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} />
                <span>Cobrar la comisión al cliente</span>
              </label>
              <p className="muted">{chargeFee
                ? 'El cliente aceptó pagar la comisión: el total a cobrar ya la incluye y el ticket la muestra.'
                : 'Apagado, la comisión la absorbes tú: recibes el total menos la comisión.'}</p>
            </div>
          )}
          {cashPaid > 0 && (
            <Field label="Efectivo recibido (opcional)" hint={change !== null ? (change >= 0 ? `Cambio a entregar: ${money(change)}` : `Faltan ${money(-change)}`) : undefined}>
              <input inputMode="decimal" value={received} onChange={(e) => setReceived(cleanAmountInput(e.target.value))} />
            </Field>
          )}
          {change !== null && change < 0 && <p className="bad">El efectivo recibido no alcanza para cubrir el pago en efectivo.</p>}
        </section>

        <section className="stack">
          <h3>Ticket por SMS (opcional)</h3>
          <Field label="Celular para enviar el ticket" hint="Al terminar la venta podrás enviarle el ticket por SMS.">
            <input inputMode="tel" value={smsPhone} onChange={(e) => setSmsPhone(e.target.value.replace(/[^0-9+ ]/g, ''))} placeholder="10 dígitos" maxLength={15} />
          </Field>
        </section>

        {credit > 0 && (
          <section className="stack">
            <div className="alert alert-warn"><strong>Quedan {money(credit)} a crédito.</strong> Elige al cliente que debe este saldo.</div>
            {customer ? (
              <div className="row between"><span>Cliente: <strong>{customer.name}</strong></span><button className="link" onClick={() => onCustomer(null)}>Cambiar</button></div>
            ) : adding ? (
              <div className="stack">
                <Field label="Nombre del cliente"><input value={newName} onChange={(e) => setNewName(e.target.value)} maxLength={120} /></Field>
                <Field label="Teléfono (opcional)"><input inputMode="tel" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} maxLength={30} /></Field>
                <div className="row"><Button variant="ghost" onClick={() => setAdding(false)}>Cancelar</Button><Button busy={busy} disabled={!newName.trim()} onClick={addCustomer}>Guardar cliente</Button></div>
              </div>
            ) : (
              <div className="stack">
                <input className="search" placeholder="Buscar cliente por nombre o teléfono" value={cq} onChange={(e) => setCq(e.target.value)} aria-label="Buscar cliente por nombre o teléfono" />
                {shownCustomers.map((c) => <button key={c.id} className="pick" onClick={() => onCustomer(c.id)}>{c.name}<small className="muted">{c.phone}</small></button>)}
                <button className="link" onClick={() => setAdding(true)}>+ Cliente nuevo</button>
              </div>
            )}
          </section>
        )}

        <div className="modal-foot pay-foot">
          <p className="fine pay-foot-sum">{credit > 0 ? `${money(chargedPaid)} cobrado · ${money(credit)} a crédito` : `${money(chargeTotal)} cobrado`}</p>
          <Button busy={busy} disabled={hasInvalid || (paid <= 0 && credit <= 0) || paid > total || (change !== null && change < 0)} onClick={submit}>
            {paid <= 0 && credit > 0 ? 'Confirmar venta a crédito' : 'Confirmar y Cobrar'}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
