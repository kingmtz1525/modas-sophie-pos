import { describe, expect, it } from 'vitest'
import { ANY_CODE_PAUSE_MS, SAME_CODE_PAUSE_MS, cleanScannedCode, shouldAcceptScan } from './barcode'

describe('cleanScannedCode', () => {
  it('quita espacios y saltos de sobra', () => {
    expect(cleanScannedCode('  7501234567890\n')).toBe('7501234567890')
    expect(cleanScannedCode('ABC-123')).toBe('ABC-123')
  })
})

describe('shouldAcceptScan', () => {
  it('acepta la primera lectura y rechaza códigos vacíos', () => {
    expect(shouldAcceptScan(null, '7501234567890', 1000)).toBe(true)
    expect(shouldAcceptScan(null, '', 1000)).toBe(false)
  })

  it('el mismo código frente a la cámara no se repite hasta pasar la pausa', () => {
    const last = { code: '7501234567890', at: 1000 }
    expect(shouldAcceptScan(last, '7501234567890', 1000 + SAME_CODE_PAUSE_MS - 1)).toBe(false)
    expect(shouldAcceptScan(last, '7501234567890', 1000 + SAME_CODE_PAUSE_MS)).toBe(true)
  })

  it('un código distinto se acepta casi de inmediato, pero no en el mismo instante', () => {
    const last = { code: '7501234567890', at: 1000 }
    expect(shouldAcceptScan(last, '7509876543210', 1000 + ANY_CODE_PAUSE_MS - 1)).toBe(false)
    expect(shouldAcceptScan(last, '7509876543210', 1000 + ANY_CODE_PAUSE_MS)).toBe(true)
  })
})
