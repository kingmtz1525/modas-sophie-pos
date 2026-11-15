// Genera los íconos de la PWA (public/pwa-192.png y pwa-512.png) sin dependencias. Se ejecuta antes de compilar.
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const FONT = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}
function png(size) {
  const bg = [0x9d, 0x17, 0x4d], fg = [255, 255, 255]
  const scale = Math.floor((size * 0.62) / 17)
  const w = 17 * scale, h = 7 * scale, x0 = Math.floor((size - w) / 2), y0 = Math.floor((size - h) / 2)
  const rows = []
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3)
    for (let x = 0; x < size; x++) {
      let on = false
      const gx = Math.floor((x - x0) / scale), gy = Math.floor((y - y0) / scale)
      if (x >= x0 && x < x0 + w && y >= y0 && y < y0 + h) {
        const letter = Math.floor(gx / 6), col = gx % 6
        if (letter < 3 && col < 5) on = FONT['POS'[letter]][gy][col] === '1'
      }
      const c = on ? fg : bg
      row[1 + x * 3] = c[0]; row[2 + x * 3] = c[1]; row[3 + x * 3] = c[2]
    }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}
mkdirSync('public', { recursive: true })
for (const s of [192, 512]) writeFileSync(`public/pwa-${s}.png`, png(s))
