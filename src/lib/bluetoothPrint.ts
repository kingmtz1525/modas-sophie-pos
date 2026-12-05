// Impresión directa por Bluetooth desde la app (Web Bluetooth).
// Solo funciona con impresoras BLE (Bluetooth Low Energy) + ESC/POS —
// la Goojprt PT-210 es el modelo verificado — y solo en Chrome en Android,
// en la PWA instalada o en la APK (que es Chrome a pantalla completa).
// NO funciona dentro del navegador de Muse ni de otras apps (WebView).
// Las impresoras de Bluetooth clásico (la mayoría de las genéricas
// baratas) NO se pueden conectar por este camino: para esas está RawBT.

import { money } from './money'
import { EXCHANGE_POLICY, POLICY_HEADER, POLICY_LEAD, type TicketPdfData } from './ticketPdf'
import { withTimeout } from './timeout'

// Servicios GATT que usan las impresoras térmicas BLE conocidas:
// 0x18F0 (Munbyn, Rongta, genéricas), 0xFF00 (Goojprt PT-210),
// 49535343-… (puente serie ISSC, que usan varias genéricas baratas).
const SERVICE_18F0 = 0x18f0
const SERVICE_FF00 = 0xff00
const SERVICE_ISSC = '49535343-fe7d-4ae5-8fa9-9fafd205e455'
const CHAR_ISSC_TX = '49535343-8841-43f4-a8d4-ecbe34729bb3'

const PRINTER_KEY = 'msp.bt-printer'

// Tipos mínimos de Web Bluetooth (el proyecto no depende de
// @types/web-bluetooth; esto basta para conectar y escribir).
interface BtGattCharacteristic {
  properties: { write?: boolean; writeWithoutResponse?: boolean }
  writeValue(value: BufferSource): Promise<void>
  writeValueWithoutResponse?(value: BufferSource): Promise<void>
}
interface BtGattService {
  getCharacteristics(): Promise<BtGattCharacteristic[]>
  getCharacteristic(characteristic: string): Promise<BtGattCharacteristic>
}
interface BtGattServer {
  device: BtDevice
  connected: boolean
  connect(): Promise<BtGattServer>
  disconnect(): void
  getPrimaryService(service: number | string): Promise<BtGattService>
}
interface BtDevice {
  id: string
  name?: string | null
  gatt?: BtGattServer
  addEventListener(type: 'gattserverdisconnected', listener: () => void): void
}
interface Bt {
  getDevices(): Promise<BtDevice[]>
  requestDevice(options: {
    filters: { services: (number | string)[] }[]
    optionalServices?: (number | string)[]
  }): Promise<BtDevice>
}
declare global {
  interface Navigator {
    bluetooth?: Bt
  }
}

export function isBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && !!navigator.bluetooth
}

/** Nombre de la última impresora conectada (solo para mostrarlo). */
export function getSavedPrinterName(): string | null {
  try { return localStorage.getItem(PRINTER_KEY) } catch { return null }
}

// --- Codificación CP850 -------------------------------------------------
// La impresora recibe los acentos en la página de códigos 850 (latina):
// se le ordena con ESC t 2 y cada carácter se manda como su byte CP850.
// Lo que no está en CP850 se aproxima (la € no existe en CP850: "EUR").

