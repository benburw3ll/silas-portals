// Plugins' one-way exports (ADR-0012): readable copies in the owner's export folders, under
// "<folder>\<plugin name>\". Each write is atomic (a .tmp beside the file, then a rename), keeps
// the previous copy as .bak, and is skipped when the bytes haven't changed. A missing or failing
// folder is reported and logged by its index, never its path, and doesn't stop the others.
import {
  ActionError,
  exportPathSegments,
  type ExportResult,
  type PluginExports,
  type PluginMode,
} from '@widgetbutler/sdk'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Logger } from '../log.ts'

/**
 * v0.1's rule, without a hard-coded path: the user's Documents, plus OneDrive when it is set,
 * exists and doesn't already hold Documents (OneDrive would sync that copy anyway).
 */
export function defaultExportFolders(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
): string[] {
  const documents = join(home, 'Documents')
  const oneDrive = env.OneDrive
  const inside =
    oneDrive !== undefined && documents.toLowerCase().startsWith(oneDrive.toLowerCase())
  return oneDrive !== undefined && oneDrive !== '' && existsSync(oneDrive) && !inside
    ? [documents, oneDrive]
    : [documents]
}

/**
 * The export folders for a data home that hasn't chosen any: v0.1's rule for the real home, and
 * the home's own exports folder for any other, so a dev or test core never writes Documents.
 */
export function homeExportFolders(home: string, realHome: boolean): string[] {
  return realHome ? defaultExportFolders() : [join(home, 'exports')]
}

/** Windows refuses these in a folder name, so a plugin whose name has one can't export. */
const BAD_NAME = /[<>:"/\\|?*]|[. ]$/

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

export class ExportService {
  readonly #folders: () => readonly string[]
  readonly #log: Logger

  constructor(opts: { folders: () => readonly string[]; log: Logger }) {
    this.#folders = opts.folders
    this.#log = opts.log
  }

  /** Core with no export folders at all, for tests that don't export. */
  static none(log: Logger): ExportService {
    return new ExportService({ folders: () => [], log })
  }

  forPlugin(id: string, name: string, mode: PluginMode): PluginExports {
    const log = this.#log.child({ plugin: id })
    const target = (folder: string, path: string) => {
      if (BAD_NAME.test(name)) throw new Error(`"${name}" can't be a folder name for exports.`)
      return join(folder, name, ...exportPathSegments(path))
    }
    return {
      write: async (path, data) => {
        exportPathSegments(path)
        if (mode === 'shadow') {
          throw new ActionError(
            'read_only',
            'Exports are off until this plugin is cut over: v0.1 still writes these files.',
            409,
          )
        }
        const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
        const results: ExportResult[] = []
        for (const [folder, root] of this.#folders().entries()) {
          results.push(await this.#writeOne(folder, root, target(root, path), bytes, log))
        }
        return results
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

  async #writeOne(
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
      const tmp = `${file}.tmp`
      await writeFile(tmp, bytes)
      if (old !== null) await copyFile(file, `${file}.bak`)
      await replace(tmp, file)
      return { folder, status: 'written' }
    } catch (err) {
      const error = codeOf(err)
      log.error({ folder, error }, 'export failed')
      return { folder, status: 'failed', error }
    }
  }
}
