// Copies of the live database with node:sqlite's backup(), the one way core copies it (ADR-0021).
//
// backup() runs each sqlite3_backup_step on a worker thread, on the very connection core keeps
// writing through. A step that lands while that connection is inside a write transaction (any
// `orm.transaction(...)`: BEGIN and COMMIT run on the main thread, and the worker can step in
// between) gets SQLITE_BUSY, which SQLite says to retry. Node retries it only once a page has been
// copied: on the first step it rejects instead, with the copy's own error code, 0, "not an error".
// So that error, and BUSY or LOCKED should Node report them as such, mean "try again in a moment".
import { rm } from 'node:fs/promises'
import { backup, type DatabaseSync } from 'node:sqlite'
import { sleep } from '../abort.ts'

/** SQLITE_OK, which Node's first-step rejection carries, then SQLITE_BUSY and SQLITE_LOCKED. */
const RETRYABLE = new Set([0, 5, 6])

/** Waits before each new try: a write transaction on the main thread lasts well under these. */
export const COPY_WAITS_MS: readonly number[] = [25, 50, 100, 200, 400]

export interface CopyOptions {
  /** Pages per step; SQLite's default when left out. */
  rate?: number
  signal?: AbortSignal | undefined
  /** Tests use shorter waits. */
  waitsMs?: readonly number[]
}

const retryable = (err: unknown): boolean => {
  if (!(err instanceof Error) || (err as { code?: unknown }).code !== 'ERR_SQLITE_ERROR') {
    return false
  }
  const errcode = (err as { errcode?: unknown }).errcode
  // An extended code (SQLITE_BUSY_SNAPSHOT and the like) keeps its primary code in its low byte.
  return typeof errcode === 'number' && RETRYABLE.has(errcode & 0xff)
}

/** Copies `sqlite` to `file`, trying again while the live connection is busy writing. */
export async function copyDatabase(
  sqlite: DatabaseSync,
  file: string,
  opts: CopyOptions = {},
): Promise<void> {
  const waits = opts.waitsMs ?? COPY_WAITS_MS
  for (let attempt = 0; ; attempt++) {
    try {
      await backup(sqlite, file, opts.rate === undefined ? {} : { rate: opts.rate })
      return
    } catch (err) {
      // A try that failed can leave an empty or partial file: never mistaken for a copy, and the
      // next try starts from nothing.
      // A file held a moment (a scanner on Windows) mustn't hide the real error: the next try
      // overwrites it whole, and the caller removes its copy whatever happens.
      await rm(file, { force: true }).catch(() => undefined)
      if (!retryable(err)) throw err
      const wait = waits[attempt]
      if (wait === undefined) {
        // Node's own message here would be "not an error", which points the owner nowhere.
        throw new Error(
          `the database stayed busy with a write; the copy gave up after ${String(attempt + 1)} tries`,
          { cause: err },
        )
      }
      opts.signal?.throwIfAborted()
      await sleep(wait, opts.signal ?? new AbortController().signal)
      opts.signal?.throwIfAborted()
    }
  }
}