const CP850_EXTRA: Record<string, number> = {
  'Ç': 0x80, 'ü': 0x81, 'é': 0x82, 'â': 0x83, 'ä': 0x84, 'à': 0x85, 'å': 0x86,
  'ç': 0x87, 'ê': 0x88, 'ë': 0x89, 'è': 0x8a, 'ï': 0x8b, 'î': 0x8c, 'ì': 0x8d,
  'Ä': 0x8e, 'Å': 0x8f, 'É': 0x90, 'æ': 0x91, 'Æ': 0x92, 'ô': 0x93, 'ö': 0x94,
  'ò': 0x95, 'û': 0x96, 'ù': 0x97, 'ÿ': 0x98, 'Ö': 0x99, 'Ü': 0x9a, 'ø': 0x9b,
  '£': 0x9c, 'Ø': 0x9d, 'á': 0xa0, 'í': 0xa1, 'ó': 0xa2, 'ú': 0xa3, 'ñ': 0xa4,
  'Ñ': 0xa5, 'ª': 0xa6, 'º': 0xa7, '¿': 0xa8, '®': 0xa9, '¡': 0xad, 'Á': 0xb5,
  'Â': 0xb6, 'À': 0xb7, '©': 0xb8, 'ã': 0xc6, 'Ã': 0xc7, 'Ê': 0xd2, 'Ë': 0xd3,
  'È': 0xd4, 'Í': 0xd6, 'Î': 0xd7, 'Ï': 0xd8, 'Ì': 0xde, 'Ó': 0xe0, 'ß': 0xe1,
  'Ô': 0xe2, 'Ò': 0xe3, 'õ': 0xe4, 'Õ': 0xe5, 'µ': 0xe6, 'þ': 0xe7, 'Þ': 0xe8,
  'Ú': 0xe9, 'Û': 0xea, 'Ù': 0xeb, 'ý': 0xec, 'Ý': 0xed, '°': 0xf8, '·': 0xfa,
  '¹': 0xfb, '³': 0xfc, '²': 0xfd,
}

/** Codifica texto a bytes CP850 (ASCII pasa tal cual; lo desconocido es '?'). */
export function encodeCp850(text: string): Uint8Array {
  const normalized = text.replace(/−/g, '-').replace(/€/g, 'EUR')
  const out = new Uint8Array(normalized.length)
  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i]
    const code = ch.charCodeAt(0)
    out[i] = code < 0x80 ? code : (CP850_EXTRA[ch] ?? 0x3f)
  }
  return out
}

// --- Armado del ticket ---------------------------------------------------

export type TicketWidth = '58' | '80'
const COLS: Record<TicketWidth, number> = { '58': 32, '80': 48 }

/** Parte una línea larga en trozos de hasta `cols` caracteres. */
function wrapLine(text: string, cols: number): string[] {
  if (text.length <= cols) return [text]
  const words = text.split(' ')
  const lines: string[] = []
  let cur = ''
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (next.length <= cols) { cur = next; continue }
    if (cur) lines.push(cur)
    // Una sola palabra más larga que la línea se corta en trozos.
    let rest = w
    while (rest.length > cols) { lines.push(rest.slice(0, cols)); rest = rest.slice(cols) }
    cur = rest
  }
  if (cur) lines.push(cur)
  return lines
}

interface Line { text: string; center?: boolean; bold?: boolean; big?: boolean }
interface Row { left: string; right: string; bold?: boolean }

/** Las líneas del ticket (mismo contenido que el ticket en pantalla y el
 *  PDF): el ancho 58 mm usa 32 columnas y el de 80 mm usa 48. Con
 *  `delivery` se agrega al final el bloque de nota de entrega (firma de
 *  quien entrega la mercancía), igual que en la impresión normal. */
