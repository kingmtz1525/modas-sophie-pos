import { useEffect, useState, type CSSProperties } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime, money, round2 } from '../lib/money'
import { businessLogoPrint, readableAccent, useLogos } from '../lib/theme'
import { buildTicketPdf, EXCHANGE_POLICY, POLICY_HEADER, POLICY_LEAD, type TicketPdfData } from '../lib/ticketPdf'
import { getSavedPrinterName, isBluetoothSupported, printTicketBluetooth } from '../lib/bluetoothPrint'
import { normalizePhone, smsTicketText, smsTicketTextFull, smsUrl, uploadTicketPdf } from '../lib/smsTicket'
import { Button, Field, Modal } from '../ui/ui'

interface Sale { id: string; note: string | null; cashier_id: string; ticket_no: number; created_at: string; subtotal: number; discount: number; total: number; paid_amount: number; credit_amount: number; received_amount: number | null; change_amount: number | null; surcharge_amount: number; fee_amount: number }
interface Item { id: string; description: string; quantity: number; unit_price: number; discount: number; line_total: number }
interface Pay { id: string; payment_method_id: string; amount: number }

/** Ticket de una venta (se vuelve a leer del servidor: lo que se imprime es lo que quedó registrado). */
export default function Ticket({ saleId, customerName, smsPhone, onClose }: { saleId: string; customerName: string | null; smsPhone?: string | null; onClose: () => void }) {
  const { business, branch } = useAuth()
  useLogos() // el logo del negocio para el encabezado del ticket
  // Color del negocio para el ticket (fiusha en Modas Sophie, azul en Sophie Phone).
  const accent = readableAccent(business?.accent_color ?? '#C81D66')
  const logo = businessLogoPrint(business) // neón no imprime: nombre en texto
  const [sale, setSale] = useState<Sale | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [pays, setPays] = useState<Pay[]>([])
  const [methods, setMethods] = useState<Record<string, string>>({})
  // Nombre de quien VENDIÓ (sales.cashier_id), no de quien abre el ticket.
  // Si no se puede obtener, el renglón Atendió se omite: nunca un nombre falso.
  const [cashierName, setCashierName] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [phone, setPhone] = useState(smsPhone ?? '')
  const [sending, setSending] = useState(false)
  const [pdfUrl, setPdfUrl] = useState<string | null>(null)
  const [smsMsg, setSmsMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  // Impresión directa por Bluetooth (BLE + ESC/POS): nombre de la última
  // impresora conectada y estado del último intento.
  const [btBusy, setBtBusy] = useState(false)
  const [btMsg, setBtMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [btPrinter, setBtPrinter] = useState<string | null>(() => getSavedPrinterName())
  // Ancho del papel de la impresora térmica (58 mm o 80 mm): se guarda en
  // este teléfono y se cambia en Mi cuenta → Ticket e impresora, para que
  // en la venta no haya que elegirlo cada vez: Imprimir usa ese tamaño
  // directo, igual que el envío por Bluetooth.
  const [width] = useState<'58' | '80'>(() => (localStorage.getItem('msp.ticket-width') === '58' ? '58' : '80'))
  // Nota de entrega oculta por ahora: Cesar no tiene envíos todavía.
  // Cuando los tenga, poner SHOW_DELIVERY en true y vuelve a aparecer
  // en la venta (impresión normal y por Bluetooth).
  const SHOW_DELIVERY = false
  // Nota de entrega: el mismo ticket + un bloque de firma para quien entrega
  // la mercancía. Es un botón aparte (no automático) para no gastar papel en
  // las ventas de mostrador. Al terminar de imprimir, el bloque se quita.
  const [delivery, setDelivery] = useState(false)
  useEffect(() => {
    const done = () => setDelivery(false)
    window.addEventListener('afterprint', done)
    return () => window.removeEventListener('afterprint', done)
  }, [])
  const printTicket = () => { setDelivery(false); setTimeout(() => window.print(), 60) }
  const printDelivery = () => { setDelivery(true); setTimeout(() => window.print(), 60) }

  useEffect(() => {
    (async () => {
      try {
        const [s, i, p, m] = await Promise.all([
          supabase.from('sales').select('id,note,cashier_id,ticket_no,created_at,subtotal,discount,total,paid_amount,credit_amount,received_amount,change_amount,surcharge_amount,fee_amount').eq('id', saleId).single(),
          supabase.from('sale_items').select('id,description,quantity,unit_price,discount,line_total').eq('sale_id', saleId).order('id'),
          supabase.from('sale_payments').select('id,payment_method_id,amount').eq('sale_id', saleId),
          supabase.from('payment_methods').select('id,name'),
        ])
        for (const r of [s, i, p, m]) if (r.error) throw r.error
        setSale(s.data as Sale); setItems(i.data as Item[]); setPays(p.data as Pay[])
        const cp = await supabase.from('profiles').select('full_name,display_name').eq('id', (s.data as Sale).cashier_id).maybeSingle()
        if (!cp.error && cp.data) setCashierName(cp.data.display_name?.trim() || cp.data.full_name || null)
        setMethods(Object.fromEntries((m.data as { id: string; name: string }[]).map((x) => [x.id, x.name])))
      } catch (e) { setError(errText(e)) }
    })()
  }, [saleId])

  // Venta de pedido en línea (fase 4): el ticket no lleva la dirección del
  // local (ya no se atiende ahí), lleva la tienda en línea y el WhatsApp.
  const isOnlineSale = (sale?.note ?? '').startsWith('Pedido en línea')
  const ONLINE_TICKET_LINE = 'Tienda en línea · WhatsApp 771 755 39 67'

  // Datos del ticket (mismo contenido para el PDF por SMS y para la
  // impresora Bluetooth): lo que se imprime es lo que quedó registrado.
  const ticketData = (): TicketPdfData | null => {
    if (!sale) return null
    return {
      businessName: business?.name ?? '',
      businessPhone: isOnlineSale ? null : business?.phone ?? null,
      branchName: branch?.name ?? '',
      branchAddress: isOnlineSale ? ONLINE_TICKET_LINE : branch?.address ?? null,
      ticketNo: sale.ticket_no, dateTime: dateTime(sale.created_at),
      cashier: cashierName ?? '', customerName,
      items: items.map((l) => ({ description: l.description, quantity: l.quantity, unitPrice: l.unit_price, discount: l.discount, lineTotal: l.line_total })),
      subtotal: sale.subtotal, discount: sale.discount, total: sale.total,
      pays: pays.map((p) => ({ method: methods[p.payment_method_id] ?? '', amount: p.amount })),
      received: sale.received_amount, change: sale.change_amount, credit: sale.credit_amount,
      surcharge: sale.surcharge_amount ?? 0,
      accent: business?.accent_color ?? null, logo: logo ?? null,
    }
  }

  // Enviar el ticket por SMS: se genera el PDF en el teléfono, se sube al
  // almacenamiento y se abre la app de mensajes con el texto listo
  // (negocio, gracias, TOTAL y link del PDF). El envío usa el plan del
  // teléfono, sin costo extra. Si no se puede subir el PDF, se manda el
  // ticket completo en texto para que el cliente lo reciba de todos modos.
  const sendSms = async () => {
    if (!sale) return
    const normalized = normalizePhone(phone)
    if (!normalized) {
      setSmsMsg({ kind: 'err', text: 'Escribe un celular válido de 10 dígitos para enviar el ticket.' })
      return
    }
    setSending(true); setSmsMsg(null)
    const data = ticketData()
    if (!data) { setSending(false); return }
    try {
      const blob = await buildTicketPdf(data)
      const url = await uploadTicketPdf(sale.id, blob)
      setPdfUrl(url)
      window.location.href = smsUrl(normalized, smsTicketText(data.businessName, data.ticketNo, data.total, url))
      setSmsMsg({ kind: 'ok', text: 'Se abrió tu app de mensajes: toca Enviar para mandar el ticket.' })
    } catch {
      window.location.href = smsUrl(normalized, smsTicketTextFull(data))
      setSmsMsg({ kind: 'ok', text: 'No se pudo subir el PDF, así que el ticket se envía en texto. Se abrió tu app de mensajes: toca Enviar.' })
    } finally { setSending(false) }
  }

  const copyLink = async () => {
    if (!pdfUrl) return
    try {
      await navigator.clipboard.writeText(pdfUrl)
      setSmsMsg({ kind: 'ok', text: 'Link del PDF copiado.' })
    } catch { setSmsMsg({ kind: 'err', text: 'No se pudo copiar el link.' }) }
  }

  // Imprimir directo por Bluetooth (BLE + ESC/POS, por ejemplo la Goojprt
  // PT-210): conecta con la impresora si hace falta y manda el ticket sin
  // abrir otra app. Solo funciona en Chrome, la PWA instalada o la APK.
  // Con `withDelivery` imprime el ticket + el bloque de nota de entrega
  // para firmar (igual que el botón "Nota de entrega" de la impresión
  // normal, pero directo a la impresora Bluetooth).
  const printBluetooth = async (withDelivery: boolean) => {
    const data = ticketData()
    if (!data) return
    setBtBusy(true); setBtMsg(null)
    try {
      const name = await printTicketBluetooth(data, width, withDelivery)
      setBtPrinter(name)
      setBtMsg({ kind: 'ok', text: withDelivery ? `Nota de entrega enviada a ${name}.` : `Ticket enviado a ${name}.` })
    } catch (e) {
      setBtMsg({ kind: 'err', text: errText(e) })
    } finally { setBtBusy(false) }
  }

  return (
    <Modal title="Venta registrada" onClose={onClose}>
      {error && <div className="alert alert-err">{error}</div>}
      {!sale ? !error && (
        <div className="stack" aria-hidden="true">
          <div className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
        </div>
      ) : (
        <div className="stack">
          <div className="alert alert-ok no-print">✔ Venta #{sale.ticket_no} guardada correctamente</div>
          <div className={`ticket ${width === '58' ? 'w58' : 'w80'}`} style={{ '--t-accent': accent } as CSSProperties}>
            <div className="t-head">
              {logo ? <img src={logo} alt={business?.name ?? ''} className="t-logo" /> : <div className="t-name">{business?.name}</div>}
              <div className="t-branch">{branch?.name}</div>
              {isOnlineSale
                ? <div className="t-sub t-center">{ONLINE_TICKET_LINE}</div>
                : branch?.address && <div className="t-sub t-center">{branch.address}</div>}
              {!isOnlineSale && business?.phone && <div className="t-sub t-center">Tel. {business.phone}</div>}
            </div>
            <div className="t-accent-line" />
            <div className="t-row t-meta"><span>Ticket #{sale.ticket_no}</span><span>{dateTime(sale.created_at)}</span></div>
            {cashierName && <div className="t-row t-sub"><span>Atendió</span><span>{cashierName}</span></div>}
            {customerName && <div className="t-row t-sub"><span>Cliente</span><span>{customerName}</span></div>}
            <div className="t-line" />
            {items.map((l) => (
              <div key={l.id} className="t-item-block">
                <div className="t-desc">{l.description}</div>
                <div className="t-item"><span>{l.quantity} × {money(l.unit_price)}{Number(l.discount) > 0 ? ` (−${money(l.discount)})` : ''}</span><span>{money(l.line_total)}</span></div>
              </div>
            ))}
            <div className="t-line" />
            <div className="t-totalbox">
              <div className="t-row"><span>Subtotal</span><span>{money(sale.subtotal)}</span></div>
              {Number(sale.discount) > 0 && <div className="t-row"><span>Descuento</span><span>−{money(sale.discount)}</span></div>}
              {Number(sale.surcharge_amount) > 0 && <div className="t-row"><span>Comisión por pago con tarjeta</span><span>{money(sale.surcharge_amount)}</span></div>}
              <div className="t-row t-total"><span>TOTAL</span><span>{money(sale.total)}</span></div>
              {pays.map((p) => <div key={p.id} className="t-row"><span>Pago {methods[p.payment_method_id] ?? ''}</span><span>{money(p.amount)}</span></div>)}
              {sale.received_amount !== null && <div className="t-row"><span>Efectivo recibido</span><span>{money(sale.received_amount)}</span></div>}
              {sale.change_amount !== null && sale.change_amount > 0 && <div className="t-row"><span>Cambio</span><span>{money(sale.change_amount)}</span></div>}
              {Number(sale.credit_amount) > 0 && <div className="t-row t-total"><span>A CRÉDITO (saldo)</span><span>{money(sale.credit_amount)}</span></div>}
            </div>
            <div className="t-line" />
            <div className="t-center t-sub t-thanks">¡Gracias por su compra!</div>
            <div className="t-policy">
              <div className="t-policy-title">{POLICY_HEADER}</div>
              <div className="t-policy-lead">{POLICY_LEAD}</div>
              <div className="t-policy-rules">
                {EXCHANGE_POLICY.map((line) => <div key={line}>{line}</div>)}
              </div>
            </div>
            {delivery && (
              <>
                <div className="t-line" />
                <div className="t-center t-delivery-head"><strong>NOTA DE ENTREGA — Folio #{sale.ticket_no}</strong></div>
                <div className="t-sub">Entregó: ____________________</div>
                <div className="t-sub">Recibí conforme: ____________________</div>
                <div className="t-sub">Nombre y firma: ____________________</div>
                <div className="t-sub">Fecha: ___/___/___</div>
              </>
            )}
          </div>
          {/* Comisión y neto: solo para el negocio, no se imprime en el
              ticket del cliente. "Recibes" es el total cobrado menos la
              comisión del proveedor. */}
          {(Number(sale.fee_amount) > 0 || Number(sale.surcharge_amount) > 0) && (
            <div className="card no-print">
              <div className="sum-row"><span>Comisión</span><strong>{money(sale.fee_amount)}</strong></div>
              <div className="sum-row"><span>Recibes</span><strong>{money(round2(sale.total - sale.fee_amount))}</strong></div>
            </div>
          )}
          <div className="row no-print">
            <Button variant="ghost" onClick={printTicket}>Imprimir</Button>
            {isBluetoothSupported() && <Button variant="ghost" busy={btBusy} disabled={!sale} onClick={() => printBluetooth(false)}>Bluetooth</Button>}
            {SHOW_DELIVERY && <Button variant="ghost" onClick={printDelivery}>Nota de entrega</Button>}
            {isBluetoothSupported() && SHOW_DELIVERY && <Button variant="ghost" busy={btBusy} disabled={!sale} onClick={() => printBluetooth(true)}>Nota por Bluetooth</Button>}
            <Button onClick={onClose}>Listo</Button>
          </div>
          {(btPrinter || btMsg) && (
            <div className="no-print">
              {btPrinter && <div className="muted">Impresora Bluetooth: {btPrinter}</div>}
              {btMsg && <div className={`alert ${btMsg.kind === 'ok' ? 'alert-ok' : 'alert-err'}`}>{btMsg.text}</div>}
            </div>
          )}
          <div className="stack no-print">
            <div className="t-line" />
            <Field label="Enviar ticket por SMS">
              <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^0-9+ ]/g, ''))} placeholder="Celular del cliente, 10 dígitos" maxLength={15} />
            </Field>
            <div className="row">
              <Button variant="ghost" busy={sending} disabled={!sale} onClick={sendSms}>Enviar por SMS</Button>
              {pdfUrl && <Button variant="ghost" onClick={copyLink}>Copiar link del PDF</Button>}
            </div>
            {smsMsg && <div className={`alert ${smsMsg.kind === 'ok' ? 'alert-ok' : 'alert-err'}`}>{smsMsg.text}</div>}
          </div>
        </div>
      )}
    </Modal>
  )
}
