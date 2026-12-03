// The Find My export, read here in the body and nowhere else (#1377, ADR-0084 decision 8): the
// OpenTagViewer exporter's zip, or the item plists inside it. Only each item's key material and
// its name come out of it; the file's bytes stay in this module's locals, never in state, a
// request, storage or a log. The zip's central directory is read here (stored or deflated entries,
// through the browser's DecompressionStream), and each plist with DOMParser: no dependency.
import { ItemKey } from '../contract.ts'

/** The most bytes one pick may hold, its files together: an export is a few kilobytes. */
export const MAX_FILE_BYTES = 5 * 1024 * 1024
/** The most files one pick may hold. */
export const MAX_FILES = 64
/** The largest zip entry read, before and while it is inflated. */
export const MAX_ENTRY_BYTES = 64 * 1024
/** The most entries a zip may list. */
export const MAX_ENTRIES = 400

/** One item found in the export: its name (outside text) and its key material. */
export interface FoundItem {
  name: string
  key: ItemKey
}

export type ExportRead =
  /** `unread`: item files that didn't read, so their items are left out. */
  | { ok: true; items: FoundItem[]; unread: number }
  /** The whole pick was refused, with the plain line that says why. */
  | { ok: false; why: string }

/** A file the owner picked: its name and its bytes. */
export interface PickedFile {
  name: string
  bytes: Uint8Array<ArrayBuffer>
}

/** Stops the whole read with a plain line. */
class Refused extends Error {}
/** One file or entry that doesn't read: counted, and the rest go on. */
class Unreadable extends Error {}

export const TOO_BIG = 'That pick is over 64 files or 5 MB: an export of item keys is far smaller.'
export const BINARY = "This export holds binary plists, which can't be read here yet."
const TOO_MANY = 'That zip lists more than 400 files: an export of item keys holds fewer.'
const BIG_ENTRY = "A file in that zip is over 64 KB: an item's keys are far smaller."
const NOT_AN_EXPORT = "That file couldn't be read as an export."

/** Whether a pick, by its files' sizes, is too big to read: checked before anything is read. */
export const pickTooBig = (sizes: readonly number[]): boolean =>
  sizes.length > MAX_FILES || sizes.reduce((sum, size) => sum + size, 0) > MAX_FILE_BYTES

/**
 * An item's name from the export without control or direction characters, so a name (outside
 * text) can't reverse how it or the list reads.
 */
export const plainName = (name: string): string =>
  name.replaceAll(/[\p{Cc}\u202A-\u202E\u2066-\u2069]/gu, '')

type Plist = string | number | boolean | Date | Uint8Array | Plist[] | { [key: string]: Plist }
type PlistDict = Record<string, Plist>

// ---- plists ----

const isDict = (v: Plist | undefined): v is PlistDict =>
  typeof v === 'object' && !(v instanceof Date) && !(v instanceof Uint8Array) && !Array.isArray(v)

/** A value down a path of dictionary keys, or undefined. */
function at(v: Plist | undefined, ...path: string[]): Plist | undefined {
  let cur = v
  for (const key of path) {
    if (!isDict(cur) || !Object.hasOwn(cur, key)) return undefined
    cur = cur[key]
  }
  return cur
}

function base64Bytes(text: string): Uint8Array {
  try {
    return Uint8Array.from(atob(text.replace(/\s+/g, '')), (c) => c.charCodeAt(0))
  } catch {
    throw new Unreadable()
  }
}

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''))

