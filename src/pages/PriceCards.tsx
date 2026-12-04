import { useMemo, useState, type CSSProperties } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { usePosData } from '../pos/data'
import { money, parseMoney } from '../lib/money'
import { businessLogo, readableAccent, useLogos } from '../lib/theme'
import { filterVariantRows, groupVariantRows, manualToCard, variantToCard, type PriceCardData } from '../lib/priceCards'
import { Button, Field, Icon } from '../ui/ui'

/** Una cartulina tal como se imprime: logo o nombre del negocio, prenda, código, talla/color, precio y pie. */
function PriceCard({ card, accent, logo, businessName, footer, onRemove }: {
  card: PriceCardData; accent: string; logo: string | undefined; businessName: string; footer: string; onRemove?: () => void
}) {
  return (
    <div className="pc-slot">
      <article className="pc-card" style={{ '--pc-accent': accent } as CSSProperties}>
        <div className="pc-brand">
          {logo ? <img src={logo} alt={businessName} className="pc-logo" /> : <span className="pc-brand-name">{businessName}</span>}
        </div>
        <div className="pc-name">{card.name}</div>
        {card.code && <div className="pc-code">{card.code}</div>}
        {card.detail && <div className="pc-detail">{card.detail}</div>}
        <div className="pc-price">{money(card.price)}</div>
        {footer && <div className="pc-foot">{footer}</div>}
      </article>
      {onRemove && (
        <button type="button" className="icon-btn pc-remove no-print" onClick={onRemove} aria-label={`Quitar cartulina de ${card.name}`}>
          <Icon name="x" size={18} />
        </button>
      )}
    </div>
  )
}

/** Cartulinas de precios: se eligen prendas del catálogo (o se escribe una a mano)
 *  y se arma una hoja tamaño carta con 8 cartulinas para recortar y poner junto a cada prenda. */
