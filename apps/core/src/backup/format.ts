// The sealed-file format of encrypted backups (ADR-0021). Every file a backup writes, a snapshot or
// a blob, is one sealed file:
//   - a clear header of 46 bytes: "SPBK", the format version (1), what the file holds (1 for a
//     snapshot, 2 for a blob), a random 32-byte salt that is new for every file, and the 8-byte
//     key id of the master key that sealed it;
//   - then the plaintext in chunks of 64 KiB, each sealed with AES-256-GCM and its own 16-byte tag.
// A file's key is HKDF-SHA-256 of the master key, its salt and a label per kind, so the master key
// never encrypts bulk data and no two files share a key. A chunk's nonce is its number, and its
// additional data is the header, its number and whether it is the last one: a chunk can't be moved
// or dropped, a file can't be cut short or added to, and the header can't be changed. An empty
// file is one empty last chunk. A reader hands out a chunk's plaintext only after its tag checks.
// Nothing here logs, and no error carries a key.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  hkdfSync,
  randomBytes,
  randomUUID,
} from 'node:crypto'
import { createReadStream } from 'node:fs'
import { open, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'

const MAGIC = Buffer.from('SPBK', 'ascii')
export const FORMAT_VERSION = 1
const KIND_BYTE = { snapshot: 1, blob: 2 } as const
export type SealedKind = keyof typeof KIND_BYTE
const SALT_BYTES = 32
const KEY_ID_BYTES = 8
export const HEADER_BYTES = MAGIC.length + 2 + SALT_BYTES + KEY_ID_BYTES
export const CHUNK_BYTES = 64 * 1024
const TAG_BYTES = 16
const SEALED_CHUNK_BYTES = CHUNK_BYTES + TAG_BYTES

/** HKDF labels: a file's key per kind, the key id and the blob names each have their own. */
const LABELS = {
  snapshot: 'silas-portals backup v1: snapshot',
  blob: 'silas-portals backup v1: blob',
  keyId: 'silas-portals backup v1: key id',
  blobName: 'silas-portals backup v1: blob name',
} as const

/** Files still being written end in this; readers, lists and restore ignore them. */
export const TEMP_SUFFIX = '.tmp'

/** A file that isn't a sealed backup file, is damaged, or was changed or cut short. */
export class BackupFormatError extends Error {
  override name = 'BackupFormatError'
}

/** The file was sealed under a master key that isn't at hand: it names that key's id. */
export class WrongKeyError extends Error {
  override name = 'WrongKeyError'
  readonly keyId: string
  constructor(keyId: string) {
    super(
      `This backup was made with a different recovery key (key id ${keyId}); ` +
        "this home's key doesn't open it.",
    )
    this.keyId = keyId
  }
}

const derive = (key: Buffer, salt: Buffer, label: string, bytes = 32): Buffer =>
  Buffer.from(hkdfSync('sha256', key, salt, label, bytes))

/** A short fingerprint of a master key: says which key a file needs without giving it away. */
export const keyIdOf = (masterKey: Buffer): string =>
  derive(masterKey, Buffer.alloc(0), LABELS.keyId, KEY_ID_BYTES).toString('hex')

/**
 * A blob's file name in a backup folder: a keyed hash of its portal and id, so nobody without the
 * key can tell whether a known file is among them (ADR-0021).
 */
export function blobFileName(masterKey: Buffer, plugin: string, id: string): string {
  let nameKey = nameKeys.get(masterKey)
  if (nameKey === undefined) {
    nameKey = derive(masterKey, Buffer.alloc(0), LABELS.blobName)
    nameKeys.set(masterKey, nameKey)
  }
  return `${createHmac('sha256', nameKey).update(`${plugin}/${id}`).digest('hex').slice(0, 40)}.blob`
}

/** Derived once per master key: pruning names every blob of every kept snapshot. */
const nameKeys = new WeakMap<Buffer, Buffer>()

/** The size of a sealed file holding `plain` bytes: header, the bytes, and a tag per chunk. */
export const sealedSize = (plain: number): number =>
  HEADER_BYTES + plain + TAG_BYTES * Math.max(1, Math.ceil(plain / CHUNK_BYTES))

export interface Header {
  kind: SealedKind
  keyId: string
  salt: Buffer
  /** The header's bytes as they are in the file: part of every chunk's additional data. */
  raw: Buffer
}

function makeHeader(kind: SealedKind, masterKey: Buffer): Header {
  const salt = randomBytes(SALT_BYTES)
  const keyId = keyIdOf(masterKey)
  const raw = Buffer.concat([
    MAGIC,
    Buffer.from([FORMAT_VERSION, KIND_BYTE[kind]]),
    salt,
    Buffer.from(keyId, 'hex'),
  ])
  return { kind, keyId, salt, raw }
}

export function parseHeader(raw: Buffer): Header {
  if (raw.length < HEADER_BYTES || !raw.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new BackupFormatError('not a Silas Portals backup file')
  }
  const version = raw[MAGIC.length]
  if (version !== FORMAT_VERSION) {
    throw new BackupFormatError(
      `backup format ${String(version)}, which this version of Silas Portals doesn't know`,
    )
  }
  const byte = raw[MAGIC.length + 1]
  const kind = (Object.keys(KIND_BYTE) as SealedKind[]).find((k) => KIND_BYTE[k] === byte)
  if (kind === undefined) throw new BackupFormatError('unknown kind of backup file')
  const at = MAGIC.length + 2
  return {
    kind,
    salt: Buffer.from(raw.subarray(at, at + SALT_BYTES)),
    keyId: raw.subarray(at + SALT_BYTES, HEADER_BYTES).toString('hex'),
    raw: Buffer.from(raw.subarray(0, HEADER_BYTES)),
  }
}

/** A chunk's nonce (its number) and its additional data (the header, its number, last or not). */
function chunkParams(header: Buffer, index: bigint, last: boolean): { nonce: Buffer; aad: Buffer } {
  const nonce = Buffer.alloc(12)
  nonce.writeBigUInt64BE(index, 4)
  const aad = Buffer.alloc(HEADER_BYTES + 9)
  header.copy(aad)
  aad.writeBigUInt64BE(index, HEADER_BYTES)
  aad[HEADER_BYTES + 8] = last ? 1 : 0
  return { nonce, aad }
}

/** Seals a stream of plaintext into chunks. The last chunk is held back until final(). */
export class Sealer {
  readonly header: Header
  readonly #key: Buffer
  #pending: Buffer = Buffer.alloc(0)
  #index = 0n
  #done = false

  constructor(masterKey: Buffer, kind: SealedKind) {
    this.header = makeHeader(kind, masterKey)
    this.#key = derive(masterKey, this.header.salt, LABELS[kind])
  }

  #seal(plain: Buffer, last: boolean): Buffer {
    const { nonce, aad } = chunkParams(this.header.raw, this.#index, last)
    this.#index++
    const cipher = createCipheriv('aes-256-gcm', this.#key, nonce, { authTagLength: TAG_BYTES })
    cipher.setAAD(aad)
    return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()])
  }

  /** Sealed chunks for what has come so far; a full chunk is held back in case it is the last. */
  update(data: Buffer): Buffer[] {
    if (this.#done) throw new Error('Sealer used after final()')
    this.#pending = this.#pending.length === 0 ? data : Buffer.concat([this.#pending, data])
    const out: Buffer[] = []
    let at = 0
    while (this.#pending.length - at > CHUNK_BYTES) {
      out.push(this.#seal(this.#pending.subarray(at, at + CHUNK_BYTES), false))
      at += CHUNK_BYTES
    }
    this.#pending = Buffer.from(this.#pending.subarray(at))
    return out
  }

  /** The last chunk: what is left, which may be empty. */
  final(): Buffer {
    if (this.#done) throw new Error('Sealer used after final()')
    this.#done = true
    return this.#seal(this.#pending, true)
  }
}

/** Opens sealed chunks. A chunk's plaintext comes out only once its tag has been checked. */
export class Opener {
  readonly header: Header
  readonly #key: Buffer
  #pending: Buffer = Buffer.alloc(0)
  #index = 0n
  #done = false

  constructor(masterKey: Buffer, header: Header) {
    if (keyIdOf(masterKey) !== header.keyId) throw new WrongKeyError(header.keyId)
    this.header = header
    this.#key = derive(masterKey, header.salt, LABELS[header.kind])
  }

  #open(sealed: Buffer, last: boolean): Buffer {
    const { nonce, aad } = chunkParams(this.header.raw, this.#index, last)
    const decipher = createDecipheriv('aes-256-gcm', this.#key, nonce, { authTagLength: TAG_BYTES })
    decipher.setAAD(aad)
    decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES))
    try {
      const plain = Buffer.concat([
        decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
        decipher.final(),
      ])
      this.#index++
      return plain
    } catch {
      throw new BackupFormatError(
        `chunk ${String(this.#index)} doesn't authenticate: the file was changed, damaged or cut short`,
      )
    }
  }

  update(data: Buffer): Buffer[] {
    if (this.#done) throw new BackupFormatError('data after the last chunk')
    this.#pending = this.#pending.length === 0 ? data : Buffer.concat([this.#pending, data])
    const out: Buffer[] = []
    let at = 0
    while (this.#pending.length - at > SEALED_CHUNK_BYTES) {
      out.push(this.#open(this.#pending.subarray(at, at + SEALED_CHUNK_BYTES), false))
      at += SEALED_CHUNK_BYTES
    }
    this.#pending = Buffer.from(this.#pending.subarray(at))
    return out
  }

  final(): Buffer {
    if (this.#done) throw new BackupFormatError('opened twice')
    this.#done = true
    if (this.#pending.length < TAG_BYTES) {
      throw new BackupFormatError('the file ends inside a chunk: it was cut short')
    }
    return this.#open(this.#pending, true)
  }
}

/** Reads a file's clear header, or throws BackupFormatError. */
export async function readHeader(file: string): Promise<Header> {
  const fh = await open(file, 'r')
  try {
    const raw = Buffer.alloc(HEADER_BYTES)
    const { bytesRead } = await fh.read(raw, 0, HEADER_BYTES, 0)
    if (bytesRead < HEADER_BYTES) throw new BackupFormatError('not a Silas Portals backup file')
    return parseHeader(raw)
  } finally {
    await fh.close()
  }
}

/** The key among `keys` whose id the header names; WrongKeyError when none is. */
export function keyFor(header: Header, keys: readonly Buffer[]): Buffer {
  const key = keys.find((k) => keyIdOf(k) === header.keyId)
  if (key === undefined) throw new WrongKeyError(header.keyId)
  return key
}

/**
 * The authenticated plaintext of a sealed file, chunk by chunk. A file of the wrong kind, under a
 * key that isn't among `keys`, changed or cut short throws before the bad chunk is handed out.
 */
export async function* readSealed(
  file: string,
  kind: SealedKind,
  keys: readonly Buffer[],
  signal?: AbortSignal,
): AsyncGenerator<Buffer> {
  const header = await readHeader(file)
  if (header.kind !== kind) throw new BackupFormatError(`not a ${kind} file`)
  const opener = new Opener(keyFor(header, keys), header)
  const stream = createReadStream(file, { start: HEADER_BYTES, highWaterMark: SEALED_CHUNK_BYTES })
  try {
    for await (const data of stream) {
      signal?.throwIfAborted()
      for (const plain of opener.update(data as Buffer)) yield plain
    }
  } finally {
    stream.destroy()
  }
  yield opener.final()
}

/** A plaintext file read in chunk-sized pieces. */
export async function* fileChunks(file: string, signal?: AbortSignal): AsyncGenerator<Buffer> {
  const stream = createReadStream(file, { highWaterMark: CHUNK_BYTES })
  try {
    for await (const data of stream) {
      signal?.throwIfAborted()
      yield data as Buffer
    }
  } finally {
    stream.destroy()
  }
}

/** The final name is taken: a sealed file is never written over another. */
export class FileExistsError extends Error {
  override name = 'FileExistsError'
}

const RENAME_RETRIES = 5

/** A synced folder's client may hold a new file for a moment; a rename is tried a few times. */
export async function renameRetrying(from: string, to: string): Promise<void> {
  for (let i = 0; ; i++) {
    try {
      await rename(from, to)
      return
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (i >= RENAME_RETRIES || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) {
        throw err
      }
      await new Promise((r) => setTimeout(r, 200 * (i + 1)))
    }
  }
}

export const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  )

/**
 * Seals `source` into `file` atomically: a temporary name in the same folder, flushed to disk,
 * then renamed. `beforeCommit` runs after the last byte is flushed and before the rename, and may
 * refuse. A failure at any step removes the temporary file and leaves `file` as it was; a
 * crash leaves only a `.tmp` file, which every reader ignores. An existing file is replaced only
 * with `replace`, and then only once the new one is complete and `beforeCommit` passed.
 */
export async function writeSealed(opts: {
  file: string
  kind: SealedKind
  key: Buffer
  source: AsyncIterable<Buffer>
  signal?: AbortSignal | undefined
  beforeCommit?: () => void | Promise<void>
  replace?: boolean
}): Promise<{ bytes: number }> {
  const { file, signal } = opts
  const tmp = join(dirname(file), `.${basename(file)}.${randomUUID().slice(0, 8)}${TEMP_SUFFIX}`)
  const sealer = new Sealer(opts.key, opts.kind)
  let bytes = 0
  const fh = await open(tmp, 'wx', 0o600)
  let closed = false
  try {
    const write = async (data: Buffer) => {
      await fh.write(data)
      bytes += data.length
    }
    await write(sealer.header.raw)
    for await (const data of opts.source) {
      signal?.throwIfAborted()
      for (const sealed of sealer.update(data)) await write(sealed)
    }
    await write(sealer.final())
    await fh.sync()
    await fh.close()
    closed = true
    await opts.beforeCommit?.()
    signal?.throwIfAborted()
    if (opts.replace !== true && (await exists(file)))
      throw new FileExistsError(`${basename(file)} already exists`)
    await renameRetrying(tmp, file)
    return { bytes }
  } catch (err) {
    if (!closed) await fh.close().catch(() => undefined)
    await rm(tmp, { force: true }).catch(() => undefined)
    throw err
  }
}
