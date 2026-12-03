import { describe, expect, it } from 'vitest'
import { errText, isNetworkError } from './errors'

describe('isNetworkError', () => {
  it('reconoce los fallos de red del navegador', () => {
    expect(isNetworkError(new Error('Failed to fetch'))).toBe(true)
    expect(isNetworkError(new Error('NetworkError when attempting to fetch resource.'))).toBe(true)
    expect(isNetworkError(new Error('Load failed'))).toBe(true)
    expect(isNetworkError(new Error('La operación tardó demasiado. Revisa tu conexión.'))).toBe(true)
  })

  it('no marca como red los errores de negocio', () => {
    expect(isNetworkError(new Error('La compra ya está anulada'))).toBe(false)
    expect(isNetworkError(new Error('duplicate key value violates unique constraint'))).toBe(false)
    expect(isNetworkError(null)).toBe(false)
    expect(isNetworkError('Failed to fetch')).toBe(false)
  })
})

describe('errText', () => {
  it('traduce los errores de red a un mensaje claro', () => {
    expect(errText(new Error('Failed to fetch'))).toBe('Sin conexión con el servidor. Revisa tu internet.')
  })

  it('traduce credenciales incorrectas', () => {
    expect(errText(new Error('Invalid login credentials'))).toBe('Correo o contraseña incorrectos')
  })

  it('no muestra el texto técnico de la base de datos', () => {
    expect(errText(new Error('duplicate key value violates unique constraint "ux_x"'))).toBe('Ya existe un registro igual')
    expect(errText(new Error('relation "sales" does not exist'))).toBe('No se pudo completar la operación. Intenta de nuevo.')
  })

  it('deja pasar tal cual los mensajes del servidor en español', () => {
    expect(errText(new Error('La compra ya está anulada'))).toBe('La compra ya está anulada')
  })
})
