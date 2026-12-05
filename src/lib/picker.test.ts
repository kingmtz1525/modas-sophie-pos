import { describe, expect, it } from 'vitest'
import { pickerLabel, type PickerOption } from './picker'

const OPTIONS: PickerOption[] = [
  { value: '', label: 'Todas' },
  { value: 'a', label: 'Primera' },
  { value: 'b', label: 'Segunda' },
]

describe('pickerLabel', () => {
  it('muestra la etiqueta de la opción elegida', () => {
    expect(pickerLabel('a', OPTIONS)).toBe('Primera')
  })
  it('muestra la etiqueta de la opción vacía cuando existe', () => {
    expect(pickerLabel('', OPTIONS)).toBe('Todas')
  })
  it('usa el placeholder cuando el valor no coincide con ninguna opción', () => {
    expect(pickerLabel('x', OPTIONS, 'Elige una')).toBe('Elige una')
  })
  it('usa "Elegir" cuando no hay coincidencia ni placeholder', () => {
    expect(pickerLabel('x', OPTIONS)).toBe('Elegir')
  })
  it('con lista vacía usa el placeholder', () => {
    expect(pickerLabel('', [], 'Sin opciones')).toBe('Sin opciones')
  })
})
