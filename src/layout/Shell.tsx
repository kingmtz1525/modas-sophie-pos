import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getIdleMinutes } from '../lib/settings'
import { Icon, Modal, useBodyScrollLock, useUi } from '../ui/ui'
import { isTechTheme, businessLogo, businessMark, applyTheme, saveLastTheme, useLogos } from '../lib/theme'
import { registerBackAction } from '../lib/backStack'
import { SECTIONS, titleFor, visibleItems } from './nav'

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
      <div className="stack">
        {businesses.length > 1 && (
          <>
            <h3 className="sec-title">Negocio</h3>
            {businesses.map((b) => {
              const active = b.id === business?.id
              const n = countBranches(b.id)
              return (
                <button key={b.id} className={active ? 'biz-item on' : 'biz-item'}
                  style={active ? { borderColor: b.accent_color } : undefined}
                  onClick={() => { selectWorkspace(b.id); if (n <= 1) onClose() }}>
                  <img src={businessMark(b)} alt={b.name} className="biz-logo" />
                  <span className="biz-main grow">
                    <strong>{b.name}</strong>
                    <small className="muted">{n === 1 ? '1 sucursal' : `${n} sucursales`}</small>
                  </span>
                  <span className="biz-check" style={active ? { background: b.accent_color, borderColor: b.accent_color } : undefined}>
                    {active && <Icon name="check" size={15} />}
                  </span>
                </button>
              )
            })}
          </>
        )}
        {branchesOfBusiness.length > 1 && (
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

  const items = useMemo(() => visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges }), [isOwner, branch, business])
  // Cada negocio tiene su propio tema: Modas Sophie usa la paleta boutique
  // (fiucha sobre beige arena); cualquier otro negocio usa el tema futurista,
  // con su color guardado como acento. Al cambiar de negocio el tema cambia solo.
  const techTheme = isTechTheme(business)
  const isHome = location.pathname === '/'
  const canSwitch = businesses.length > 1 || branchesOfBusiness.length > 1
  const place = [business?.name, branch?.name].filter(Boolean).join(' · ')
  const key = `${business?.id ?? 'x'}:${branch?.id ?? 'x'}` // al cambiar negocio o sucursal, las pantallas se recargan por completo

  useEffect(() => { // el tema y el color de la barra del teléfono siguen al negocio activo
    const accent = techTheme ? (business?.accent_color || '#2563EB') : '#C81D66'
    applyTheme(techTheme, accent)
    saveLastTheme(techTheme, accent) // el inicio de sesión recordará este negocio
  }, [business, techTheme])
  useEffect(() => { setDrawer(false) }, [location.pathname])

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
            <img src={businessLogo(business)} className="side-logo" alt={business?.name ?? 'Modas Sophie'} />
            <div className="who">
              <strong>{profile?.display_name?.trim() || profile?.full_name || 'Usuario'}</strong>
            </div>
          </div>
          <button type="button" className="icon-btn side-close" onClick={() => setDrawer(false)} aria-label="Cerrar menú"><Icon name="x" size={20} /></button>
        </div>
        <nav>
          <NavLink to="/" end className={({ isActive }) => (isActive ? 'nav on' : 'nav')}><Icon name="home" /> Inicio</NavLink>
          {SECTIONS.map((s) => {
            const list = items.filter((n) => n.section === s)
            return list.length === 0 ? null : (
              <div key={s} className="nav-group">
                <div className="nav-section">{s}</div>
                {list.map((n) => (
                  <NavLink key={n.to} to={n.to} className={({ isActive }) => (isActive ? 'nav on' : 'nav')}><Icon name={n.icon} /> {n.label}</NavLink>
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
          {isHome
            ? <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>
            : <button className="icon-btn" onClick={goBack} aria-label="Atrás"><Icon name="back" /></button>}
          {isHome
            ? <div className="appbar-title"><img src={businessLogo(business)} className="appbar-logo" alt={business?.name ?? 'Modas Sophie'} /></div>
            : <div className="appbar-title">{titleFor(location.pathname)}</div>}
          {place && (canSwitch
            ? <button className="ws-chip" onClick={() => setSheet(true)} aria-label="Cambiar de negocio o sucursal" title={place}><Icon name="store" size={14} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></button>
            : <div className="ws-chip static" title={place}><Icon name="store" size={14} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></div>)}
          {!isHome && <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>}
        </header>
        {!online && <div className="offline"><Icon name="wifi" size={18} /> Sin conexión. Las ventas y operaciones están desactivadas hasta que vuelva el internet.</div>}
        <main className="content" key={key}>
          <Suspense fallback={<div className="page-loading"><span className="spinner" />Cargando…</div>}><Outlet /></Suspense>
        </main>
      </div>
      {sheet && <WorkspaceSheet onClose={() => setSheet(false)} />}
    </div>
  )
}