export function buildTicketLines(d: TicketPdfData, width: TicketWidth, delivery = false): (Line | Row)[] {
  const cols = COLS[width]
  const out: (Line | Row)[] = []
  const sep: Line = { text: '-'.repeat(cols) }
  const addText = (text: string, opts: Partial<Line> = {}) => {
    for (const part of wrapLine(text, cols)) out.push({ text: part, ...opts })
  }
  const addRow = (left: string, right: string, bold = false) => {
    const maxLeft = cols - right.length - 1
    out.push({ left: left.length > maxLeft ? left.slice(0, Math.max(0, maxLeft)) : left, right, bold })
  }

  addText(d.businessName, { center: true, bold: true, big: true })
  addText(d.branchName, { center: true })
  if (d.branchAddress) addText(d.branchAddress, { center: true })
  if (d.businessPhone) addText(`Tel. ${d.businessPhone}`, { center: true })
  out.push(sep)
  addRow(`Ticket #${d.ticketNo}`, d.dateTime)
  addRow('Atendió:', d.cashier)
  if (d.customerName) addRow('Cliente:', d.customerName)
  out.push(sep)
  for (const l of d.items) {
    addText(l.description, { bold: true })
    addRow(
      `${l.quantity} x ${money(l.unitPrice)}${l.discount > 0 ? ` (-${money(l.discount)})` : ''}`,
      money(l.lineTotal),
    )
    out.push({ text: '' })
  }
  out.push(sep)
  addRow('Subtotal', money(d.subtotal))
  if (d.discount > 0) addRow('Descuento', `-${money(d.discount)}`)
  // La etiqueta completa no cabe en una sola línea de 32 columnas (58 mm):
  // va en su propio renglón y el importe a la derecha en el siguiente.
  if ((d.surcharge ?? 0) > 0) { addText('Comisión por pago con tarjeta'); addRow('', money(d.surcharge)) }
  addRow('TOTAL', money(d.total), true)
  for (const p of d.pays) addRow(`Pago ${p.method}`, money(p.amount))
  if (d.received !== null) addRow('Efectivo recibido', money(d.received))
  if (d.change !== null && d.change > 0) addRow('Cambio', money(d.change))
  if (d.credit > 0) addRow('A CRÉDITO (saldo)', money(d.credit), true)
  out.push(sep)
  addText('¡Gracias por su compra!', { center: true })
  // La política va enmarcada entre líneas y con título en negrita para que
  // no pase desapercibida en el papel (la térmica no imprime a color).
  // El plazo va en negrita en su propio renglón y hay un renglón en blanco
  // antes de las condiciones para que no se amontonen.
  out.push(sep)
  addText(POLICY_HEADER, { center: true, bold: true, big: true })
  addText(POLICY_LEAD, { center: true, bold: true })
  out.push({ text: '' })
  for (const line of EXCHANGE_POLICY) addText(line, { center: true })
  out.push(sep)
  if (delivery) {
    out.push(sep)
    addText(`NOTA DE ENTREGA - Folio #${d.ticketNo}`, { center: true, bold: true })
    const fill = (label: string) => `${label}${'_'.repeat(Math.max(0, cols - label.length))}`
    addText(fill('Entregó: '))
    addText(fill('Recibí conforme: '))
    addText(fill('Nombre y firma: '))
    addText('Fecha: ___/___/___')
  }
  return out
}

const ESC = 0x1b
const GS = 0x1d
const LF = 0x0a

