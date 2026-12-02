/** Círculos de color reales para las prendas: el nombre del tono (NEGRO, ROSA, PISTACHO…) se convierte en su color. */
const EXACT: Record<string, string> = {
  negro: '#231F20', blanco: '#FFFFFF', rojo: '#C1272D', morado: '#7B2CBF', violeta: '#7B2CBF',
  chocolate: '#6B4226', verde: '#2E7D32', rosa: '#F48FB1', gris: '#9E9E9E', beige: '#E6DCC8',
  azul: '#1565C0', 'azul marino': '#1A237E', amarillo: '#F9A825', naranja: '#EF6C00', vino: '#7B1E3B',
  lila: '#B388EB', pistacho: '#93C572', pistache: '#93C572', camel: '#C19A6B', crema: '#F5EFE0',
  fiusha: '#C81D66', fuchsia: '#C81D66', turquesa: '#26A69A', coral: '#FF7043', melocoton: '#FFCCBC',
  durazno: '#FFCCBC', celeste: '#81D4FA', menta: '#A5D6A7', mostaza: '#D9A404', dorado: '#C9A227',
  plateado: '#C0C0C0', cafe: '#5D4037', 'café': '#5D4037', hueso: '#EFE8DC', perla: '#EFE8DC',
  tinto: '#7B1E3B', guinda: '#7B1E3B', olivo: '#6B7C2F', caqui: '#C3B091', kaki: '#C3B091',
}
const CONTAINS: [string, string][] = [
  ['negro', '#231F20'], ['blanco', '#FFFFFF'], ['rojo', '#C1272D'], ['morado', '#7B2CBF'],
  ['violeta', '#7B2CBF'], ['lila', '#B388EB'], ['rosa', '#F48FB1'], ['verde', '#2E7D32'],
  ['azul', '#1565C0'], ['amarillo', '#F9A825'], ['naranja', '#EF6C00'], ['gris', '#9E9E9E'],
  ['beige', '#E6DCC8'], ['crema', '#F5EFE0'], ['camel', '#C19A6B'], ['chocolate', '#6B4226'],
  ['caf', '#5D4037'], ['vino', '#7B1E3B'], ['pistach', '#93C572'], ['turquesa', '#26A69A'],
  ['coral', '#FF7043'], ['mostaza', '#D9A404'], ['dorado', '#C9A227'], ['fiu', '#C81D66'],
]

export function colorHex(name: string): string {
  const n = name.trim().toLowerCase()
  if (EXACT[n]) return EXACT[n]
  for (const [part, hex] of CONTAINS) if (n.includes(part)) return hex
  return '#C7B8AA' // tono arena neutro cuando el nombre no se reconoce
}

/** Nombre del tono con la primera letra en mayúscula (NEGRO -> Negro). */
export function colorLabel(name: string): string {
  const n = name.trim().toLowerCase()
  return n ? n.charAt(0).toUpperCase() + n.slice(1) : n
}
