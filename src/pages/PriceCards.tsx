import { useMemo, useRef, useState, type CSSProperties } from 'react'
import { useAuth } from '../auth/AuthProvider'
import { usePosData } from '../pos/data'
import { parseMoney } from '../lib/money'
import { businessLogoPrint, readableAccent, useLogos } from '../lib/theme'
import { cardPriceLabel, filterVariantRows, groupVariantRows, manualToCard, productToCard, type PriceCardData } from '../lib/priceCards'
import { Button, Field, Icon, EmptyState } from '../ui/ui'

/** Una cartulina tal como se imprime: arriba, en blanco, la marca del negocio
 *  en dorado y el nombre del modelo en negro y en grande; abajo, una banda del
 *  color del negocio con el precio en blanco y gigante, y el logo en una
 *  pastilla blanca en la esquina inferior derecha de la banda.
 *  Cuando las variantes difieren, el precio es un rango y lleva letra un poco
 *  más chica para que quepa en una línea. */
function PriceCard({ card, accent, logo, businessName, onRemove }: {
  card: PriceCardData; accent: string; logo: string | undefined; businessName: string; onRemove?: () => void
}) {
  const isRange = card.minPrice !== card.maxPrice
  return (
    <div className="pc-slot">
      <article className="pc-card" style={{ '--pc-accent': accent } as CSSProperties}>
        <div className="pc-top">
          <div className="pc-brand">{businessName}</div>
          <div className="pc-name">{card.name}</div>
        </div>
        <div className={logo ? 'pc-band pc-band-logo' : 'pc-band'}>
          <div className={isRange ? 'pc-price pc-price-range' : 'pc-price'}>{cardPriceLabel(card)}</div>
          {logo && <span className="pc-badge"><img src={logo} alt="" aria-hidden="true" /></span>}
        </div>
      </article>
      {onRemove && (
        <button type="button" className="icon-btn pc-remove no-print" onClick={onRemove} aria-label={`Quitar cartulina de ${card.name}`}>
          <Icon name="x" size={18} />
        </button>
      )}
    </div>
  )
}

/** Cartulinas de precios: se eligen modelos del catálogo (o se escribe uno a mano)
 *  y se arman hojas tamaño carta con 2 cartulinas grandes cada una, una arriba
 *  y otra abajo (la hoja partida por la mitad en vertical).
 *  Una sola cartulina por modelo: solo el nombre del modelo y el precio en grande. */