function valueOf(el: Element, depth: number): Plist {
  if (depth > 32) throw new Unreadable()
  const text = el.textContent
  switch (el.tagName) {
    case 'dict': {
      // No prototype: a key the file names (even `__proto__`) is only ever its own entry.
      const out = Object.create(null) as PlistDict
      const kids = Array.from(el.children)
      if (kids.length % 2 !== 0) throw new Unreadable()
      for (let i = 0; i < kids.length; i += 2) {
        const key = kids[i]
        const value = kids[i + 1]
        if (key?.tagName !== 'key' || value === undefined) throw new Unreadable()
        out[key.textContent] = valueOf(value, depth + 1)
      }
      return out
    }
    case 'array':
      return Array.from(el.children, (c) => valueOf(c, depth + 1))
    case 'string':
      return text
    case 'integer':
      if (!/^\s*-?\d+\s*$/.test(text)) throw new Unreadable()
      return Number(text)
    case 'real':
      return Number(text)
    case 'true':
      return true
    case 'false':
      return false
    case 'date': {
      const d = new Date(text.trim())
      if (Number.isNaN(d.getTime())) throw new Unreadable()
      return d
    }
    case 'data':
      return base64Bytes(text)
    default:
      throw new Unreadable()
  }
}

const BPLIST = [0x62, 0x70, 0x6c, 0x69, 0x73, 0x74, 0x30, 0x30] // "bplist00"

/** An XML plist's value. A binary plist refuses the whole read; anything else odd is unreadable. */
function readPlist(bytes: Uint8Array): Plist {
  if (BPLIST.every((b, i) => bytes[i] === b)) throw new Refused(BINARY)
  const text = new TextDecoder().decode(bytes)
  // No document type with declarations of its own, and no entity: nothing in the file expands.
  if (/<!ENTITY/i.test(text) || /<!DOCTYPE[^>]*\[/i.test(text)) throw new Unreadable()
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length > 0) throw new Unreadable()
  const root = doc.documentElement
  const top = root.tagName === 'plist' ? root.firstElementChild : null
  if (top === null) throw new Unreadable()
  return valueOf(top, 0)
}

function bytesAt(v: Plist | undefined): Uint8Array {
  if (!(v instanceof Uint8Array)) throw new Unreadable()
  return v
}

interface Alignment {
  at: string
  index: number
}

/** An item plist's key material, checked as `presence.importItems` checks it. */
function keyOf(p: Plist, alignment: Alignment | undefined): ItemKey {
  const priv = bytesAt(at(p, 'privateKey', 'key', 'data'))
  if (priv.length < 28) throw new Unreadable()
  // An AirTag's second secret, or an Apple device's.
  const secondary =
    at(p, 'secondarySharedSecret', 'key', 'data') ??
    at(p, 'secureLocationsSharedSecret', 'key', 'data')
  const paired = at(p, 'pairingDate')
  if (!(paired instanceof Date)) throw new Unreadable()
  const identifier = at(p, 'identifier')
  const model = at(p, 'model')
  const parsed = ItemKey.safeParse({
    privateKey: toBase64(priv.slice(-28)),
    sharedSecret: toBase64(bytesAt(at(p, 'sharedSecret', 'key', 'data'))),
    secondarySharedSecret: toBase64(bytesAt(secondary)),
    pairedAt: paired.toISOString(),
    // Outside text: kept only in the shape a key may carry it, else left out.
    identifier:
      typeof identifier === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(identifier) ? identifier : null,
    model: typeof model === 'string' && /^[A-Za-z0-9 ,._-]{0,40}$/.test(model) ? model : null,
    alignedAt: alignment?.at ?? null,
    alignedIndex: alignment?.index ?? null,
  })
  if (!parsed.success) throw new Unreadable()
  return parsed.data
}

/** A key alignment record, or undefined when it doesn't read: the item comes in without one. */
function alignmentOf(p: Plist | undefined): Alignment | undefined {
  const date = at(p, 'lastIndexObservationDate')
  const index = at(p, 'lastIndexObserved')
  if (!(date instanceof Date) || typeof index !== 'number') return undefined
  if (!Number.isInteger(index) || index < 0 || index > 10_000_000) return undefined
  return { at: date.toISOString(), index }
}

// ---- the zip ----

interface Entry {
  name: string
  flags: number
  method: number
  packed: number
  size: number
  local: number
}

const SIG_END = 0x06054b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50

