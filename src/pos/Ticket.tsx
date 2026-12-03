import { useEffect, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money } from '../lib/money'
import { Button, Modal } from '../ui/ui'

interface Sale { id: string; ticket_no: number; created_at: string; subtotal: number; discount: number; total: number; paid_amount: number; credit_amount: number; received_amount: number | null; change_amount: number | null }
interface Item { id: string; description: string; quantity: number; unit_price: number; discount: number; line_total: number }
interface Pay { id: string; payment_method_id: string; amount: number }

/** Ticket de una venta (se vuelve a leer del servidor: lo que se imprime es lo que quedó registrado). */
export default function Ticket({ saleId, customerName, onClose }: { saleId: string; customerName: string | null; onClose: () => void }) {
  const { business, branch, profile } = useAuth()
  const [sale, setSale] = useState<Sale | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [pays, setPays] = useState<Pay[]>([])
  const [methods, setMethods] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    (async () => {
      try {
        const [s, i, p, m] = await Promise.all([
          supabase.from('sales').select('id,ticket_no,created_at,subtotal,discount,total,paid_amount,credit_amount,received_amount,change_amount').eq('id', saleId).single(),
          supabase.from('sale_items').select('id,description,quantity,unit_price,discount,line_total').eq('sale_id', saleId).order('id'),
          supabase.from('sale_payments').select('id,payment_method_id,amount').eq('sale_id', saleId),
          supabase.from('payment_methods').select('id,name'),
        ])
        for (const r of [s, i, p, m]) if (r.error) throw r.error
        setSale(s.data as Sale); setItems(i.data as Item[]); setPays(p.data as Pay[])
        setMethods(Object.fromEntries((m.data as { id: string; name: string }[]).map((x) => [x.id, x.name])))
      } catch (e) { setError(errText(e)) }
    })()
  }, [saleId])

  return (
    <Modal title="Venta registrada" onClose={onClose}>
      {error && <div className="alert alert-err">{error}</div>}
      {!sale ? !error && <p className="muted">Cargando ticket…</p> : (
        <div className="stack">
          <div className="alert alert-ok no-print">✔ Venta #{sale.ticket_no} guardada correctamente</div>
          <div className="ticket">
            <div className="t-center"><strong>{business?.name}</strong><br />{branch?.name}{branch?.address ? <><br />{branch.address}</> : null}</div>
            <div className="t-line" />
            <div className="t-row"><span>Ticket #{sale.ticket_no}</span><span>{dateTime(sale.created_at)}</span></div>
            <div className="t-sub">Atendió: {profile?.display_name?.trim() || profile?.full_name}{customerName ? ` · Cliente: ${customerName}` : ''}</div>
            <div className="t-line" />
            {items.map((l) => (
              <div key={l.id}>
                <div>{l.description}</div>
                <div className="t-item"><span>{l.quantity} × {money(l.unit_price)}{Number(l.discount) > 0 ? ` (−${money(l.discount)})` : ''}</span><span>{money(l.line_total)}</span></div>
              </div>
            ))}
            <div className="t-line" />
            <div className="t-row"><span>Subtotal</span><span>{money(sale.subtotal)}</span></div>
            {Number(sale.discount) > 0 && <div className="t-row"><span>Descuento</span><span>−{money(sale.discount)}</span></div>}
            <div className="t-row t-total"><span>TOTAL</span><span>{money(sale.total)}</span></div>
            {pays.map((p) => <div key={p.id} className="t-row"><span>Pago {methods[p.payment_method_id] ?? ''}</span><span>{money(p.amount)}</span></div>)}
            {sale.received_amount !== null && <div className="t-row"><span>Efectivo recibido</span><span>{money(sale.received_amount)}</span></div>}
            {sale.change_amount !== null && sale.change_amount > 0 && <div className="t-row"><span>Cambio</span><span>{money(sale.change_amount)}</span></div>}
            {Number(sale.credit_amount) > 0 && <div className="t-row t-total"><span>A CRÉDITO (saldo)</span><span>{money(sale.credit_amount)}</span></div>}
            <div className="t-line" />
            <div className="t-center t-sub">¡Gracias por su compra!</div>
          </div>
          <div className="row no-print">
            <Button variant="ghost" onClick={() => window.print()}>Imprimir</Button>
            <Button onClick={onClose}>Listo</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
