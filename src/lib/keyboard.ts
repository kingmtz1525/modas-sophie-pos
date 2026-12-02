/**
 * El teclado virtual no debe tapar las pantallas.
 *
 * La primera línea de defensa es el meta viewport `interactive-widget=resizes-content`
 * (index.html): cuando se abre el teclado, el navegador achica el área visible y toda
 * la app —páginas y ventanas— se reacomoda arriba del teclado en vez de quedar debajo.
 *
 * Como no todos los navegadores lo respetan, esto es la segunda línea:
 * - Detecta el teclado por el tamaño del visualViewport y marca `keyboard-open` en
 *   <html>, para que el CSS limite la altura de las ventanas al área visible.
 * - Al enfocar un campo, espera a que el teclado termine de abrirse y sube el campo
 *   a la vista si quedó tapado, en cualquier pantalla (página o ventana).
 */
export function initKeyboardAware() {
  const vv = window.visualViewport
  const root = document.documentElement

  const update = () => {
    if (!vv) return
    const kb = window.innerHeight - vv.height
    root.classList.toggle('keyboard-open', kb > 120)
    root.style.setProperty('--kb-height', `${Math.max(0, kb)}px`)
  }
  vv?.addEventListener('resize', update)
  vv?.addEventListener('scroll', update)
  window.addEventListener('resize', update)

  document.addEventListener('focusin', (e) => {
    const t = e.target as HTMLElement | null
    if (!t || !/^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName)) return
    window.setTimeout(() => {
      const r = t.getBoundingClientRect()
      const visible = vv?.height ?? window.innerHeight
      if (r.bottom > visible - 8 || r.top < 0) t.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }, 350)
  })
}
