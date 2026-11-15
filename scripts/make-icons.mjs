// Genera los íconos PNG de la PWA (192 y 512 px) sin dependencias. Se ejecuta antes de compilar.
import { mkdirSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib'

const GLYPHS = {
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
}
const BG = [0x9d, 0x17, 0x4d]
const FG = [255, 255, 255]

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0); out.write(type, 4, 'ascii'); data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}
function makePng(size) {
  const text = 'POS', cols = text.length * 5 + (text.length - 1), rows = 7
  const scale = Math.floor((size * 0.68) / cols)
  const x0 = Math.floor((size - cols * scale) / 2), y0 = Math.floor((size - rows * scale) / 2)
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0
    for (let x = 0; x < size; x++) {
      let on = false
      const gx = Math.floor((x - x0) / scale), gy = Math.floor((y - y0) / scale)
      if (gx >= 0 && gx < cols && gy >= 0 && gy < rows) {
        const letter = Math.floor(gx / 6), cx = gx % 6
        on = cx < 5 && GLYPHS[text[letter]][gy][cx] === '1'
      }
      const c = on ? FG : BG, i = y * (size * 3 + 1) + 1 + x * 3
      raw[i] = c[0]; raw[i + 1] = c[1]; raw[i + 2] = c[2]
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}
mkdirSync('public', { recursive: true })
for (const s of [192, 512]) writeFileSync(`public/pwa-${s}.png`, makePng(s))
console.log('Íconos PWA generados')
