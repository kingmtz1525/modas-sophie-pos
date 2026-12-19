import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getIdleMinutes } from '../lib/settings'
import { Icon, Modal, useBodyScrollLock, useUi } from '../ui/ui'
import { isTechTheme, isSophieAccesorios, businessLogo, businessMark, applyTheme, saveLastTheme, themeForBusiness, NEON_ACCENT, useLogos } from '../lib/theme'
import { armExitGuard, disarmExitGuard, registerBackAction, setExitGuard } from '../lib/backStack'
import { setupCapacitorBackButton } from '../lib/capacitorBack'
import { NAV, SECTIONS, titleFor, visibleItems } from './nav'
import { supabase } from '../lib/supabase'

function useIdleLock(onLock: () => void, onWarn: () => void) {
  useEffect(() => {
    let last = Date.now()
    let warned = false
    const bump = () => { last = Date.now(); warned = false }
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll']
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      const minutes = getIdleMinutes()
      if (minutes <= 0) return
      const idle = Date.now() - last
      if (idle > minutes * 60_000) onLock()
      // AUD-48: avisar un minuto antes de bloquear, para no perder lo que se está haciendo.
      else if (!warned && minutes > 1 && idle > minutes * 60_000 - 60_000) { warned = true; onWarn() }
    }, 10_000)
    return () => { events.forEach((e) => window.removeEventListener(e, bump)); clearInterval(t) }
  }, [onLock, onWarn])
}

function useOnline() {
  const [on, setOn] = useState(navigator.onLine)
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false)
    window.addEventListener('online', a); window.addEventListener('offline', b)
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b) }
  }, [])
  return on
}

/** ¿La pantalla es estrecha (el menú es un cajón deslizable)? */
function useNarrow() {
  const [narrow, setNarrow] = useState(() => window.matchMedia('(max-width: 999px)').matches)
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 999px)')
    const onChange = () => setNarrow(mq.matches)
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [])
  return narrow
}

/** Hoja inferior para cambiar de negocio o sucursal (solo muestra lo que el usuario tiene autorizado). */
function WorkspaceSheet({ onClose }: { onClose: () => void }) {
  const { businesses, business, branch, branches, branchesOfBusiness, selectWorkspace } = useAuth()
  useLogos()
  const countBranches = (id: string) => branches.filter((x) => x.business_id === id).length
  return (
    <Modal title="Negocio y sucursal" onClose={onClose}>
      <div className="stack ws-sheet">
        {businesses.length > 1 && (
          <>
            <h3 className="sec-title">Negocio</h3>
            {businesses.map((b) => {
              const active = b.id === business?.id
              const n = countBranches(b.id)
              return (
                <button key={b.id} className={active ? 'biz-item on' : 'biz-item'}
                  onClick={() => { selectWorkspace(b.id); if (n <= 1) onClose() }}>
                  {businessMark(b)
                    ? <img src={businessMark(b)} alt={b.name} className="biz-logo" />
                    : <span className="biz-ico"><Icon name={isSophieAccesorios(b) ? 'truck' : isTechTheme(b) ? 'phone-case' : 'store'} size={22} /></span>}
                  <span className="biz-main grow">
                    <strong>{b.name}</strong>
                    <small className="muted">{n === 1 ? '1 sucursal' : `${n} sucursales`}</small>
                  </span>
                  <span className="biz-check">
                    {active && <Icon name="check" size={15} />}
                  </span>
                </button>
              )
            })}
          </>
        )}
        {branchesOfBusiness.length >= 1 && (
          <>
            <h3 className="sec-title">Sucursal</h3>
            {branchesOfBusiness.map((br) => {
              const active = br.id === branch?.id
              return (
                <button key={br.id} className={active ? 'biz-item on' : 'biz-item'} onClick={() => { if (business) selectWorkspace(business.id, br.id); onClose() }}>
                  <span className="biz-ico"><Icon name="store" size={20} /></span>
                  <span className="biz-main grow">
                    <strong>{br.name}</strong>
                    {br.address && <small className="muted">{br.address}</small>}
                  </span>
                  <span className="biz-check">{active && <Icon name="check" size={15} />}</span>
                </button>
              )
            })}
          </>
        )}
      </div>
    </Modal>
  )
}

