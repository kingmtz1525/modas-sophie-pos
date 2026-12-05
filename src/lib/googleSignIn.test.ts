import { describe, expect, it } from 'vitest'
import { GOOGLE_GENERIC_ERROR, GOOGLE_NOT_REGISTERED, parseOAuthReturn } from './googleSignIn'

describe('parseOAuthReturn', () => {
  it('devuelve null cuando no hay error en la URL', () => {
    expect(parseOAuthReturn('')).toBeNull()
    expect(parseOAuthReturn('?foo=bar', '#access_token=xyz')).toBeNull()
  })
  it('cuenta de Google sin empleado creado (signup_disabled) en query', () => {
    expect(parseOAuthReturn('?error=access_denied&error_code=signup_disabled')).toBe(GOOGLE_NOT_REGISTERED)
  })
  it('cuenta de Google sin empleado creado (signup_disabled) solo en el fragmento', () => {
    expect(parseOAuthReturn('', '#error=access_denied&error_code=signup_disabled')).toBe(GOOGLE_NOT_REGISTERED)
  })
  it('access_denied sin código da el mensaje genérico', () => {
    expect(parseOAuthReturn('?error=access_denied')).toBe(GOOGLE_GENERIC_ERROR)
  })
  it('otro error_code da el mensaje genérico', () => {
    expect(parseOAuthReturn('?error=server_error&error_code=unexpected_failure')).toBe(GOOGLE_GENERIC_ERROR)
  })
  it('mezcla query y fragmento: error en uno, código en el otro', () => {
    expect(parseOAuthReturn('?error=access_denied', '#error_code=signup_disabled')).toBe(GOOGLE_NOT_REGISTERED)
  })
  it('ignora error_description sin error', () => {
    expect(parseOAuthReturn('?error_description=Signups+not+allowed')).toBeNull()
  })
})
