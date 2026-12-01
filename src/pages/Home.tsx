import { Link } from 'react-router-dom'
import { useAuth } from '../auth/AuthProvider'
import { getDevice } from '../lib/device'
import { Icon } from '../ui/ui'
import { SECTIONS, visibleItems } from '../layout/nav'

export default function Home() {
  const { profile, isOwner, business, branch, branches, canDiscount, canCollectPayments } = useAuth()
  const noAccess = !isOwner && branches.length === 0
  const items = visibleItems({ isOwner, hasBranch: !!branch, allowExchanges: !!business?.allow_exchanges })
  const first = (profile?.full_name || '').split(' ')[0]
  const canSell = !noAccess && items.some((n) => n.to === '/venta')
  return (
    <div className="stack-lg">
      <div className="hero">
        <small>Hola{first ? `, ${first}` : ''}</small>
        <strong>{noAccess ? 'Aún sin sucursal asignada' : business?.name}</strong>
        {!noAccess && branch && <span>{branch.name}</span>}
        {!isOwner && !noAccess && (
          <div className="chips">
            <span className={canDiscount ? 'chip on' : 'chip'}>Descuentos {canDiscount ? 'sí' : 'no'}</span>
            <span className={canCollectPayments ? 'chip on' : 'chip'}>Abonos {canCollectPayments ? 'sí' : 'no'}</span>
          </div>
        )}
        {canSell && <Link className="hero-cta" to="/venta"><Icon name="cart" size={20} /> Vender ahora</Link>}
      </div>

      {noAccess && (
        <div className="card alert-warn">
          <strong>Pide al dueño que te asigne tu lugar de trabajo</strong>
          <p>Cuando lo haga, aquí aparecerán tus secciones.</p>
        </div>
      )}
      {!isOwner && !getDevice() && !noAccess && (
        <Link className="banner" to="/cuenta"><Icon name="lock" /><span><strong>Activa tu PIN</strong><br /><small>Entra sin escribir tu contraseña cada vez</small></span><Icon name="chevron" /></Link>
      )}

      {SECTIONS.map((s) => {
        const list = items.filter((n) => n.section === s)
        if (list.length === 0) return null
        return (
          <section key={s} className="stack">
            <h2 className="sec-title">{s}</h2>
            <div className="tiles">
              {list.map((n) => (
                <Link key={n.to} to={n.to} className="tile">
                  <span className="tile-ico"><Icon name={n.icon} size={24} /></span>
                  <strong>{n.label}</strong>
                  <small>{n.desc}</small>
                </Link>
              ))}
            </div>
          </section>
        )
      })}
    </div>
  )
}
