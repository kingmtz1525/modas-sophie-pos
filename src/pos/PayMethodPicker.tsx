import { useMemo } from 'react'
import { cardProviders, methodSelection, PAY_GROUP_LABELS, payGroups, type PayGroupKind } from '../lib/payGroups'
import type { PayMethod } from '../types'

/** Selector unificado de forma de pago (pedido del dueño 2026-12-05):
 *  solo 4 grupos en una sola línea — Efectivo, Transferencia, Tarjeta,
 *  Crédito — y solamente al tocar Tarjeta se abre la sub-fila para elegir
 *  entre los proveedores con comisión (Clip/Stori). La Tarjeta genérica
 *  no se ofrece en ningún selector: sigue en la base de datos y los
 *  registros viejos que la usaron se siguen mostrando bien, pero ya no se
 *  puede elegir para pagos nuevos. */
export function PayMethodGroups({ methods, methodId, onMethod, credit }: {
  methods: PayMethod[]
  /** Método elegido ahora (null = ninguno, o todo a crédito). */
  methodId: string | null
  onMethod: (id: string) => void
  /** Chip de Crédito (Venta y Cobrar): si está activo y qué hace al tocarlo. */
  credit?: { active: boolean; onSelect: () => void }
}) {
  const groups = useMemo(() => payGroups(methods), [methods])
  const providers = useMemo(() => cardProviders(methods), [methods])
  const sel = methodSelection(methodId ?? '', methods)
  const selectGroup = (kind: PayGroupKind) => {
    if (kind === 'card') {
      // Tarjeta: el primer proveedor con comisión (Clip); si el negocio no
      // tiene proveedores, el primer método de tarjeta (la genérica, solo
      // cuando es la única opción de tarjeta que tiene).
      const m = providers[0] ?? groups.find((g) => g.kind === 'card')?.methods[0]
      if (m) onMethod(m.id)
      return
    }
    const m = groups.find((g) => g.kind === kind)?.methods[0]
    if (m) onMethod(m.id)
  }
  return (
    <div className="stack">
      <div className="pay-methods pay-groups">
        {groups.map((g) => (
          <button key={g.kind} type="button" className={sel.group === g.kind ? 'pay-chip on' : 'pay-chip'} onClick={() => selectGroup(g.kind)}>{PAY_GROUP_LABELS[g.kind]}</button>
        ))}
        {credit && (
          <button type="button" className={credit.active ? 'pay-chip pay-chip-credit on' : 'pay-chip pay-chip-credit'} onClick={credit.onSelect}>Crédito</button>
        )}
      </div>
      {sel.group === 'card' && providers.length > 0 && (
        <div className="pay-methods pay-providers">
          {providers.map((p) => (
            <button key={p.id} type="button" className={sel.providerId === p.id ? 'pay-chip pay-chip-sub on' : 'pay-chip pay-chip-sub'} onClick={() => onMethod(p.id)}>{p.name}</button>
          ))}
        </div>
      )}
    </div>
  )
}
