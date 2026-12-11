// Plugins' own files (ADR-0016): images and MP4 videos, and other files for a caller that names
// FILE_BLOB_TYPE (ADR-0078, kept as `.bin`), in "<home>\blobs\<plugin id>\<sha256>.<ext>".
// A blob is named by the SHA-256 of its bytes, so the same file is kept once and storing it again
// is a no-op, and its type comes from its bytes, never from a name a caller gave. A caller that
// takes only some types (images) says so, and anything else is refused. Writes are atomic (a .tmp
// beside the file, then a rename). Logs carry ids and sizes, never paths or contents.
import {
  ActionError,
  BLOB_ID,
  BLOB_TYPES,
  blobExtension,
  blobTypeFor,
  blobTypesMessage,
  DEFAULT_BLOB_TYPES,
  MAX_BLOB_BYTES,
  type BlobInfo,
  type BlobType,
  type PluginBlobs,
} from '@silas/sdk'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Logger } from '../log.ts'

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'

const refuse = (message: string) => new ActionError('invalid_blob', message, 400)

/** Core's own folder in the blobs folder: a reserved plugin id, so never a portal's. */
export const CORE_BLOBS = 'core'

export class BlobService {
  readonly #dir: string
  readonly #log: Logger

  /** `dir` is the data home's blobs folder; each plugin gets a folder named by its id inside. */
  constructor(opts: { dir: string; log: Logger }) {
    this.#dir = opts.dir
    this.#log = opts.log
  }

  forPlugin(id: string): PluginBlobs {
    return this.#folder(id, this.#log.child({ plugin: id }))
  }

  /**
   * Core's own files (#505: the findings' captures), in `<home>\blobs\core\`. "core" is a
   * reserved id (RESERVED_IDS), so no portal shares the folder, and backups carry it like a
   * portal's.
   */
  forCore(): PluginBlobs {
    return this.#folder(CORE_BLOBS, this.#log.child({ blobs: CORE_BLOBS }))
  }

  #folder(name: string, log: Logger): PluginBlobs {
    const dir = join(this.#dir, name)
    const fileOf = (blob: string, type: BlobType) => join(dir, `${blob}.${blobExtension(type)}`)
    const find = async (blob: string): Promise<{ file: string; info: BlobInfo } | null> => {
      if (!BLOB_ID.test(blob)) return null
      for (const type of BLOB_TYPES) {
        const file = fileOf(blob, type)
        try {
          const { size } = await stat(file)
          return { file, info: { id: blob, type, bytes: size } }
        } catch (err) {
          if (!isMissing(err)) throw err
        }
      }
      return null
    }
    return {
      put: async (data, opts) => {
        if (data.length === 0) throw refuse('The file is empty.')
        if (data.length > MAX_BLOB_BYTES) {
          throw refuse(`The file is over ${String(MAX_BLOB_BYTES / 1024 / 1024)} MB.`)
        }
        const types = opts?.types ?? DEFAULT_BLOB_TYPES
        const type = blobTypeFor(data, types)
        if (type === null) throw refuse(blobTypesMessage(types))
        const blob = createHash('sha256').update(data).digest('hex')
        const info: BlobInfo = { id: blob, type, bytes: data.length }
        const file = fileOf(blob, type)
        const kept = await stat(file).then(
          () => true,
          (err: unknown) => {
            if (isMissing(err)) return false
            throw err
          },
        )
        if (kept) return info
        await mkdir(dir, { recursive: true })
        const tmp = `${file}.${randomUUID()}.tmp`
        try {
          await writeFile(tmp, data)
          await rename(tmp, file)
        } catch (err) {
          await rm(tmp, { force: true })
          throw err
        }
        log.debug({ blob: blob.slice(0, 12), bytes: data.length }, 'blob stored')
        return info
      },
      get: async (blob) => {
        const found = await find(blob)
        if (found === null) return null
        return { ...found.info, data: new Uint8Array(await readFile(found.file)) }
      },
      // The id's file under every type, not only the first one found: the same bytes kept once as
      // another file (`.bin`) and later as a video (`.mp4`) are two files under one id.
      delete: async (blob) => {
        if (!BLOB_ID.test(blob)) return false
        let found = false
        for (const type of BLOB_TYPES) {
          const file = fileOf(blob, type)
          try {
            await stat(file)
          } catch (err) {
            if (isMissing(err)) continue
            throw err
          }
          await rm(file, { force: true })
          found = true
        }
        if (found) log.debug({ blob: blob.slice(0, 12) }, 'blob deleted')
        return found
      },
    }
  }
}

export interface BlobStats {
  /** Plugins with at least one blob. */
  plugins: number
  files: number
  bytes: number
}

/** What the blobs folder holds, for the doctor: counts and sizes only. */
export async function blobStats(dir: string): Promise<BlobStats> {
  const stats: BlobStats = { plugins: 0, files: 0, bytes: 0 }
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (isMissing(err)) return stats
    throw err
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const files = (await readdir(join(dir, entry.name), { withFileTypes: true })).filter(
      (f) => f.isFile() && !f.name.endsWith('.tmp'),
    )
    if (files.length === 0) continue
    stats.plugins++
    for (const f of files) {
      stats.files++
      stats.bytes += (await stat(join(dir, entry.name, f.name))).size
    }
  }
  return stats
}