const isZip = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && (b[2] === 3 || b[2] === 5)

/** The zip's central directory: every entry's name, method, sizes and where its data is. */
function entriesOf(bytes: Uint8Array<ArrayBuffer>): Entry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const names = new TextDecoder()
  // The end record is the last 22 bytes, or up to 64 KB before that when the zip has a comment.
  let end = -1
  for (let p = bytes.length - 22; p >= Math.max(0, bytes.length - 22 - 0xffff); p--) {
    if (view.getUint32(p, true) === SIG_END) {
      end = p
      break
    }
  }
  if (end < 0) throw new Refused(NOT_AN_EXPORT)
  const count = view.getUint16(end + 10, true)
  if (count > MAX_ENTRIES) throw new Refused(TOO_MANY)
  const entries: Entry[] = []
  let p = view.getUint32(end + 16, true)
  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== SIG_CENTRAL) throw new Refused(NOT_AN_EXPORT)
    const nameLength = view.getUint16(p + 28, true)
    entries.push({
      flags: view.getUint16(p + 8, true),
      method: view.getUint16(p + 10, true),
      packed: view.getUint32(p + 20, true),
      size: view.getUint32(p + 24, true),
      local: view.getUint32(p + 42, true),
      name: names.decode(bytes.subarray(p + 46, p + 46 + nameLength)),
    })
    p += 46 + nameLength + view.getUint16(p + 30, true) + view.getUint16(p + 32, true)
  }
  return entries
}

/** Inflates raw deflate, stopping past `limit` bytes. */
async function inflate(packed: Uint8Array<ArrayBuffer>, limit: number): Promise<Uint8Array> {
  const stream = new DecompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  // Read while it writes: the stream holds little, so waiting on the write first would stall.
  writer.write(packed).catch(() => undefined)
  writer.close().catch(() => undefined)
  const reader = stream.readable.getReader()
  const parts: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read().catch(() => {
      throw new Unreadable()
    })
    if (done) break
    total += value.length
    if (total > limit) {
      await reader.cancel().catch(() => undefined)
      throw new Refused(BIG_ENTRY)
    }
    parts.push(value)
  }
  const out = new Uint8Array(total)
  let p = 0
  for (const part of parts) {
    out.set(part, p)
    p += part.length
  }
  return out
}

/** One entry's bytes: stored or deflated, at most MAX_ENTRY_BYTES. */
async function entryBytes(bytes: Uint8Array<ArrayBuffer>, e: Entry): Promise<Uint8Array> {
  if (e.size > MAX_ENTRY_BYTES || e.packed > MAX_ENTRY_BYTES) throw new Refused(BIG_ENTRY)
  // Bit 0: the entry is encrypted, which no export is.
  if ((e.flags & 1) !== 0) throw new Unreadable()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint32(e.local, true) !== SIG_LOCAL) throw new Unreadable()
  const start =
    e.local + 30 + view.getUint16(e.local + 26, true) + view.getUint16(e.local + 28, true)
  if (start + e.packed > bytes.length) throw new Unreadable()
  const packed = bytes.subarray(start, start + e.packed)
  if (e.method === 0) return packed
  if (e.method === 8) return inflate(packed, MAX_ENTRY_BYTES)
  throw new Unreadable()
}

const OWNED = /(?:^|\/)OwnedBeacons\/([^/]+)\.plist$/
const NAMING = /(?:^|\/)BeaconNamingRecord\/([^/]+)\/[^/]+\.plist$/
const ALIGNMENT = /(?:^|\/)KeyAlignmentRecords\/([^/]+)\/[^/]+\.plist$/
/** A Mac's resource-fork copies (`__MACOSX/`, `._name`): never an item. */
const SHADOW = /(?:^|\/)(?:__MACOSX\/|\._)/

/** A readable plist's value, or undefined: naming and alignment records are optional. */
async function optional(bytes: Uint8Array<ArrayBuffer>, e: Entry): Promise<Plist | undefined> {
  try {
    return readPlist(await entryBytes(bytes, e))
  } catch (err) {
    if (err instanceof Refused) throw err
    return undefined
  }
}