/** Convierte el ticket a bytes ESC/POS listos para mandar a la impresora. */
export function buildTicketEscPos(d: TicketPdfData, width: TicketWidth, delivery = false): Uint8Array {
  const cols = COLS[width]
  const parts: Uint8Array[] = []
  const push = (...bytes: number[]) => parts.push(new Uint8Array(bytes))
  const pushText = (text: string) => parts.push(encodeCp850(text))
  const pushLine = (text: string) => { pushText(text); push(LF) }

  push(ESC, 0x40) // Inicializar
  push(ESC, 0x74, 0x02) // Página de códigos CP850 (acentos en español)
  for (const op of buildTicketLines(d, width, delivery)) {
    if ('left' in op) {
      const left = op.left
      const gap = Math.max(1, cols - left.length - op.right.length)
      if (op.bold) push(ESC, 0x45, 0x01)
      pushLine(left + ' '.repeat(gap) + op.right)
      if (op.bold) push(ESC, 0x45, 0x00)
      continue
    }
    if (op.big) push(GS, 0x21, 0x11) // Doble ancho y alto
    if (op.bold) push(ESC, 0x45, 0x01)
    push(ESC, 0x61, op.center ? 0x01 : 0x00) // Centrado o izquierda
    pushLine(op.text)
    push(ESC, 0x61, 0x00)
    if (op.bold) push(ESC, 0x45, 0x00)
    if (op.big) push(GS, 0x21, 0x00)
  }
  push(LF, LF, LF)
  push(GS, 0x56, 0x42, 0x00) // Avanzar y corte parcial
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** Parte los bytes en trozos para mandarlos por BLE sin saturar la impresora. */
export function chunkBytes(data: Uint8Array, size: number): Uint8Array[] {
  const chunks: Uint8Array[] = []
  for (let i = 0; i < data.length; i += size) chunks.push(data.slice(i, i + size))
  return chunks
}

// --- Conexión ------------------------------------------------------------

let cached: { device: BtDevice; char: BtGattCharacteristic } | null = null

function savePrinterName(device: BtDevice) {
  try { localStorage.setItem(PRINTER_KEY, device.name ?? 'Impresora Bluetooth') } catch { /* sin almacenamiento */ }
}

async function findWritableChar(server: BtGattServer): Promise<BtGattCharacteristic | null> {
  for (const serviceId of [SERVICE_18F0, SERVICE_FF00, SERVICE_ISSC]) {
    let service: BtGattService
    try { service = await server.getPrimaryService(serviceId) } catch { continue }
    try {
      if (serviceId === SERVICE_ISSC) {
        return await service.getCharacteristic(CHAR_ISSC_TX)
      }
      const chars = await service.getCharacteristics()
      const writable = chars.find((c) => c.properties.writeWithoutResponse || c.properties.write)
      if (writable) return writable
    } catch { /* este servicio no sirve para escribir; probar el siguiente */ }
  }
  return null
}

async function openDevice(device: BtDevice): Promise<BtGattCharacteristic | null> {
  if (!device.gatt) return null
  const server = await device.gatt.connect()
  const char = await findWritableChar(server)
  if (!char) { server.disconnect(); return null }
  device.addEventListener('gattserverdisconnected', () => { cached = null })
  savePrinterName(device)
  return char
}

/** Conecta con la impresora: primero intenta la ya autorizada (sin
 *  preguntar) y si no hay, abre el selector de Bluetooth de Chrome. */
export async function connectPrinter(): Promise<string> {
  const bt = navigator.bluetooth
  if (!bt) throw new Error('Este teléfono o navegador no permite Bluetooth directo.')
  if (cached?.device.gatt?.connected) return cached.device.name ?? 'Impresora Bluetooth'
  try {
    const devices = await bt.getDevices()
    for (const device of devices) {
      try {
        const char = await openDevice(device)
        if (char) { cached = { device, char }; return device.name ?? 'Impresora Bluetooth' }
      } catch { /* seguir con el siguiente dispositivo guardado */ }
    }
  } catch { /* getDevices no disponible: ir al selector */ }
  const device = await bt.requestDevice({
    filters: [{ services: [SERVICE_18F0] }, { services: [SERVICE_FF00] }],
    optionalServices: [SERVICE_ISSC, SERVICE_18F0, SERVICE_FF00],
  })
  const char = await openDevice(device)
  if (!char) throw new Error('La impresora se conectó pero no aceptó la impresión. Prueba con otro modelo.')
  cached = { device, char }
  return device.name ?? 'Impresora Bluetooth'
}

export function isPrinterConnected(): boolean {
  return !!cached?.device.gatt?.connected
}

export async function disconnectPrinter(): Promise<void> {
  try { cached?.device.gatt?.disconnect() } catch { /* ya desconectada */ }
  cached = null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function btErrorMessage(e: unknown): string {
  if (e instanceof DOMException) {
    if (e.name === 'NotFoundError') return 'No se eligió ninguna impresora.'
    if (e.name === 'NotAllowedError') return 'Se canceló el permiso de Bluetooth.'
    if (e.name === 'SecurityError') return 'Abre la app desde Chrome o desde el ícono instalado: ahí no se puede usar Bluetooth.'
  }
  const msg = e instanceof Error ? e.message : ''
  if (/disconnected|GATT|network/i.test(msg)) return 'No se pudo conectar con la impresora. Revisa que esté prendida y cerca del teléfono.'
  return msg || 'No se pudo imprimir por Bluetooth.'
}

/** Imprime el ticket por Bluetooth: conecta si hace falta y manda los
 *  bytes en trozos con una pausa corta entre cada uno. Con `delivery`
 *  imprime el ticket + el bloque de nota de entrega para firmar. */
export async function printTicketBluetooth(d: TicketPdfData, width: TicketWidth, delivery = false): Promise<string> {
  const run = async (): Promise<string> => {
    const name = await connectPrinter()
    if (!cached) throw new Error('No se pudo conectar con la impresora.')
    const bytes = buildTicketEscPos(d, width, delivery)
    for (const chunk of chunkBytes(bytes, 100)) {
      const char = cached.char
      if (char.properties.writeWithoutResponse && char.writeValueWithoutResponse) {
        await char.writeValueWithoutResponse(chunk as BufferSource)
      } else {
        await char.writeValue(chunk as BufferSource)
      }
      await sleep(30)
    }
    return name
  }
  try {
    return await withTimeout(run(), 30000, 'La impresión por Bluetooth')
  } catch (e) {
    throw new Error(btErrorMessage(e), { cause: e })
  }
}