export default function PriceCards() {
  const { business, branch } = useAuth()
  useLogos() // el logo del negocio para el encabezado de cada cartulina
  const accent = readableAccent(business?.accent_color ?? '#C81D66')
  const logo = businessLogo(business)
  const { loading, error, offline, rows, reload } = usePosData()
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [manuals, setManuals] = useState<PriceCardData[]>([])
  const [mName, setMName] = useState('')
  const [mCode, setMCode] = useState('')
  const [mDetail, setMDetail] = useState('')
  const [mPrice, setMPrice] = useState('')
  const [mError, setMError] = useState<string | null>(null)

  const filtered = useMemo(() => filterVariantRows(rows, q), [rows, q])
  const groups = useMemo(() => groupVariantRows(filtered), [filtered])
  // Las cartulinas en el orden del catálogo, más las escritas a mano al final.
  const cards = useMemo(
    () => [...rows.filter((r) => selected.has(r.id)).map(variantToCard), ...manuals],
    [rows, selected, manuals],
  )
  // Pie de cada cartulina: los mismos datos que usa el ticket.
  const footer = [branch?.address, business?.phone ? `Tel. ${business.phone}` : ''].filter(Boolean).join(' • ')

  const toggleVariant = (id: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })
  const toggleGroup = (ids: string[]) => setSelected((prev) => {
    const next = new Set(prev)
    const all = ids.every((id) => next.has(id))
    ids.forEach((id) => { if (all) next.delete(id); else next.add(id) })
    return next
  })
  const selectAllFiltered = () => setSelected((prev) => new Set([...prev, ...filtered.map((r) => r.id)]))
  const clearSelection = () => setSelected(new Set())

  const addManual = () => {
    const price = parseMoney(mPrice)
    const card = Number.isNaN(price) ? null : manualToCard({ name: mName, code: mCode, detail: mDetail, price })
    if (!card) { setMError('Escribe el nombre de la prenda y un precio mayor a $0.'); return }
    setManuals((prev) => [...prev, card])
    setMName(''); setMCode(''); setMDetail(''); setMPrice(''); setMError(null)
  }

  return (
    <div className="stack-lg">
      {/* El tamaño de página solo aplica mientras esta pantalla está abierta:
          así no se toca la impresión del ticket, que usa sus propios márgenes. */}
      <style>{'@page { size: letter; margin: 0; }'}</style>
      <div className="row between no-print">
        <h1>Cartulinas de precios</h1>
        <Button disabled={cards.length === 0} onClick={() => window.print()}>Imprimir</Button>
      </div>

      <div className="card no-print">
        <h2>Elige las prendas</h2>
        <p className="muted">El precio y el código salen de tu catálogo. Al imprimir, cada hoja tamaño carta trae 8 cartulinas para recortar.</p>
        <input className="search" placeholder="Buscar producto, SKU o talla" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar producto por nombre, SKU o talla" />
        <div className="row">
          <Button variant="ghost" disabled={filtered.length === 0} onClick={selectAllFiltered}>Seleccionar todas</Button>
          <Button variant="ghost" disabled={selected.size === 0} onClick={clearSelection}>Quitar todas</Button>
          <span className="muted">{cards.length === 1 ? '1 cartulina en la hoja' : `${cards.length} cartulinas en la hoja`}</span>
        </div>
        {loading ? <p className="muted">Cargando catálogo…</p> : error ? (
          <div className="stack">
            <div className="alert alert-err">{error}</div>
            <div><Button variant="ghost" onClick={() => void reload()}>Reintentar</Button></div>
          </div>
        ) : groups.length === 0 ? (
          <p className="muted">{rows.length === 0 ? 'Todavía no hay productos activos en este negocio.' : 'Sin resultados para esta búsqueda.'}</p>
        ) : (
          <div className="stack">
            {offline && <p className="muted">Sin conexión: se muestran los datos guardados en este teléfono.</p>}
            {groups.map((g) => {
              const ids = g.variants.map((v) => v.id)
              const picked = ids.filter((id) => selected.has(id)).length
              return (
                <div key={g.productId} className="stack">
                  <label className="check">
                    <input type="checkbox" checked={picked === ids.length} ref={(el) => { if (el) el.indeterminate = picked > 0 && picked < ids.length }} onChange={() => toggleGroup(ids)} />
                    <strong>{g.productName}</strong>
                    <small className="muted">{picked}/{ids.length}</small>
                  </label>
                  {g.variants.map((v) => (
                    <label key={v.id} className="check pc-variant">
                      <input type="checkbox" checked={selected.has(v.id)} onChange={() => toggleVariant(v.id)} />
                      <span className="grow">
                        {v.size || v.color ? `${[v.size, v.color].filter(Boolean).join(' · ')} ` : ''}
                        <small className="muted">{v.sku}</small>
                      </span>
                      <strong>{money(v.sale_price)}</strong>
                    </label>
                  ))}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <div className="card no-print">
        <h2>Agregar tarjeta manual</h2>
        <p className="muted">Para una prenda que no está en el catálogo.</p>
        <div className="row">
          <Field label="Nombre de la prenda">
            <input value={mName} onChange={(e) => setMName(e.target.value)} placeholder="Ej. Vestido floreado" maxLength={60} />
          </Field>
          <Field label="Código (opcional)">
            <input value={mCode} onChange={(e) => setMCode(e.target.value)} placeholder="Ej. VES-01" maxLength={30} />
          </Field>
          <Field label="Talla / Color (opcional)">
            <input value={mDetail} onChange={(e) => setMDetail(e.target.value)} placeholder="Ej. M · Azul" maxLength={30} />
          </Field>
          <Field label="Precio">
            <input inputMode="decimal" value={mPrice} onChange={(e) => setMPrice(e.target.value)} placeholder="Ej. 250" />
          </Field>
        </div>
        {mError && <div className="alert alert-err">{mError}</div>}
        <div><Button variant="ghost" onClick={addManual}>Agregar cartulina</Button></div>
      </div>

      {cards.length > 0 ? (
        <div className="stack no-print">
          <p className="muted">Vista previa: así sale la hoja. Al imprimir solo se ven las cartulinas, sin los botones ni esta lista.</p>
        </div>
      ) : (
        <p className="muted no-print">Selecciona al menos una variante, o agrega una tarjeta manual, para ver las cartulinas.</p>
      )}
      {cards.length > 0 && (
        <div className="price-sheet">
          {cards.map((c) => (
            <PriceCard key={c.id} card={c} accent={accent} logo={logo} businessName={business?.name ?? ''} footer={footer}
              onRemove={c.manual ? () => setManuals((prev) => prev.filter((m) => m.id !== c.id)) : undefined} />
          ))}
        </div>
      )}
    </div>
  )
}
