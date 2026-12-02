import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getIdleMinutes } from '../lib/settings'
import { branchKey, readJson } from '../lib/storage'
import { Icon, Modal, useBodyScrollLock } from '../ui/ui'
import { isTechTheme, businessLogo, businessMark, applyTheme, saveLastTheme } from '../lib/theme'
import { SECTIONS, titleFor, visibleItems } from './nav'

function useIdleLock(onLock: () => void) {
  useEffect(() => {
    let last = Date.now()
    const bump = () => { last = Date.now() }
    const events = ['pointerdown', 'keydown', 'touchstart', 'scroll']
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }))
    const t = setInterval(() => {
      const minutes = getIdleMinutes()
      if (minutes > 0 && Date.now() - last > minutes * 60_000) onLock()
    }, 10_000)
    return () => { events.forEach((e) => window.removeEventListener(e, bump)); clearInterval(t) }
  }, [onLock])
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

/** Hoja inferior para cambiar de negocio o sucursal (solo muestra lo que el usuario tiene autorizado). */
function WorkspaceSheet({ onClose }: { onClose: () => void }) {
  const { businesses, business, branch, branches, branchesOfBusiness, selectWorkspace } = useAuth()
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
  const [drawer, setDrawer] = useState(false)
  const [sheet, setSheet] = useState(false)
  const online = useOnline()
  const location = useLocation()
  const navigate = useNavigate()
  const doLock = useCallback(() => { void lock() }, [lock])
  useIdleLock(doLock)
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

  // Contador de la pestaña Venta: artículos del carrito guardado (se actualiza al vender y al navegar)
  const [cartCount, setCartCount] = useState(0)
  useEffect(() => {
    const read = () => {
      if (!profile || !branch) { setCartCount(0); return }
      const c = readJson<{ lines?: { qty: number }[] }>(branchKey(profile.id, branch.id, 'cart'))
      setCartCount((c?.lines ?? []).reduce((s, l) => s + (l.qty || 0), 0))
    }
    read()
    window.addEventListener('pos-cart-changed', read)
    return () => window.removeEventListener('pos-cart-changed', read)
  }, [profile, branch, location.pathname])

  // Barra inferior: las 3 pantallas principales. El resto (Caja, Ventas, Clientes…) sigue en el menú ☰ de arriba.
  // Catálogo es la gestión de productos del dueño; el cajero ve ahí su lista de productos (Inventario).
  const tabs = [
    { to: isOwner ? '/catalogo' : '/inventario', label: 'Catálogo', icon: 'tag', badge: 0 },
    { to: '/venta', label: 'Venta', icon: 'cart', badge: cartCount },
    { to: '/inventario', label: 'Inventario', icon: 'box', badge: 0 },
  ]
  // Si dos pestañas apuntan a la misma pantalla, se marca la última (Inventario antes que Catálogo)
  const activeTo = [...tabs].reverse().find((t) => location.pathname === t.to || location.pathname.startsWith(`${t.to}/`))?.to

  return (
    <div className="app">
      {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
      <aside className={drawer ? 'sidebar open' : 'sidebar'} aria-hidden={!drawer && undefined}
        onTouchStart={(e) => { touchX.current = e.touches[0].clientX }}
        onTouchEnd={(e) => {
          if (touchX.current == null) return
          const dx = e.changedTouches[0].clientX - touchX.current
          touchX.current = null
          if (dx < -60) setDrawer(false) // deslizar a la izquierda cierra el menú, como en otras apps
        }}>
        <div className="side-head">
          <img src={businessLogo(business)} className="side-logo" alt={business?.name ?? 'Modas Sophie'} />
          <div className="who">
            <strong>{profile?.full_name || 'Usuario'}</strong>
            <span className="role-chip">{isOwner ? 'Dueño' : 'Cajero'}</span>
          </div>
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
            : <button className="icon-btn" onClick={() => navigate('/')} aria-label="Volver al inicio"><Icon name="back" /></button>}
          {isHome
            ? <div className="appbar-title"><img src={businessLogo(business)} className="appbar-logo" alt={business?.name ?? 'Modas Sophie'} /></div>
            : <div className="appbar-title">{titleFor(location.pathname)}</div>}
          {place && (canSwitch
            ? <button className="ws-chip" onClick={() => setSheet(true)} aria-label="Cambiar de negocio o sucursal" title={place}><Icon name="store" size={16} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></button>
            : <div className="ws-chip static" title={place}><Icon name="store" size={16} />{business?.name && <span className="ws-business">{business.name}</span>}{business?.name && branch?.name && <span className="ws-sep" aria-hidden="true">·</span>}<span className="ws-branch">{branch?.name}</span></div>)}
          {!isHome && <button className="icon-btn menu-btn" onClick={() => setDrawer(true)} aria-label="Abrir menú"><Icon name="menu" /></button>}
        </header>
        {!online && <div className="offline"><Icon name="wifi" size={18} /> Sin conexión. Las ventas y operaciones están desactivadas hasta que vuelva el internet.</div>}
        <main className="content" key={key}>
          <Suspense fallback={<div className="page-loading"><span className="spinner" />Cargando…</div>}><Outlet /></Suspense>
        </main>
      </div>
      <nav className="bottom-nav" aria-label="Navegación principal">
        {tabs.map((t) => (
          <Link key={t.label} to={t.to} className={t.to === activeTo ? 'bnav-item on' : 'bnav-item'}>
            <span className="bnav-ico">
              <Icon name={t.icon} size={24} />
              {t.badge > 0 && <span className="bnav-badge">{t.badge > 99 ? '99+' : t.badge}</span>}
            </span>
            <span>{t.label}</span>
          </Link>
        ))}
      </nav>
      {sheet && <WorkspaceSheet onClose={() => setSheet(false)} />}
    </div>
  )
}
