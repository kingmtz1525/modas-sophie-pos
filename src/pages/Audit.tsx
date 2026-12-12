import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { supabase } from '../lib/supabase'
import { errText } from '../lib/errors'
import { dateTime } from '../lib/money'
import { clearAppErrors, readAppErrors, type AppError } from '../lib/errorLog'
import { Button, Field, PickerField, useUi, EmptyState } from '../ui/ui'

interface Log { id: number; at: string; user_id: string | null; business_id: string | null; branch_id: string | null; action: string; entity: string; entity_id: string | null; detail: Record<string, unknown> }

const ACTIONS: Record<string, string> = {
  insert: 'Creó', update: 'Modificó', return: 'Devolución', cancel: 'Cancelación', exchange: 'Cambio de prenda', purchase: 'Compra', expense: 'Gasto',
  sale: 'Venta', open_cash_session: 'Apertura de caja', close_cash_session: 'Cierre de caja', cash_movement: 'Movimiento de caja', credit_payment: 'Abono a crédito',
  transfer_stock: 'Traspaso de existencias', adjust_stock: 'Ajuste de existencias', void_purchase: 'Anulación de compra', update_expense: 'Corrección de gasto',
  delete_expense: 'Eliminación de gasto', unlock_pin: 'Desbloqueo de PIN', enroll_device: 'Registro de teléfono', reset_password: 'Restableció contraseña',
  change_password: 'Cambió su contraseña', create_product: 'Creó producto', delete: 'Eliminó', delete_category: 'Eliminó categoría', delete_product: 'Eliminó producto',
  set_pin: 'Asignó PIN', reset_pin_lock: 'Desbloqueó PIN', clear_pin: 'Quitó PIN', pin_locked: 'PIN bloqueado (intentos)', pin_disabled: 'PIN desactivado (intentos)',
}
const ENTITIES: Record<string, string> = {
  profiles: 'Perfil', businesses: 'Negocio', branches: 'Sucursal', assignments: 'Asignación', product_variants: 'Variante de producto', variant_costs: 'Costo',
  payment_methods: 'Método de pago', suppliers: 'Proveedor', sale_returns: 'Devolución/cancelación', sale_exchanges: 'Cambio de prenda', purchases: 'Compra', expenses: 'Gasto', employee_pins: 'PIN',
  sales: 'Venta', cash_sessions: 'Caja', cash_movements: 'Movimiento de caja', credit_payments: 'Abono a crédito', inventory_movements: 'Movimiento de existencias',
  devices: 'Teléfono', categories: 'Categoría', customers: 'Cliente', products: 'Producto', stock_levels: 'Existencias', credits: 'Crédito',
}
const PAGE = 100
// Acciones de alerta: devoluciones, cancelaciones, bloqueos de PIN y restablecimientos de contraseña se marcan en terracota
const ALERT_ACTIONS = new Set(['return', 'cancel', 'pin_locked', 'pin_disabled', 'reset_password'])

const DETAIL_KEYS: Record<string, string> = {
  reason: 'Motivo', total_value: 'Valor', refund: 'Reembolso', credit_reduction: 'Reducción de deuda',
  ticket: 'Ticket', difference: 'Diferencia', status: 'Estado', total: 'Total', concept: 'Concepto',
  amount: 'Importe', ref: 'Referencia', failed_attempts: 'Intentos fallidos', by: 'Por', name: 'Nombre',
  sku: 'SKU', sale_price: 'Precio', cost_price: 'Costo', full_name: 'Nombre completo', is_active: 'Activo',
}
function summary(l: Log): string {
  const d = l.detail
  const key = (k: string) => DETAIL_KEYS[k] ?? k
  if (l.action === 'update') return Object.entries(d).map(([k, v]) => { const x = v as { old: unknown; new: unknown }; return `${key(k)}: ${String(x?.old)} → ${String(x?.new)}` }).join(' · ')
  const keep = Object.keys(DETAIL_KEYS)
  return Object.entries(d).filter(([k, v]) => keep.includes(k) && v !== null && v !== undefined).map(([k, v]) => `${key(k)}: ${String(v)}`).join(' · ')
}