interface Raw {
  /** The name the export gives it, or null. */
  name: string | null
  /** The key, or null when the item file didn't read. */
  key: ItemKey | null
}

/** The zip's items: each OwnedBeacons plist, its naming record's name and its alignment. */
async function zipItems(bytes: Uint8Array<ArrayBuffer>): Promise<Raw[]> {
  const entries = entriesOf(bytes).filter((e) => !SHADOW.test(e.name))
  const names = new Map<string, string>()
  const alignments = new Map<string, Alignment>()
  for (const e of entries) {
    const naming = NAMING.exec(e.name)?.[1]
    if (naming !== undefined) {
      const p = await optional(bytes, e)
      const beacon = at(p, 'associatedBeacon')
      const name = at(p, 'name')
      const id = typeof beacon === 'string' ? beacon : naming
      if (typeof name === 'string' && name.trim() !== '' && !names.has(id)) names.set(id, name)
      continue
    }
    const aligned = ALIGNMENT.exec(e.name)?.[1]
    if (aligned !== undefined) {
      const p = await optional(bytes, e)
      const a = alignmentOf(p)
      const beacon = at(p, 'beaconIdentifier')
      if (a !== undefined) alignments.set(typeof beacon === 'string' ? beacon : aligned, a)
    }
  }
  const out: Raw[] = []
  for (const e of entries) {
    const file = OWNED.exec(e.name)?.[1]
    if (file === undefined) continue
    try {
      const p = readPlist(await entryBytes(bytes, e))
      const identifier = at(p, 'identifier')
      const id = typeof identifier === 'string' ? identifier : file
      out.push({
        name: names.get(id) ?? names.get(file) ?? null,
        key: keyOf(p, alignments.get(id) ?? alignments.get(file)),
      })
    } catch (err) {
      if (err instanceof Refused) throw err
      out.push({ name: null, key: null })
    }
  }
  return out
}

/** A loose item plist: one item, named after the file. */
function looseItem(file: PickedFile): Raw {
  const name = file.name.replace(/\.plist$/i, '').trim()
  try {
    return { name: name === '' ? null : name, key: keyOf(readPlist(file.bytes), undefined) }
  } catch (err) {
    if (err instanceof Refused) throw err
    return { name: null, key: null }
  }
}

/**
 * Reads the files the owner picked: each zip's items and each loose plist's. An item with no
 * name becomes "Item 1", "Item 2"; an item found twice (by its identifier) comes once.
 */
export async function readExport(files: readonly PickedFile[]): Promise<ExportRead> {
  try {
    if (pickTooBig(files.map((f) => f.bytes.length))) throw new Refused(TOO_BIG)
    const raw: Raw[] = []
    for (const file of files) {
      if (isZip(file.bytes)) raw.push(...(await zipItems(file.bytes)))
      else if (/\.zip$/i.test(file.name)) throw new Refused(NOT_AN_EXPORT)
      else raw.push(looseItem(file))
    }
    const seen = new Set<string>()
    const items: FoundItem[] = []
    let unnamed = 0
    for (const r of raw) {
      if (r.key === null) continue
      if (r.key.identifier !== null) {
        if (seen.has(r.key.identifier)) continue
        seen.add(r.key.identifier)
      }
      const name = plainName(r.name ?? '')
        .trim()
        .slice(0, 200)
      items.push({ name: name === '' ? `Item ${String(++unnamed)}` : name, key: r.key })
    }
    return { ok: true, items, unread: raw.filter((r) => r.key === null).length }
  } catch (err) {
    if (err instanceof Refused) return { ok: false, why: err.message }
    // A zip whose directory points past its end.
    if (err instanceof RangeError || err instanceof Unreadable) {
      return { ok: false, why: NOT_AN_EXPORT }
    }
    throw err
  }
}