export default function PriceCards() {
  const { business } = useAuth()
  useLogos() // el logo del negocio para el distintivo de la banda de cada cartulina
  const accent = readableAccent(business?.accent_color ?? '#C81D66')
  const logo = businessLogoPrint(business) // neón no imprime: banda sin distintivo
  const { loading, error, offline, rows, reload } = usePosData()
  const [tab, setTab] = useState<'catalog' | 'manual'>('catalog')
  const [q, setQ] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [manuals, setManuals] = useState<PriceCardData[]>([])
  const [mName, setMName] = useState('')
  const [mPrice, setMPrice] = useState('')
  const [mCode, setMCode] = useState('')
  const [mError, setMError] = useState<string | null>(null)
  const previewRef = useRef<HTMLDivElement>(null)

  const filtered = useMemo(() => filterVariantRows(rows, q), [rows, q])
  const groups = useMemo(() => groupVariantRows(filtered), [filtered])
  // Una cartulina por modelo seleccionado, en el orden del catálogo, más las escritas a mano al final.
  const cards = useMemo(
    () => [...groups.filter((g) => selected.has(g.productId)).map(productToCard), ...manuals],
    [groups, selected, manuals],
  )
  // Dos cartulinas por hoja: una arriba y otra abajo. Cada hoja es una página carta completa.
  const pages = useMemo(() => {
    const out: PriceCardData[][] = []
    for (let i = 0; i < cards.length; i += 2) out.push(cards.slice(i, i + 2))
    return out
  }, [cards])

  const toggleProduct = (productId: string) => setSelected((prev) => {
    const next = new Set(prev)
    if (next.has(productId)) next.delete(productId); else next.add(productId)
    return next
  })
  const selectAllFiltered = () => setSelected((prev) => new Set([...prev, ...groups.map((g) => g.productId)]))
  const clearSelection = () => setSelected(new Set())

  const addManual = () => {
    const price = parseMoney(mPrice)
    const card = Number.isNaN(price) ? null : manualToCard({ name: mName, price, code: mCode })
    if (!card) { setMError('Escribe el nombre del modelo y un precio mayor a $0.'); return }
    setManuals((prev) => [...prev, card])
    setMName(''); setMPrice(''); setMCode(''); setMError(null)
  }

  const countLabel = (perSheet: boolean) => {
    const base = cards.length === 1
      ? `1 cartulina · 1 hoja carta`
      : `${cards.length} cartulinas · ${pages.length} ${pages.length === 1 ? 'hoja' : 'hojas'} carta`
    return perSheet ? `${base} (2 por hoja)` : base
  }
  const removeManual = (id: string) => setManuals((prev) => prev.filter((m) => m.id !== id))

  return (
    <div className="stack-lg pc-page">
      {/* El tamaño de página solo aplica mientras esta pantalla está abierta:
          así no se toca la impresión del ticket, que usa sus propios márgenes. */}
      <style>{'@page { size: letter; margin: 0; }'}</style>
      <h1 className="no-print">Cartulinas</h1>

      <div className="tabs seg no-print" role="tablist" aria-label="Origen de las cartulinas">
        <button type="button" role="tab" aria-selected={tab === 'catalog'} className={tab === 'catalog' ? 'tab on' : 'tab'} onClick={() => setTab('catalog')}>Del catálogo</button>
        <button type="button" role="tab" aria-selected={tab === 'manual'} className={tab === 'manual' ? 'tab on' : 'tab'} onClick={() => setTab('manual')}>+ Tarjeta manual</button>
      </div>

      {tab === 'catalog' ? (
        <div className="card no-print">
          <p className="muted pc-count">{countLabel(true)}</p>
          <div className="pc-tools">
            <div className="input-icon search-box">
              <Icon name="search" size={20} />
              <input placeholder="Buscar modelo" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Buscar modelo por nombre" />
              {q !== '' && <button type="button" className="icon-btn" aria-label="Limpiar búsqueda" onClick={() => setQ('')}><Icon name="x" size={18} /></button>}
            </div>
            <button type="button" className="btn btn-ghost btn-sm" disabled={groups.length === 0} onClick={selectAllFiltered}>Seleccionar todas</button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={selected.size === 0} onClick={clearSelection}>Quitar todas</button>
          </div>
          {loading && rows.length === 0 ? (
            <div className="stack" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <div key={i} className="card skel-card"><span className="skel skel-a" /><span className="skel skel-b" /><span className="skel skel-c" /></div>
              ))}
            </div>
          ) : error ? (
            <div className="stack">
              <div className="alert alert-err">{error}</div>
              <div><Button variant="ghost" onClick={() => void reload()}>Reintentar</Button></div>
            </div>
          ) : groups.length === 0 ? (
            <EmptyState icon="tag"><p>{rows.length === 0 ? 'Todavía no hay productos activos en este negocio.' : 'Sin resultados para esta búsqueda.'}</p></EmptyState>
          ) : (
            <div className="stack">
              {offline && <p className="muted">Sin conexión: se muestran los datos guardados en este teléfono.</p>}
              {groups.map((g) => (
                <label key={g.productId} className={selected.has(g.productId) ? 'check pc-row on' : 'check pc-row'}>
                  <input type="checkbox" className="pc-check" checked={selected.has(g.productId)} onChange={() => toggleProduct(g.productId)} />
                  <span className="grow">
                    <strong>{g.productName}</strong>
                    {g.variants.length > 1 && <small className="muted"> · {g.variants.length} variantes</small>}
                  </span>
                  <strong className="pc-row-price">{cardPriceLabel(productToCard(g))}</strong>
                </label>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="card no-print">
          <p className="muted">Para un modelo que no está en el catálogo.</p>
          <Field label="Nombre del modelo">
            <input value={mName} onChange={(e) => setMName(e.target.value)} placeholder="Ej. Vestido floreado" maxLength={60} />
          </Field>
          <div className="row row-2">
            <Field label="Precio">
              <input inputMode="decimal" value={mPrice} onChange={(e) => setMPrice(e.target.value)} placeholder="Ej. 250" />
            </Field>
            <Field label="Código (opcional)">
              <input value={mCode} onChange={(e) => setMCode(e.target.value)} placeholder="Ej. VEST-001" maxLength={40} />
            </Field>
          </div>
          {mError && <div className="alert alert-err">{mError}</div>}
          <Button onClick={addManual}>+ Agregar a la lista</Button>
          {manuals.length > 0 && (
            <div className="stack">
              {manuals.map((m) => (
                <div key={m.id} className="pc-manual-row">
                  <span className="grow"><strong>{m.name}</strong></span>
                  <strong className="pc-row-price">{cardPriceLabel(m)}</strong>
                  <button type="button" className="icon-btn" aria-label={`Quitar ${m.name}`} onClick={() => removeManual(m.id)}><Icon name="x" size={18} /></button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div ref={previewRef}>
        {cards.length > 0 ? (
          <div className="stack no-print">
            <p className="muted">Vista previa: así salen las hojas, con 2 cartulinas por hoja. Al imprimir solo se ven las cartulinas, sin los botones ni esta lista.</p>
          </div>
        ) : (
          <p className="muted no-print">Selecciona al menos un modelo, o agrega una tarjeta manual, para ver las cartulinas.</p>
        )}
        {pages.map((page, i) => (
          <div key={i} className="price-sheet" style={{ '--pc-page': i } as CSSProperties}>
            {page.map((c) => (
              <PriceCard key={c.id} card={c} accent={accent} logo={logo} businessName={business?.name ?? ''}
                onRemove={c.manual ? () => removeManual(c.id) : undefined} />
            ))}
          </div>
        ))}
      </div>

      <div className="pc-footer no-print">
        <span className="pc-footer-summary">{countLabel(false)}</span>
        <div className="pc-footer-actions">
          <Button variant="ghost" disabled={cards.length === 0} onClick={() => previewRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Vista previa</Button>
          <Button disabled={cards.length === 0} onClick={() => window.print()}>Imprimir</Button>
        </div>
      </div>
    </div>
  )
}
