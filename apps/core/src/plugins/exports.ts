// Plugins' one-way exports (ADR-0012, ADR-0013): readable copies in the owner's export folders,
// which are none until the owner sets some: the database is the only copy by default. Under
// "<folder>\<plugin name>\", and straight into the portal's own folder when the owner set one
// (ADR-0041); a portal removes its copies with remove(). Each write is atomic (a .tmp of its own
// beside the file, then a rename), keeps the previous copy as .bak, and is skipped when the bytes
// haven't changed; writes of one file take turns, so the later one's bytes win. A missing or
// failing folder is reported and logged by its index, never its path, and doesn't stop the others.
// A portal with a class the owner keeps from the export folders (#112) writes nothing at all.
import { exportPathSegments, OWN_FOLDER, type ExportResult, type PluginExports } from '@silas/sdk'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Consent } from '../consent/consent.ts'
import type { Logger } from '../log.ts'

/** What Windows refuses in a folder name: these characters, and control characters. */
// eslint-disable-next-line no-control-regex -- control characters are what it refuses
const BAD_CHARS = /[<>:"/\\|?*\x00-\x1f]/g
/** Names Windows keeps for devices, whatever the case or extension. */
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i

/**
 * The folder a portal's copies go in under each export folder: its name, each character Windows
 * refuses as "-" and no trailing dot or space; a device name gets a "-" after it, and a name left
 * empty is the portal's id. A name Windows takes is used as it is, so no existing folder moves.
 */
export function exportFolderName(name: string, id: string): string {
  const clean = name.replace(BAD_CHARS, '-').replace(/[. ]+$/, '')
  if (clean === '') return id
  return RESERVED.test(clean) ? `${clean}-` : clean
}

const isMissing = (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT'
const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code ?? 'error'

/** Renames over a file that OneDrive or a reader may hold for a moment. */
async function replace(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(from, to)
      return
    } catch (err) {
      const busy = ['EPERM', 'EBUSY', 'EACCES'].includes(codeOf(err))
      if (!busy || attempt >= 4) throw err
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt))
    }
  }
}

const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i])

/** What a write answers for each folder of a portal the owner keeps from the exports (#112). */
export const EXPORT_KEPT_BACK = 'class_blocked'

export class ExportService {
  readonly #folders: () => readonly string[]
  readonly #portalFolder: (id: string) => Promise<string | null>
  readonly #log: Logger
  readonly #consent: Pick<Consent, 'forPortal'> | undefined
  /** The last write of each file, so the next write of it waits for that one. */
  readonly #queue = new Map<string, Promise<unknown>>()

  constructor(opts: {
    folders: () => readonly string[]
    /** The portal's own folder (ADR-0041), read at each write: the owner may set it any time. */
    portalFolder?: (id: string) => Promise<string | null>
    log: Logger
    /**
     * The owner's consent by class (#112), asked at each write: a portal with a class kept from
     * the exports writes nothing, and each folder answers `failed` with EXPORT_KEPT_BACK.
     */
    consent?: Pick<Consent, 'forPortal'>
  }) {
    this.#folders = opts.folders
    this.#portalFolder = opts.portalFolder ?? (() => Promise.resolve(null))
    this.#log = opts.log
    this.#consent = opts.consent
  }

  /** Core with no export folders at all, for tests that don't export. */
  static none(log: Logger): ExportService {
    return new ExportService({ folders: () => [], log })
  }

  forPlugin(id: string, name: string): PluginExports {
    const log = this.#log.child({ plugin: id })
    // One folder name for write, read and remove, so remove() finds what write() made.
    const folderName = exportFolderName(name, id)
    const target = (folder: string, path: string) =>
      join(folder, folderName, ...exportPathSegments(path))
    return {
      write: async (path, data) => {
        exportPathSegments(path)
        const refusal = this.#consent?.forPortal(id, ['exports']) ?? null
        if (refusal !== null) {
          // Nothing is written; the class and the portal are logged, never the path or the data.
          log.info(
            { class: refusal.class, destination: refusal.to, portal: id },
            'an export was kept back: the owner keeps its class from the export folders',
          )
          const own = await this.#portalFolder(id)
          return [
            ...this.#folders().map((_, folder) => folder),
            ...(own === null ? [] : [OWN_FOLDER]),
          ].map((folder) => ({ folder, status: 'failed' as const, error: EXPORT_KEPT_BACK }))
        }
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
        const results: ExportResult[] = []
        for (const [folder, root] of this.#folders().entries()) {
          results.push(await this.#writeOne(folder, root, target(root, path), bytes, log))
        }
        const own = await this.#portalFolder(id)
        if (own !== null) {
          const file = join(own, ...exportPathSegments(path))
          results.push(await this.#writeOne(OWN_FOLDER, own, file, bytes, log))
        }
        return results
      },
      remove: async (path) => {
        exportPathSegments(path)
        const files = this.#folders().map((root, folder) => ({ folder, file: target(root, path) }))
        const own = await this.#portalFolder(id)
        if (own !== null) {
          files.push({ folder: OWN_FOLDER, file: join(own, ...exportPathSegments(path)) })
        }
        for (const { folder, file } of files) {
          try {
            await rm(file, { force: true })
            await rm(`${file}.bak`, { force: true })
          } catch (err) {
            log.warn({ folder, error: codeOf(err) }, 'export removal failed')
          }
        }
      },
      read: async (path) => {
        const root = this.#folders()[0]
        if (root === undefined) return null
        try {
          return new Uint8Array(await readFile(target(root, path)))
        } catch (err) {
          if (isMissing(err)) return null
          throw err
        }
      },
    }
  }

  /** One file's write, after the write of the same file before it, so the later bytes win. */
  async #writeOne(
    folder: number,
    root: string,
    file: string,
    bytes: Uint8Array,
    log: Logger,
  ): Promise<ExportResult> {
    const before = this.#queue.get(file) ?? Promise.resolve()
    const run = before.then(() => this.#writeNow(folder, root, file, bytes, log))
    const turn: Promise<unknown> = run
      .catch(() => undefined)
      .finally(() => {
        if (this.#queue.get(file) === turn) this.#queue.delete(file)
      })
    this.#queue.set(file, turn)
    return await run
  }

  async #writeNow(
    folder: number,
    root: string,
    file: string,
    bytes: Uint8Array,
    log: Logger,
  ): Promise<ExportResult> {
    try {
      // The export folder itself must exist: a missing drive or OneDrive is reported, not made.
      if (!(await stat(root)).isDirectory()) return { folder, status: 'failed', error: 'missing' }
    } catch {
      log.warn({ folder }, 'export folder missing')
      return { folder, status: 'failed', error: 'missing' }
    }
    try {
      const old = await readFile(file).catch((err: unknown) => {
        if (isMissing(err)) return null
        throw err
      })
      if (old !== null && same(old, bytes)) return { folder, status: 'unchanged' }
      await mkdir(dirname(file), { recursive: true })
      const tmp = `${file}.${randomUUID()}.tmp`
      try {
        await writeFile(tmp, bytes)
        if (old !== null) await copyFile(file, `${file}.bak`)
        await replace(tmp, file)
      } catch (err) {
        // Its own name, so nothing else would ever replace or remove it: it goes now.
        await rm(tmp, { force: true }).catch(() => undefined)
        throw err
      }
      return { folder, status: 'written' }
    } catch (err) {
      const error = codeOf(err)
      log.error({ folder, error }, 'export failed')
      return { folder, status: 'failed', error }
    }
  }
}
