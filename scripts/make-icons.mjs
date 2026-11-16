// Genera los íconos PNG de la PWA (192 y 512) durante la compilación, sin dependencias externas.
// Ícono neutro "POS"; para usar el logotipo oficial, reemplaza public/pwa-192.png y public/pwa-512.png (y quita este paso).
import { deflateSync } from 'node:zlib'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'

const FONT = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}
const BG = [0x9d, 0x17, 0x4d]
const FG = [255, 255, 255]

const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const t = Buffer.from(type), len = Buffer.alloc(4), crc = Buffer.alloc(4)
  len.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([t, data])))
  return Buffer.concat([len, t, data, crc])
}

function icon(size) {
  const cell = Math.floor((size * 0.6) / 17)
  const x0 = Math.floor((size - cell * 17) / 2), y0 = Math.floor((size - cell * 7) / 2)
  const raw = Buffer.alloc(size * (size * 3 + 1))
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0
    for (let x = 0; x < size; x++) {
      let on = false
      const cx = Math.floor((x - x0) / cell), cy = Math.floor((y - y0) / cell)
      if (x >= x0 && y >= y0 && cy >= 0 && cy < 7 && cx >= 0 && cx < 17) {
        const letter = Math.floor(cx / 6), col = cx % 6
        on = col < 5 && letter < 3 && FONT['POS'[letter]][cy][col] === '1'
      }
      const o = y * (size * 3 + 1) + 1 + x * 3
      const px = on ? FG : BG
      raw[o] = px[0]; raw[o + 1] = px[1]; raw[o + 2] = px[2]
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

mkdirSync('public', { recursive: true })
for (const s of [192, 512]) {
  const file = `public/pwa-${s}.png`
  if (!existsSync(file)) writeFileSync(file, icon(s))
}
