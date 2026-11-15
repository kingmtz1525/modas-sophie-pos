// Genera los íconos de la app (PWA) al compilar, sin dependencias: PNG con el texto "POS" sobre el color de la marca.
// Si ya existen en public/, no los toca (así puedes reemplazarlos por tu logotipo oficial cuando lo tengas).
import { deflateSync } from 'node:zlib'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const BG = [157, 23, 77]
const FG = [255, 255, 255]
const FONT = { // letras 5x7
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function png(size) {
  const cell = Math.floor(size / 26) // 3 letras de 5 + 2 espacios = 17 columnas
  const textW = 17 * cell, textH = 7 * cell
  const x0 = Math.floor((size - textW) / 2), y0 = Math.floor((size - textH) / 2)
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0
    for (let x = 0; x < size; x++) {
      let on = false
      const gx = Math.floor((x - x0) / cell), gy = Math.floor((y - y0) / cell)
      if (x >= x0 && y >= y0 && gy >= 0 && gy < 7 && gx >= 0 && gx < 17) {
        const letter = 'POS'[Math.floor(gx / 6)]
        const col = gx % 6
        if (letter && col < 5) on = FONT[letter][gy][col] === '1'
      }
      const c = on ? FG : BG
      const i = y * (size * 3 + 1) + 1 + x * 3
      raw[i] = c[0]; raw[i + 1] = c[1]; raw[i + 2] = c[2]
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
mkdirSync('public', { recursive: true })
for (const size of [192, 512]) {
  const file = `public/pwa-${size}.png`
  if (!existsSync(file)) writeFileSync(file, png(size))
}
