/** Opción de un selector con el estilo de la app (PickerField). */
export interface PickerOption { value: string; label: string }

/** Etiqueta que muestra el selector cerrado: la opción elegida, o el
 *  placeholder cuando el valor no coincide con ninguna opción. */
export function pickerLabel(value: string, options: PickerOption[], placeholder?: string): string {
  return options.find((o) => o.value === value)?.label ?? placeholder ?? 'Elegir'
}
