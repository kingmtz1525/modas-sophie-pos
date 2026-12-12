import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// La hoja de estilos de la app, leída tal cual está en el repo.
const css = readFileSync(new URL('../index.css', import.meta.url), 'utf8')

// Propiedades que rompen la legibilidad si se pierde la declaración: un
// botón, chip, pestaña o caja sin fondo ni borde queda con el texto flotando
// sobre el fondo (en la tablet F709 los botones principales se volvieron
// invisibles por esto: color-mix no existe en su navegador y la declaración
// entera se descarta).
const GUARDED = new Set(['background', 'background-color', 'border', 'border-color', 'box-shadow', 'outline'])

describe('respaldos sin color-mix (navegadores viejos)', () => {
  it('toda declaración con color-mix (fondo, borde, sombra u outline) tiene un respaldo plano en la misma regla, también en hover/foco', () => {
    const problems: string[] = []
    for (const [i, line] of css.split('\n').entries()) {
      // Solo el cuerpo de la regla (después de '{'): el primer trozo antes
      // del primer ':' incluye el selector y no es una propiedad.
      const body = line.includes('{') ? line.slice(line.indexOf('{') + 1) : line
      const plainBefore = new Set<string>()
      for (const decl of body.split(';')) {
        const colon = decl.indexOf(':')
        if (colon < 0) continue
        const prop = decl.slice(0, colon).trim()
        // Las definiciones de variables (--accent-soft, --photo-a) sí se
        // arreglan redeclarando el valor plano antes del color-mix (en el
        // tema tech ya van así), así que también se vigilan.
        if (prop.startsWith('--') && decl.includes('color-mix') && !plainBefore.has(prop)) {
          problems.push(`línea ${i + 1}: ${prop} con color-mix sin respaldo plano`)
          continue
        }
        if (GUARDED.has(prop) && decl.includes('color-mix')) {
          if (!plainBefore.has(prop)) problems.push(`línea ${i + 1}: ${prop} con color-mix sin respaldo plano`)
        } else if (!decl.includes('color-mix')) {
          plainBefore.add(prop)
        }
      }
    }
    expect(problems).toEqual([])
  })

  it('ningún uso de var(--accent-soft) o var(--photo-a) va sin respaldo', () => {
    // Una variable definida con color-mix queda inválida en navegadores
    // viejos, así que cada uso debe llevar su respaldo: var(--x, var(--tonal)).
    expect(css).not.toMatch(/var\(--accent-soft\)/)
    expect(css).not.toMatch(/var\(--photo-a\)/)
    expect(css.match(/var\(--accent-soft, /g)?.length).toBeGreaterThan(0)
    expect(css.match(/var\(--photo-a, /g)?.length).toBeGreaterThan(0)
  })

  it('cada uso de dvh tiene su respaldo vh en la misma línea', () => {
    const bad: string[] = []
    css.split('\n').forEach((line, i) => {
      if (line.includes('dvh') && !line.replaceAll('dvh', '').includes('vh')) bad.push(`línea ${i + 1}`)
    })
    expect(bad).toEqual([])
  })
})
