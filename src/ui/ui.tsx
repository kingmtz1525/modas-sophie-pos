import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { registerBackAction } from '../lib/backStack'

/** Bloquea el scroll de la página de fondo mientras una ventana o un cajón están abiertos.
    Lleva un contador por clase, para que dos ventanas apiladas no se desbloqueen entre sí. */
const scrollLocks = new Map<string, number>()
export function useBodyScrollLock(locked: boolean, className = 'no-scroll') {
  useEffect(() => {
    if (!locked) return
    scrollLocks.set(className, (scrollLocks.get(className) ?? 0) + 1)
    document.body.classList.add(className)
    document.documentElement.classList.add(className)
    return () => {
      const n = (scrollLocks.get(className) ?? 1) - 1
      if (n <= 0) { scrollLocks.delete(className); document.body.classList.remove(className); document.documentElement.classList.remove(className) }
      else scrollLocks.set(className, n)
    }
  }, [locked, className])
}

const ICONS: Record<string, string> = {
  home: 'M3 11l9-8 9 8M5 10v10h5v-6h4v6h5V10',
  users: 'M16 11a4 4 0 1 0-8 0 4 4 0 0 0 8 0zM3 21c0-4 4-6 9-6s9 2 9 6',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM5 21c0-4 3-6 7-6s7 2 7 6',
  menu: 'M4 6h16M4 12h16M4 18h16',
  lock: 'M6 11h12v10H6zM8 11V7a4 4 0 0 1 8 0v4',
  mail: 'M22 7l-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7M2 6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6z',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  'eye-off': 'M9.88 9.88a3 3 0 1 0 4.24 4.24M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 10 7 10 7a13.16 13.16 0 0 1-1.67 2.68M6.61 6.61A13.53 13.53 0 0 0 2 12s3 7 10 7a9.59 9.59 0 0 0 5.39-1.61M2 2l20 20',
  logout: 'M9 4H5v16h4M16 8l4 4-4 4M20 12H9',
  x: 'M6 6l12 12M18 6L6 18',
  check: 'M5 12l5 5 9-10',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.35-4.35',
  back: 'M10 6l-6 6 6 6M4 12h16',
  cart: 'M3 4h2l2.4 10.4a1 1 0 0 0 1 .8h8.7a1 1 0 0 0 1-.8L20 8H6M9 20h.01M17 20h.01',
  cash: 'M3 7h18v10H3zM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 10h.01M18 14h.01',
  box: 'M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8',
  tag: 'M20 12l-8 8-9-9V3h8zM7.5 7.5h.01',
  barcode: 'M4 6v12M7.5 6v12M10 6v12M13.5 6v12M15 6v12M18.5 6v12M21 6v12',
  chart: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z',
  swap: 'M7 7h13l-3-3M17 17H4l3 3',
  truck: 'M3 7h11v9H3zM14 10h4l3 3v3h-7zM7 19h.01M17 19h.01',
  wallet: 'M3 7h18v12H3zM3 7l3-3h12v3M16 13h2',
  store: 'M4 9l1-5h14l1 5M4 9h16v11H4zM9 20v-6h6v6',
  chevron: 'M9 6l6 6-6 6',
  receipt: 'M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6',
  shirt: 'M20.38 3.46 16 2a4 4 0 0 1-8 0L3.62 3.46a2 2 0 0 0-1.34 2.23l.58 3.47a1 1 0 0 0 .99.84H6v10a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V10h2.15a1 1 0 0 0 .99-.84l.58-3.47a2 2 0 0 0-1.34-2.23z',
  pants: 'M5 3h14l-1 18h-4.5L12 12l-1.5 9H6zM5 6.5h14',
  dress: 'M9 3h6l1 5 3.5 13h-15L8 8zM7.5 13h9',
  skirt: 'M8 3h8l3 18H5zM8 6.5h8',
  shoes: 'M3 18v-3l3-5 4 2 3.5-4 2.5 3 5-1 1 4v4z',
  plug: 'M9 2v6M15 2v6M7 8h10v4a5 5 0 0 1-10 0zM12 17v5',
  cable: 'M7 2h4v5H7zM9 7v3a6 6 0 0 0 6 6h1M16 16h4v5h-4z',
  headphones: 'M4 14v-2a8 8 0 0 1 16 0v2M4 14h3v5H4zM17 14h3v5h-3z',
  'phone-case': 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2',
  speaker: 'M4 9.5v5h3.5L12 19V5L7.5 9.5zM16.5 9a4.5 4.5 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11',
  battery: 'M2 8h16v8H2zM22 11v2M6 11v2M10 11v2',
  watch: 'M9 2h6M9 22h6M12 6a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM12 10v2l1.5 1',
  wifi: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 20h.01',
  edit: 'M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z',
  trash: 'M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6M10 11v6M14 11v6',
  refresh: 'M23 4v6h-6M1 20v-6h6M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15',
  share: 'M12 3v12M7 8l5-5 5 5M5 15v6h14v-6',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  link: 'M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1.7-1.7',
}
export function Icon({ name, size = 22 }: { name: keyof typeof ICONS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={ICONS[name] ?? ''} />
    </svg>
  )
}

