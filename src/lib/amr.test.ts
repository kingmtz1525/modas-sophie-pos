import { describe, expect, it } from 'vitest'
import { amrHasPassword } from './amr'

describe('amrHasPassword', () => {
  it('acepta el formato real de Supabase (objetos con method)', () => {
    expect(amrHasPassword([{ method: 'password', timestamp: 1640991600 }])).toBe(true)
  })

  it('acepta el formato RFC 8176 de cadenas', () => {
    expect(amrHasPassword(['password'])).toBe(true)
  })

  it('rechaza sesiones sin contraseña (PIN/magiclink, Google)', () => {
    expect(amrHasPassword([{ method: 'magiclink', timestamp: 1640991600 }])).toBe(false)
    expect(amrHasPassword([{ method: 'oauth', timestamp: 1640991600 }])).toBe(false)
    expect(amrHasPassword(['otp'])).toBe(false)
  })

  it('rechaza valores ausentes o mal formados', () => {
    expect(amrHasPassword(undefined)).toBe(false)
    expect(amrHasPassword(null)).toBe(false)
    expect(amrHasPassword('password')).toBe(false)
    expect(amrHasPassword([null, 42, {}, { method: 42 }])).toBe(false)
  })
})