export default function Audit() {
  const { businesses, branches } = useAuth()
  const { err, confirm } = useUi()
  const [rows, setRows] = useState<Log[]>([])
  const [names, setNames] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [action, setAction] = useState('')
  const [entity, setEntity] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')

  const build = useCallback((offset: number) => {
    let q = supabase.from('audit_log').select('id,at,user_id,business_id,branch_id,action,entity,entity_id,detail').order('id', { ascending: false }).range(offset, offset + PAGE - 1)
    if (action) q = q.eq('action', action)
    if (entity) q = q.eq('entity', entity)
    if (from) q = q.gte('at', new Date(`${from}T00:00:00`).toISOString())
    if (to) q = q.lt('at', new Date(new Date(`${to}T00:00:00`).getTime() + 86_400_000).toISOString())
    return q
  }, [action, entity, from, to])

  // AUD-75: sin validación, "desde > hasta" devolvía una lista vacía sin
  // explicar nada. Ahora se avisa y no se consulta.
  const badRange = from !== '' && to !== '' && from > to

  const load = useCallback(async () => {
    if (badRange) { setRows([]); setMore(false); setLoading(false); return }
    setLoading(true)
    try {
      const [r, p] = await Promise.all([build(0), supabase.from('profiles').select('id,full_name,display_name')])
      if (r.error) throw r.error
      setRows(r.data as Log[]); setMore((r.data as Log[]).length === PAGE)
      setNames(Object.fromEntries(((p.data ?? []) as { id: string; full_name: string; display_name: string | null }[]).map((x) => [x.id, x.display_name?.trim() || x.full_name])))
    } catch (e) { err(errText(e)) } finally { setLoading(false) }
  }, [build, err, badRange])
  useEffect(() => { void load() }, [load])

  const loadMore = async () => {
    const r = await build(rows.length)
    if (r.error) return err(errText(r.error))
    setRows([...rows, ...(r.data as Log[])]); setMore((r.data as Log[]).length === PAGE)
  }
  const place = useMemo(() => (l: { business_id: string | null; branch_id: string | null }) => [businesses.find((b) => b.id === l.business_id)?.name, branches.find((b) => b.id === l.branch_id)?.name].filter(Boolean).join(' · '), [businesses, branches])
  // AUD-61: errores recientes de la app en este teléfono (diario local).
  const [appErrors, setAppErrors] = useState<AppError[]>(() => readAppErrors())
  // AUD-61: errores reportados por todos los teléfonos (tabla error_reports).
  interface RemoteError { id: string; created_at: string; user_id: string | null; business_id: string | null; branch_id: string | null; message: string; stack: string | null; url: string | null; source: string | null }
  const [reports, setReports] = useState<RemoteError[]>([])
  const loadReports = useCallback(async () => {
    const { data, error } = await supabase.from('error_reports').select('id,created_at,user_id,business_id,branch_id,message,stack,url,source').order('created_at', { ascending: false }).limit(50)
    if (error) return err(errText(error))
    setReports(data as RemoteError[])
  }, [err])
  useEffect(() => { void loadReports() }, [loadReports])
  const clearReports = async () => {
    if (reports.length === 0) return
    if (!(await confirm('¿Borrar todos los reportes de errores?', { confirmText: 'Borrar', danger: true }))) return
    const { error } = await supabase.from('error_reports').delete().neq('id', '00000000-0000-0000-0000-000000000000')
    if (error) return err(errText(error))
    setReports([])
  }

  return (
    <div className="stack-lg">
      <h1>Auditoría</h1>
      <p className="muted">Registro de operaciones importantes, que nadie puede modificar ni borrar.</p>
      <div className="card stack">
        <div className="audit-filters">
          <PickerField label="Acción" value={action} onChange={setAction} options={[
            { value: '', label: 'Todas' },
            ...Object.entries(ACTIONS).map(([k, v]) => ({ value: k, label: v })),
          ]} />
          <PickerField label="Sobre" value={entity} onChange={setEntity} options={[
            { value: '', label: 'Todo' },
            ...Object.entries(ENTITIES).map(([k, v]) => ({ value: k, label: v })),
          ]} />
          <Field label="Desde"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Hasta"><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        {badRange && <p className="bad">La fecha "Desde" no puede ser mayor que "Hasta".</p>}
      </div>
      {loading && rows.length === 0 ? (
        <div className="stack" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
          ))}
        </div>
      ) : rows.length === 0 ? <EmptyState icon="shield"><p>Sin registros con esos filtros.</p></EmptyState> : (
        <div className="stack">
          {rows.map((l) => (
            <details key={l.id} className="assign audit-row">
              <summary>
                <span className="audit-line1"><span className={ALERT_ACTIONS.has(l.action) ? 'badge warn' : 'badge'}>{ACTIONS[l.action] ?? l.action}</span><strong>{ENTITIES[l.entity] ?? l.entity}</strong></span>
                <small className="muted audit-line2">{dateTime(l.at)} · {l.user_id ? names[l.user_id] ?? 'Usuario' : 'Sistema'}{place(l) ? ` · ${place(l)}` : ''}</small>
              </summary>
              {summary(l) && <p>{summary(l)}</p>}
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: '.75rem', margin: 0 }}>{JSON.stringify(l.detail, null, 1)}</pre>
            </details>
          ))}
          {more && <Button variant="ghost" onClick={loadMore}>Cargar más</Button>}
        </div>
      )}
      <div className="card stack">
        <div className="row between audit-err-head"><h2>Errores recientes de este teléfono</h2><Button variant="ghost" disabled={appErrors.length === 0} onClick={() => { clearAppErrors(); setAppErrors([]) }}>Limpiar</Button></div>
        <p className="muted">Fallos de la app capturados en este teléfono; no salen de aquí.</p>
        {appErrors.length === 0 ? <p className="muted">Sin errores registrados.</p> : (
          <div className="stack">
            {appErrors.map((e, i) => (
              <div key={`${e.at}-${i}`} className="assign audit-err">
                <strong className="amt-bad">{e.message}</strong>
                <small className="muted">{dateTime(e.at)} · {e.where}</small>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="card stack">
        <div className="row between audit-err-head"><h2>Errores reportados por los teléfonos</h2><Button variant="ghost" disabled={reports.length === 0} onClick={() => void clearReports()}>Limpiar</Button></div>
        <p className="muted">Fallos que los teléfonos enviaron a la base (últimos 50).</p>
        {reports.length === 0 ? <p className="muted">Sin errores reportados.</p> : (
          <div className="stack">
            {reports.map((r) => (
              <details key={r.id} className="assign audit-row">
                <summary>
                  <span className="audit-line1"><strong className="amt-bad">{r.message}</strong></span>
                  <small className="muted audit-line2">{dateTime(r.created_at)} · {r.user_id ? names[r.user_id] ?? 'Usuario' : 'Sin sesión'}{place(r) ? ` · ${place(r)}` : ''}{r.source ? ` · ${r.source}` : ''}</small>
                </summary>
                {r.url && <p className="muted">{r.url}</p>}
                {r.stack && <pre style={{ whiteSpace: 'pre-wrap', fontSize: '.75rem', margin: 0 }}>{r.stack}</pre>}
              </details>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
