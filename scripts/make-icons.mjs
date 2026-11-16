// Genera los íconos de la PWA (public/pwa-192.png y pwa-512.png) sin dependencias externas.
// Se ejecuta automáticamente antes de "npm run dev" y "npm run build". Sustituye por tus propios íconos cuando quieras.
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'

const BG = [157, 23, 77]
const FONT = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}

function crc32(buf) {
  let crc = 0xffffffff
  for (const b of buf) { crc ^= b; for (let k = 0; k < 8; k++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1 }
  return (crc ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
function png(size) {
  const scale = Math.floor((size * 0.62) / 17)
  const x0 = Math.floor((size - 17 * scale) / 2), y0 = Math.floor((size - 7 * scale) / 2)
  const rows = []
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 3)
    for (let x = 0; x < size; x++) {
      let on = false
      const gx = Math.floor((x - x0) / scale), gy = Math.floor((y - y0) / scale)
      if (x >= x0 && y >= y0 && gx >= 0 && gx < 17 && gy >= 0 && gy < 7) {
        const letter = 'POS'[Math.floor(gx / 6)], col = gx % 6
        on = col < 5 && FONT[letter][gy][col] === '1'
      }
      const c = on ? [255, 255, 255] : BG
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