export default function Shell() {
  const { profile, isOwner, businesses, business, branch, branchesOfBusiness, lock, signOut } = useAuth()
  useLogos() // los logos se cargan en un bloque aparte (AUD-14)
  const [drawer, setDrawer] = useState(false)
  const [sheet, setSheet] = useState(false)
  const online = useOnline()
  const narrow = useNarrow()
  const sideRef = useRef<HTMLElement>(null)
  // AUD-23: con el cajón cerrado en el teléfono, el menú no debe ser
  // enfocable ni leíble por lectores de pantalla. En escritorio el menú
  // siempre está visible, así que ahí nunca se marca como inerte.
  useEffect(() => {
    if (sideRef.current) sideRef.current.inert = narrow && !drawer
  }, [narrow, drawer])
  const location = useLocation()
  const navigate = useNavigate()
  // AUD-20: la flecha vuelve a la pantalla anterior, no siempre a Inicio.
  const goBack = useCallback(() => { if (window.history.length > 1) navigate(-1); else navigate('/') }, [navigate])
  const doLock = useCallback(() => { void lock() }, [lock])
  const { ok } = useUi()
  const warnIdle = useCallback(() => ok('Por inactividad, la app se bloqueará en menos de 1 minuto. Toca la pantalla para seguir.'), [ok])
  useIdleLock(doLock, warnIdle)
  // Con el cajón abierto, la pantalla de fondo no se mueve ni recibe toques:
  // sin esto, al deslizar dentro del menú se desplazaba también la pantalla de abajo.
  useBodyScrollLock(drawer, 'no-scroll-drawer')
  const touchX = useRef<number | null>(null)
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawer(false) }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])
  // Regresar del teléfono: cierra el cajón sin cambiar de pantalla.
  useEffect(() => {
    if (!drawer) return
    return registerBackAction(() => setDrawer(false))
  }, [drawer])
  // En la APK de Capacitor el regreso lo entrega el plugin `@capacitor/app`
  // (sin él, la actividad se cierra de una sin consultar el historial).
  useEffect(() => { setupCapacitorBackButton() }, [])
  // Salir solo con dos regresos en Inicio: el primero avisa con un toast y
  // el segundo sale de la app. La guardia vive en backStack (ver ahí).
  useEffect(() => {
    setExitGuard({
      isRoot: () => window.location.pathname === '/',
      onFirstBack: () => ok('Pulsa de nuevo para salir'),
      windowMs: 3000,
    })
    return () => setExitGuard(null)
  }, [ok])
  useEffect(() => {
    if (location.pathname === '/') armExitGuard()
    else disarmExitGuard()
  }, [location.pathname])
  // Al tocar una opción del menú, el cajón se cierra de forma síncrona y se
  // navega con replace: la ruta nueva REEMPLAZA la entrada del cajón en vez
  // de empujarse encima. Así la limpieza diferida de release() ve que la
  // entrada ya no es la actual (comprobación de backId) y nunca llama a
  // history.back(): no hay travesía encolada que pueda comerse la ruta.
  // Diferir la navegación un tick NO basta: en un navegador real la travesía
  // del historial es una tarea (macrotask) que se encola cuando corre la
  // limpieza, después de que ya se programó el temporizador de navegación, así
  // que la navegación correría primero y la travesía luego se comería la ruta
  // (regresión 4379b8c, repetida con el tick en el intento siguiente). Sin
  // cajón abierto (el menú de escritorio, siempre visible) se deja la
  // navegación normal.
  const closeDrawerSync = useCallback(() => {
    if (drawer) flushSync(() => setDrawer(false))
  }, [drawer])
  const goFromDrawer = useCallback((e: React.MouseEvent<HTMLAnchorElement>, to: string) => {
    if (!drawer) return
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return
    e.preventDefault()
    closeDrawerSync()
    navigate(to, { replace: true })
  }, [drawer, closeDrawerSync, navigate])

  const items = useMemo(() => visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges }), [isOwner, branch, business])
  // Insignia de pedidos en línea nuevos en el menú: se refresca al cambiar
  // de negocio o de pantalla. Si la tabla aún no existe (migración sin
  // aplicar) simplemente no se muestra.
  const [newOrders, setNewOrders] = useState(0)
  useEffect(() => {
    if (!business) { setNewOrders(0); return }
    let alive = true
    void supabase.from('online_orders').select('id', { count: 'exact', head: true })
      .eq('business_id', business.id).eq('status', 'nuevo')
      .then(({ count, error }) => { if (alive) setNewOrders(error ? 0 : count ?? 0) })
    return () => { alive = false }
  }, [business, location.pathname])
  // Cada negocio tiene su propio tema: Modas Sophie usa la paleta boutique
  // (fiucha sobre beige arena); cualquier otro negocio usa el tema futurista,
  // con su color guardado como acento. Al cambiar de negocio el tema cambia solo.
  const techTheme = isTechTheme(business)
  const isHome = location.pathname === '/'
  const isMain = isHome || (location.pathname !== '/inventario' && NAV.some((n) => location.pathname === n.to))
  const canSwitch = businesses.length > 1 || branchesOfBusiness.length > 1
  const place = [business?.name, branch?.name].filter(Boolean).join(' · ')
  const key = `${business?.id ?? 'x'}:${branch?.id ?? 'x'}` // al cambiar negocio o sucursal, las pantallas se recargan por completo

  useEffect(() => { // el tema y el color de la barra del teléfono siguen al negocio activo
    const theme = themeForBusiness(business)
    const accent = theme === 'neon' ? NEON_ACCENT
      : techTheme ? (business?.accent_color || '#2563EB') : '#C81D66'
    applyTheme(theme, accent)
    saveLastTheme(theme, accent) // el inicio de sesión recordará este negocio
  }, [business, techTheme])
  useEffect(() => { setDrawer(false) }, [location.pathname])
  // Precarga en segundo plano de las pantallas de uso diario: al tocarlas su
  // código ya está descargado y no se ve el esqueleto de carga de pantalla.
  // Solo el código JS, no datos; no bloquea el primer pintado. Las pesadas
  // de dueño (Reportes, Auditoría) se siguen descargando al abrirse.
  useEffect(() => {
    const preload = () => {
      void import('../pos/Pos')
      void import('../pages/Caja')
      void import('../pages/Inventory')
      void import('../pages/Customers')
      void import('../pages/Credits')
      void import('../pages/Sales')
      void import('../pages/Catalog')
    }
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (id: number) => void
    }
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(preload, { timeout: 3000 })
      return () => { w.cancelIdleCallback?.(id) }
    }
    const t = window.setTimeout(preload, 1500)
    return () => window.clearTimeout(t)
  }, [])

  return (
    <div className="app">
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <aside ref={sideRef} className={drawer ? 'sidebar open' : 'sidebar'}
        onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
        onTouchEnd={(e) => {
          if (touchX.current == null) return
          const dx = e.changedTouches[0].clientX - touchX.current
          touchX.current = null
          if (dx < -60) setDrawer(false) // deslizar a la izquierda cierra el menú, como en otras apps
        }}>
        <div className="side-head">
          <div className="side-brand">
            {businessLogo(business)
              ? <img src={businessLogo(business)} className="side-logo" alt={business?.name ?? 'Modas Sophie'} />
              : <span className="side-brand-text">{business?.name ?? 'Modas Sophie'}</span>}
            <div className="who">
              <strong>{profile?.display_name?.trim() || profile?.full_name || 'Usuario'}</strong>
            </div>
          </div>
          <button type="button" className="icon-btn side-close" onClick={() => setDrawer(false)} aria-label="Cerrar menú"><Icon name="x" size={20} /></button>
        </div>
        <nav>
          <NavLink to="/" end onClick={(e) => goFromDrawer(e, '/')} className={({ isActive }) => (isActive ? 'nav on' : 'nav')}><Icon name="home" /> Inicio</NavLink>
          {SECTIONS.map((s) => {
            const list = items.filter((n) => n.section === s)
            return list.length === 0 ? null : (
              <div key={s} className="nav-group">
                <div className="nav-section">{s}</div>
                {list.map((n) => (
                  <NavLink key={n.to} to={n.to} onClick={(e) => goFromDrawer(e, n.to)} className={({ isActive }) => (isActive || (n.to === '/catalogo' && location.pathname.startsWith('/inventario')) ? 'nav on' : 'nav')}><Icon name={n.icon} /> {n.label}{n.to === '/pedidos' && newOrders > 0 && <span className="nav-badge" aria-label={`${newOrders} pedidos nuevos`}>{newOrders}</span>}</NavLink>
                ))}
              </div>
            )
          })}
        </nav>
        <div className="side-foot">
          <button className="nav" onClick={doLock}><Icon name="lock" /> Bloquear</button>
          <button className="nav" onClick={() => void signOut()}><Icon name="logout" /> Cerrar sesión</button>
        </div>
      </aside>

      <div className="main">
        <header className="appbar">
          {isMain
            ? <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>
            : <button className="icon-btn" onClick={goBack} aria-label="Atrás"><Icon name="back" /></button>}
          {isMain
            ? <div className="appbar-title">{businessLogo(business)
                ? <img src={businessLogo(business)} className="appbar-logo" alt={business?.name ?? 'Modas Sophie'} />
                : <span className="appbar-brand-text">{business?.name ?? 'Modas Sophie'}</span>}</div>
            : <div className="appbar-title">{titleFor(location.pathname)}</div>}
          {place && (canSwitch
            ? <button className="ws-chip" onClick={() => setSheet(true)} aria-label="Cambiar de negocio o sucursal" title={place}><Icon name="store" size={14} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></button>
            : <div className="ws-chip static" title={place}><Icon name="store" size={14} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></div>)}
          {!isMain && <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>}
        </header>
        {!online && <div className="offline"><Icon name="wifi" size={18} /> Sin conexión. Las ventas y operaciones están desactivadas hasta que vuelva el internet.</div>}
        <main className="content" key={key}>
          {isMain && !isHome && <div className="page-title">{titleFor(location.pathname)}</div>}
          <Suspense fallback={<div className="stack" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
            ))}
          </div>}><Outlet /></Suspense>
        </main>
      </div>
      {sheet && <WorkspaceSheet onClose={() => setSheet(false)} />}
    </div>
  )
}