export function Button({ variant = 'primary', busy, children, disabled, className, ...rest }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'ghost' | 'danger'; busy?: boolean }) {
  return (
    <button className={`btn btn-${variant}${className ? ` ${className}` : ''}`} disabled={disabled || busy} {...rest}>
      {busy ? 'Procesando…' : children}
    </button>
  )
}

/** Buscador único de la app: píldora con lupa y × para limpiar (46px),
 *  el mismo patrón del Punto de venta en todas las pantallas. */
export function SearchBox({ value, onChange, placeholder, ariaLabel }: {
  value: string; onChange: (v: string) => void; placeholder: string; ariaLabel: string
}) {
  return (
    <div className="input-icon search-box">
      <Icon name="search" size={18} />
      <input inputMode="search" enterKeyHint="search" placeholder={placeholder} value={value}
        aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} />
      {value !== '' && (
        <button type="button" className="search-clear" aria-label="Limpiar búsqueda" onClick={() => onChange('')}>
          <Icon name="x" size={16} />
        </button>
      )}
    </div>
  )
}

/** Estado vacío único: icono en círculo rosa suave + texto centrado,
 *  igual en todas las listas (con acción opcional debajo). */
export function EmptyState({ icon = 'search', children }: { icon?: string; children: ReactNode }) {
  return (
    <div className="card empty-state">
      <span className="empty-icon"><Icon name={icon} size={22} /></span>
      {children}
    </div>
  )
}

/** Interruptor único sí/no (el .switch de Producto/Clientes): también para
 *  la comisión al cliente y los permisos, sin checkbox nativo. */
