// Genera los íconos de la PWA (192 y 512 px) antes de compilar, para no guardar archivos binarios en el repositorio.
// Ícono neutro con "POS" (no es el logotipo de Modas Sophie; cámbialo cuando tengas el logotipo autorizado).
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const FONT = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}
const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

function icon(size) {
  const bg = [0x9d, 0x17, 0x4d], fg = [255, 255, 255]
  const scale = Math.floor((size * 0.62) / 17)
  const w = 17 * scale, h = 7 * scale, x0 = Math.floor((size - w) / 2), y0 = Math.floor((size - h) / 2)
  const raw = Buffer.alloc(size * (size * 3 + 1))
  for (let y = 0; y < size; y++) {
    const row = y * (size * 3 + 1)
    raw[row] = 0
    for (let x = 0; x < size; x++) {
      let on = false
      const gx = x - x0, gy = y - y0
      if (gx >= 0 && gx < w && gy >= 0 && gy < h) {
        const cell = Math.floor(gx / scale), letter = Math.floor(cell / 6), col = cell % 6
        if (letter < 3 && col < 5) on = FONT['POS'[letter]][Math.floor(gy / scale)][col] === '1'
      }
      const c = on ? fg : bg
      raw.set(c, row + 1 + x * 3)
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

mkdirSync('public', { recursive: true })
for (const s of [192, 512]) writeFileSync(`public/pwa-${s}.png`, icon(s))
console.log('Íconos PWA generados')
