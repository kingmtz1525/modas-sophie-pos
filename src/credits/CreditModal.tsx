import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, parseMoney, round2 } from '../lib/money'
import { grossUpSurcharge, methodFee } from '../lib/fees'
import { PayMethodGroups } from '../pos/PayMethodPicker'
import Ticket from '../pos/Ticket'
import { Button, Field, Modal, useUi } from '../ui/ui'

interface Credit { id: string; sale_id: string; original_amount: number; balance: number; status: 'open' | 'paid'; created_at: string }
interface Pay { id: string; amount: number; charged_amount: number | null; surcharge_amount: number; balance_before: number; balance_after: number; payment_method_id: string; cashier_id: string; created_at: string }
interface Method { id: string; name: string; kind: 'cash' | 'card' | 'transfer' | 'other'; fee_percent?: number | null; fee_fixed?: number; fee_iva?: boolean }

/** Detalle de un crédito: historial de abonos y registro de nuevos abonos (el servidor valida permiso, caja y saldo). */
export default function CreditModal({ creditId, customerName, onClose, onChanged }: {
  creditId: string; customerName: string; onClose: () => void; onChanged: () => void
}) {
  const { business, branch, profile, canCollectPayments } = useAuth()
  const { err, ok } = useUi()
  const navigate = useNavigate()
  const [credit, setCredit] = useState<Credit | null>(null)
  const [pays, setPays] = useState<Pay[]>([])
  const [methods, setMethods] = useState<Method[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [sessionId, setSessionId] = useState<string | null>(null)
  const [ticketNo, setTicketNo] = useState<number | null>(null)
  const [showSale, setShowSale] = useState(false)
  const [amount, setAmount] = useState('')
  const [methodId, setMethodId] = useState('')
  const [busy, setBusy] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(null)
  // Recargo por pago con tarjeta: apagado por defecto; el cliente decide
  // si lo paga (mismo patrón que la venta en PayModal).
  const [chargeFee, setChargeFee] = useState(false)
  const key = useRef(crypto.randomUUID()) // un reintento tras un corte de internet no duplica el abono

  const load = useCallback(async () => {
    if (!business || !branch || !profile) return
    try {
      const c = await supabase.from('credits').select('id,sale_id,original_amount,balance,status,created_at').eq('id', creditId).single()
      if (c.error) throw c.error
      const cr = c.data as Credit
      const [p, m, s, sale] = await Promise.all([
        supabase.from('credit_payments').select('id,amount,charged_amount,surcharge_amount,balance_before,balance_after,payment_method_id,cashier_id,created_at').eq('credit_id', creditId).order('created_at'),
        supabase.from('payment_methods').select('id,name,kind,fee_percent,fee_fixed,fee_iva').eq('business_id', business.id).eq('is_active', true).order('name'),
        supabase.from('cash_sessions').select('id').eq('branch_id', branch.id).eq('cashier_id', profile.id).eq('status', 'open').maybeSingle(),
        supabase.from('sales').select('ticket_no').eq('id', cr.sale_id).maybeSingle(), // solo visible si la venta es del usuario o es dueño
      ])
      if (p.error) throw p.error
      if (m.error) throw m.error
      setCredit(cr); setPays(p.data as Pay[])
      const ms = m.data as Method[]
      setMethods(ms); setMethodId((cur) => cur || (ms.find((x) => x.kind === 'cash') ?? ms[0])?.id || '')
      setSessionId((s.data as { id: string } | null)?.id ?? null)
      setTicketNo((sale.data as { ticket_no: number } | null)?.ticket_no ?? null)
      // AUD-77: solo se traen los nombres de los cajeros que aparecen en
      // los abonos, no todos los perfiles.
      const ids = [...new Set((p.data as Pay[]).map((x) => x.cashier_id))]
      if (ids.length > 0) {
        const pr = await supabase.from('profiles').select('id,full_name,display_name').in('id', ids)
        if (!pr.error) setNames(Object.fromEntries(((pr.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
      }
    } catch (e) { err(errText(e)) }
  }, [creditId, business, branch, profile, err])
  useEffect(() => { void load() }, [load])

  const submit = async () => {
    if (!credit) return
    const n = parseMoney(amount)
    if (Number.isNaN(n) || n <= 0) return err('Escribe el importe del abono')
    if (n > credit.balance) return err(`El abono no puede ser mayor al saldo (${money(credit.balance)})`)
    if (!sessionId || !methodId) return err('Necesitas una caja abierta y un método de pago')
    setBusy(true)
    try {
      const { data, error } = await supabase.rpc('register_credit_payment', { p_credit: credit.id, p_amount: n, p_method: methodId, p_session: sessionId, p_key: key.current, p_surcharge: surcharge })
      if (error) throw error
      key.current = crypto.randomUUID()
      setAmount(''); setChargeFee(false); ok('Abono registrado'); setReceipt(data as string)
      await load(); onChanged()
    } catch (e) { err(errText(e)) } finally { setBusy(false) }
  }

  const methodName = (id: string) => methods.find((m) => m.id === id)?.name ?? ''
  const paidRow = receipt ? pays.find((p) => p.id === receipt) : null
  // Saldo restante en vivo mientras se captura el abono (solo si el importe es válido).
  const amountNum = credit ? parseMoney(amount) : Number.NaN
  const showRemaining = !!credit && !Number.isNaN(amountNum) && amountNum > 0 && amountNum <= credit.balance
  // Comisión de tarjeta del abono: la base baja el saldo; si el cliente
  // acepta, se cobra base + recargo exacto (gross-up) y el saldo baja
  // solo la base. Apagado, la comisión la absorbe el dueño.
  const selMethod = methods.find((m) => m.id === methodId)
  const hasFee = !!selMethod && selMethod.fee_percent !== null && selMethod.fee_percent !== undefined
  const feeBase = showRemaining ? amountNum : 0
  const feeIfCharged = hasFee ? grossUpSurcharge(feeBase, selMethod) : 0
  const feeIfAbsorbed = hasFee ? methodFee(feeBase, selMethod) : 0
  const surcharge = chargeFee && hasFee ? feeIfCharged : 0
  const chargedTotal = round2(feeBase + surcharge)

  return (
    <Modal title={`Crédito · ${customerName}`} onClose={onClose}>
      {!credit ? (
        <div className="stack" aria-hidden="true">
          {[0, 1].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : (
        <div className="stack-lg">
          <div className="card">
            <div className="row between"><span className="muted">{ticketNo ? `Venta #${ticketNo}` : 'Venta a crédito'} · {dateTime(credit.created_at)}</span>
              <span className={credit.status === 'paid' ? 'badge on' : 'badge'}>{credit.status === 'paid' ? 'Liquidado' : 'Pendiente'}</span></div>
            <div className="trow"><span>Crédito original</span><strong>{money(credit.original_amount)}</strong></div>
            <div className="trow total"><span>Saldo</span><span>{money(credit.balance)}</span></div>
            {ticketNo && <button className="link" onClick={() => setShowSale(true)}>Ver ticket de la venta</button>}
          </div>

          {credit.status === 'open' && (
            canCollectPayments ? (
              sessionId ? (
                <section className="stack">
                  <h3>Registrar abono</h3>
                  <Field label="Importe"><input inputMode="decimal" placeholder={String(credit.balance)} value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
                  <button className="link" onClick={() => setAmount(String(credit.balance))}>Liquidar todo ({money(credit.balance)})</button>
                  <div className="quick-chips">
                    <button type="button" className="quick-chip" disabled={credit.balance < 50} onClick={() => setAmount('50')}>$50</button>
                    <button type="button" className="quick-chip" disabled={credit.balance < 100} onClick={() => setAmount('100')}>$100</button>
                    <button type="button" className="quick-chip" onClick={() => setAmount(String(Math.round(credit.balance / 2 * 100) / 100))}>50%</button>
                  </div>
                  {showRemaining && !hasFee && <p className="muted">Saldo restante después del abono: <strong className="amt-accent">{money(credit.balance - amountNum)}</strong></p>}
                  <div className="field"><span>Método de pago</span>
                    <PayMethodGroups methods={methods} methodId={methodId || null} onMethod={setMethodId} />
                  </div>
                  {hasFee && showRemaining && (
                    <div className="sum-box">
                      <div className="sum-row"><span>Abono al saldo</span><strong>{money(amountNum)}</strong></div>
                      <div className="sum-row"><span>Comisión {selMethod.name}</span><strong>{money(chargeFee ? feeIfCharged : feeIfAbsorbed)}</strong></div>
                      <div className="sum-row sum-total"><span>Total a cobrar</span><strong>{money(chargedTotal)}</strong></div>
                      <div className="sum-row"><span>Saldo restante</span><strong>{money(credit.balance - amountNum)}</strong></div>
                      <label className="fee-toggle">
                        <input type="checkbox" checked={chargeFee} onChange={(e) => setChargeFee(e.target.checked)} />
                        <span>Cobrar la comisión al cliente</span>
                      </label>
                      <p className="muted">{chargeFee
                        ? 'El cliente aceptó pagar la comisión: se cobra el total y el saldo baja solo el abono.'
                        : 'Apagado, la comisión la absorbes tú: el saldo baja el abono completo.'}</p>
                    </div>
                  )}
                  <Button onClick={submit} busy={busy}>Registrar abono</Button>
                </section>
              ) : (
                <div className="alert alert-warn">Para registrar abonos necesitas una caja abierta. <Link className="link" to="/caja" onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
                  e.preventDefault()
                  // Cerrar el modal de forma síncrona y navegar con replace:
                  // /caja REEMPLAZA la entrada del modal, así la limpieza
                  // diferida ve que la entrada ya no es la actual y no llama
                  // a history.back() (sin travesía encolada que se coma la
                  // ruta; diferir la navegación un tick no basta, ver Shell).
                  flushSync(() => onClose())
                  navigate('/caja', { replace: true })
                }}>Ir a Caja</Link></div>
              )
            ) : <div className="alert alert-warn">No tienes autorización para registrar abonos. Pídesela al dueño.</div>
          )}

          <section className="stack">
            <h3>Abonos anteriores</h3>
            {pays.length === 0 && <p className="muted">Todavía no hay abonos.</p>}
            {pays.map((p) => (
              <div key={p.id} className="assign">
                <div className="row between"><strong>{money(p.amount)}</strong><span className="muted">{dateTime(p.created_at)}</span></div>
                <small className="muted">{methodName(p.payment_method_id)} · saldo {money(p.balance_before)} → {money(p.balance_after)}{p.surcharge_amount > 0 ? ` · incluye comisión ${money(p.surcharge_amount)} · cobrado ${money(p.charged_amount ?? p.amount)}` : ''}{names[p.cashier_id] ? ` · ${names[p.cashier_id]}` : ''}</small>
              </div>
            ))}
          </section>
        </div>
      )}
      {showSale && credit && <Ticket saleId={credit.sale_id} customerName={customerName} onClose={() => setShowSale(false)} />}
      {paidRow && credit && (
        <Modal title="Comprobante de abono" onClose={() => setReceipt(null)}>
          <div className="stack">
            <div className="ticket">
              <div className="t-center"><strong>{business?.name}</strong><br />{branch?.name}</div>
              <div className="t-line" />
              <div className="t-row"><span>Abono</span><span>{dateTime(paidRow.created_at)}</span></div>
              <div className="t-sub">Cliente: {customerName}{ticketNo ? ` · Venta #${ticketNo}` : ''}</div>
              <div className="t-line" />
              <div className="t-row"><span>Saldo anterior</span><span>{money(paidRow.balance_before)}</span></div>
              <div className="t-row t-total"><span>Abono ({methodName(paidRow.payment_method_id)})</span><span>{money(paidRow.amount)}</span></div>
              {paidRow.surcharge_amount > 0 && <>
                <div className="t-row"><span>Comisión por pago con tarjeta</span><span>{money(paidRow.surcharge_amount)}</span></div>
                <div className="t-row t-total"><span>Total cobrado</span><span>{money(paidRow.charged_amount ?? paidRow.amount)}</span></div>
              </>}
              <div className="t-row t-total"><span>Saldo actual</span><span>{money(paidRow.balance_after)}</span></div>
              <div className="t-line" />
              <div className="t-center t-sub">Atendió: {names[paidRow.cashier_id] ?? (profile?.display_name?.trim() || profile?.full_name || 'Sin nombre')}</div>
            </div>
            <div className="row no-print"><Button variant="ghost" onClick={() => window.print()}>Imprimir</Button><Button onClick={() => setReceipt(null)}>Listo</Button></div>
          </div>
        </Modal>
      )}
    </Modal>
  )
}
