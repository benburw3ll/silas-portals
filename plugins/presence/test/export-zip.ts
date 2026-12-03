// Synthetic Find My exports for the body's tests (#1377): item plists in the exporter's shape and
// a zip around them, stored or deflated. Every byte is made up here; no real key or name.

const base64 = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))

/** `n` bytes counting up from `from`: made up, and easy to tell apart. */
export const bytes = (n: number, from: number) =>
  Uint8Array.from({ length: n }, (_, i) => (from + i) % 256)

const plist = (body: string) =>
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${body}
</plist>
`

const keyData = (b: Uint8Array) =>
  `<dict><key>key</key><dict><key>data</key><data>\n${base64(b)}\n</data></dict></dict>`

export interface Beacon {
  identifier: string
  /** The key's first byte: each beacon's bytes differ. */
  seed: number
}

/** The private key as the plist holds it (85 bytes); the import keeps the last 28. */
export const privateBytes = (b: Beacon) => bytes(85, b.seed)

/** An OwnedBeacons plist, as the exporter writes it. */
export function itemPlist(b: Beacon): string {
  return plist(`<dict>
  <key>identifier</key><string>${b.identifier}</string>
  <key>model</key><string>Example1,1</string>
  <key>pairingDate</key><date>2026-01-02T03:04:05Z</date>
  <key>privateKey</key>${keyData(privateBytes(b))}
  <key>sharedSecret</key>${keyData(bytes(32, b.seed + 1))}
  <key>secondarySharedSecret</key>${keyData(bytes(32, b.seed + 2))}
</dict>`)
}

export const namingPlist = (identifier: string, name: string) =>
  plist(
    `<dict><key>associatedBeacon</key><string>${identifier}</string><key>name</key><string>${name}</string></dict>`,
  )

export const alignmentPlist = (index: number) =>
  plist(
    `<dict><key>lastIndexObservationDate</key><date>2026-01-03T00:00:00Z</date><key>lastIndexObserved</key><integer>${String(index)}</integer></dict>`,
  )

export interface ZipEntry {
  name: string
  text: string
  /** Deflated (method 8) rather than stored (method 0). */
  deflate?: boolean
}

async function deflateRaw(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  writer.write(data).catch(() => undefined)
  writer.close().catch(() => undefined)
  const reader = stream.readable.getReader()
  const parts: number[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(...value)
  }
  return Uint8Array.from(parts)
}

/** A zip of the entries: local headers, then the central directory and its end record. */
export async function zip(entries: readonly ZipEntry[]): Promise<Uint8Array<ArrayBuffer>> {
  const enc = new TextEncoder()
  const locals: Uint8Array[] = []
  const centrals: Uint8Array[] = []
  let offset = 0
  for (const e of entries) {
    const name = enc.encode(e.name)
    const raw = enc.encode(e.text)
    const data = e.deflate === true ? await deflateRaw(raw) : raw
    const method = e.deflate === true ? 8 : 0
    const local = new Uint8Array(30 + name.length + data.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(8, method, true)
    lv.setUint32(18, data.length, true)
    lv.setUint32(22, raw.length, true)
    lv.setUint16(26, name.length, true)
    local.set(name, 30)
    local.set(data, 30 + name.length)
    const central = new Uint8Array(46 + name.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(10, method, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, raw.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    central.set(name, 46)
    locals.push(local)
    centrals.push(central)
    offset += local.length
  }
  const size = centrals.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, entries.length, true)
  ev.setUint16(10, entries.length, true)
  ev.setUint32(12, size, true)
  ev.setUint32(16, offset, true)
  const parts = [...locals, ...centrals, end]
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}

/** The base64 the import sends for a beacon's private key: its last 28 bytes. */
export const privateKeyOf = (b: Beacon) => base64(privateBytes(b).slice(-28))
