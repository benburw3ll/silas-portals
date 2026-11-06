// One core per data home (#193). Two cores on one home would both poll the home's Telegram bot,
// each ending the other's poll with a 409, and would run every job twice.
//
// The lock is a SQLite write transaction held open on an empty file, <home>/core.lock. The
// operating system holds it for the process, so it can't outlive the process: after a crash or a
// power cut the file is still there and the lock is not. No pid is stored or compared, nothing is
// ever written to the file, and nothing needs cleaning up. When two cores start at the same
// moment, the operating system lets exactly one of them have it.
//
// Only the long-running core takes it (startCore). The CLI never does, so every `cli` command
// keeps working beside a running core. Nothing else may open the file: on Linux, closing any
// other handle to it in this process would drop the lock.
import { DatabaseSync } from 'node:sqlite'
import { readCoreFile } from './core-file.ts'
import type { Paths } from './paths.ts'

/** main.ts exits with this when another core holds the home; 1 is any other failed start. */
export const HOME_IN_USE_EXIT_CODE = 3

/** Another core is running on this data home. */
export class HomeInUseError extends Error {
  override name = 'HomeInUseError'
}

export interface HomeLock {
  /** Gives the home up. Safe to call more than once. */
  release: () => void
}

/** SQLite's "database is locked": another connection, in any process, holds the file. */
const SQLITE_BUSY = 5

const isBusy = (err: unknown): boolean => {
  const code = (err as { errcode?: unknown } | null)?.errcode
  // The low byte is the primary result code; the rest says which kind of busy.
  return typeof code === 'number' && (code & 0xff) === SQLITE_BUSY
}

/**
 * Every lock this process holds. A connection nothing refers to is closed by the garbage
 * collector, which would quietly give the home up, so each one stays here until its release.
 */
const held = new Set<DatabaseSync>()

/**
 * Takes the home for this process, or throws HomeInUseError when another core has it. The
 * answer comes at once: there is no waiting for the other core.
 */
export async function lockHome(
  paths: Pick<Paths, 'home' | 'lockFile' | 'coreFile'>,
): Promise<HomeLock> {
  const lock = new DatabaseSync(paths.lockFile)
  try {
    // No waiting, no journal file beside the lock, and the write lock taken right away.
    lock.exec('PRAGMA busy_timeout = 0; PRAGMA journal_mode = MEMORY; BEGIN IMMEDIATE')
  } catch (err) {
    lock.close()
    if (!isBusy(err)) throw err
    // core.json is the running core's, unless that one is still starting.
    const other = await readCoreFile(paths.coreFile)
    const who =
      other === null
        ? ''
        : ` (core.json names pid ${String(other.pid)} on port ${String(other.port)})`
    throw new HomeInUseError(
      `Another core is already running on the data home ${paths.home}${who}. ` +
        'A home runs one core at a time, so this one stopped.',
    )
  }
  held.add(lock)
  return {
    release: () => {
      held.delete(lock)
      if (lock.isOpen) lock.close()
    },
  }
}