export function SwitchToggle({ checked, onChange, label, disabled }: {
  checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean
}) {
  return (
    <div className="switch-row">
      <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
        className={checked ? 'switch on' : 'switch'} onClick={() => onChange(!checked)}>
        <span className="switch-knob" />
      </button>
      <span>{label}</span>
    </div>
  )
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

import { pickerLabel, type PickerOption } from '../lib/picker'

/** Selector con el estilo de la app: un botón con la opción elegida que al
 *  tocarlo abre un Modal con las opciones como filas táctiles de ancho
 *  completo (la elegida marcada con el acento). Reemplaza al desplegable
 *  nativo, que en Android abre el menú oscuro del sistema. La opción
 *  vacía ("Todas"/"Sin categoría") se pasa como una opción más. */
export function PickerField({ label, title, hint, value, options, onChange, placeholder, disabled }: {
  label?: string; title?: string; hint?: string; value: string; options: PickerOption[]
  onChange: (value: string) => void; placeholder?: string; disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const shown = pickerLabel(value, options, placeholder)
  const button = (
    <button type="button" className="picker-field" disabled={disabled} onClick={() => setOpen(true)} aria-haspopup="dialog">
      <span>{shown}</span>
      <Icon name="chevron" size={18} />
    </button>
  )
  return (
    <>
      {label !== undefined || hint !== undefined ? (
        <div className="field">
          {label !== undefined && <span>{label}</span>}
          {button}
          {hint && <small>{hint}</small>}
        </div>
      ) : button}
      {open && (
        <Modal title={title ?? label ?? 'Elegir'} onClose={() => setOpen(false)}>
          <div className="stack">
            {options.map((o) => (
              <button key={o.value} type="button" className={o.value === value ? 'pick pick-on' : 'pick'} onClick={() => { onChange(o.value); setOpen(false) }}>
                <span>{o.label}</span>
                {o.value === value && <Icon name="check" size={18} />}
              </button>
            ))}
          </div>
        </Modal>
      )}
    </>
  )
}

/** Pila de modales abiertos: Escape y la trampa de foco solo actúan sobre el de arriba. */
const modalStack: Array<{ close: () => void }> = []

export function Modal({ title, onClose, children, headerAction }: { title: string; onClose: () => void; children: ReactNode; headerAction?: ReactNode }) {
  useBodyScrollLock(true)
  const boxRef = useRef<HTMLDivElement>(null)
  const entryRef = useRef<{ close: () => void } | null>(null)
  const onCloseRef = useRef(onClose)
  // AUD-16: la referencia al cierre más reciente se actualiza en efecto,
  // no durante el render, para que el modal no se pierda al re-renderizar.
  useEffect(() => { onCloseRef.current = onClose })
  useEffect(() => {
    // AUD-24: al abrir, el foco entra al modal; al cerrar, vuelve a donde estaba.
    const prev = document.activeElement as HTMLElement | null
    const entry = { close: () => onCloseRef.current() }
    entryRef.current = entry
    modalStack.push(entry)
    // Regresar del teléfono: empuja una entrada de historial para que el
    // gesto/botón cierre este modal sin cambiar de pantalla.
    const releaseBack = registerBackAction(() => onCloseRef.current())
    boxRef.current?.focus()
    return () => {
      const i = modalStack.indexOf(entry)
      if (i >= 0) modalStack.splice(i, 1)
      releaseBack()
      prev?.focus?.()
    }
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // AUD-55: Escape solo cierra el modal de arriba, no todos los apilados.
      if (e.key === 'Escape' && modalStack[modalStack.length - 1] === entryRef.current) onCloseRef.current()
      // AUD-24: trampa de foco; Tab no sale del modal.
      if (e.key === 'Tab' && boxRef.current) {
        const els = [...boxRef.current.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])')].filter((el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null)
        if (els.length === 0) return
        const first = els[0], last = els[els.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="modal" ref={boxRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          {headerAction && <span className="modal-head-action">{headerAction}</span>}
          <button className="icon-btn" onClick={onClose} aria-label="Cerrar"><Icon name="x" /></button>
        </div>
        <div className="modal-body">{children}</div>
      </div>
    </div>
  )
}

interface Toast { id: number; kind: 'ok' | 'err'; text: string }
interface ConfirmReq { text: string; confirmText: string; danger: boolean; resolve: (v: boolean) => void }
interface UiCtx {
  ok: (t: string) => void
  err: (t: string) => void
  confirm: (text: string, opts?: { confirmText?: string; danger?: boolean }) => Promise<boolean>
}
const Ctx = createContext<UiCtx | null>(null)
export const useUi = () => { const c = useContext(Ctx); if (!c) throw new Error('useUi fuera de UiProvider'); return c }

export function UiProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([])
  const [ask, setAsk] = useState<ConfirmReq | null>(null)
  const push = useCallback((kind: Toast['kind'], text: string) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t, { id, kind, text }])
    // AUD-53: los errores no desaparecen solos; se cierran tocándolos.
    if (kind === 'ok') setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3500)
  }, [])
  const ok = useCallback((t: string) => push('ok', t), [push])
  const err = useCallback((t: string) => push('err', t), [push])
  const confirm = useCallback<UiCtx['confirm']>((text, opts) =>
    new Promise<boolean>((resolve) => setAsk({ text, confirmText: opts?.confirmText ?? 'Confirmar', danger: opts?.danger ?? false, resolve })), [])
  const value = useMemo(() => ({ ok, err, confirm }), [ok, err, confirm])
  const close = (v: boolean) => { ask?.resolve(v); setAsk(null) }
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'err' ? 'alert' : 'status'}
            onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))} title={t.kind === 'err' ? 'Toca para cerrar' : undefined}>
            {t.kind === 'ok' && <span className="toast-mark" aria-hidden="true">✓ </span>}{t.text}{t.kind === 'err' && <span className="toast-mark" aria-hidden="true"> ✕</span>}
          </div>
        ))}
      </div>
      {ask && (
        <Modal title="Confirmar" onClose={() => close(false)}>
          <p>{ask.text}</p>
          <div className="row end">
            <Button variant="ghost" onClick={() => close(false)}>Cancelar</Button>
            <Button variant={ask.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{ask.confirmText}</Button>
          </div>
        </Modal>
      )}
    </Ctx.Provider>
  )
}
