import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/** The database in the data home. ops/legacy-home.ts renames the one from before ADR-0018. */
export const DB_FILE = 'silas-portals.db'

/** Every location core uses, derived from the data home only. */
export interface Paths {
  home: string
  db: string
  logs: string
  logFile: string
  blobs: string
  backups: string
  /** Written once core listens: port, pid and API version, for the shell and dev tools. */
  coreFile: string
  /** Held by the one core running on this home (home-lock.ts); always empty. */
  lockFile: string
  /**
   * While it is fresh, the shell doesn't start core: a core-only install is swapping core\
   * (ops/install.ts, #198; apps/desktop/src-tauri/src/core_proc.rs).
   */
  holdFile: string
  /** Master key for SILAS_KEY_PROVIDER=file (dev and tests only). */
  devMasterKey: string
  /** Present while a restore swaps the home's files: core and the CLI refuse the home (#71). */
  restoreMarker: string
}

export function resolvePaths(home: string): Paths {
  const logs = join(home, 'logs')
  return {
    home,
    db: join(home, DB_FILE),
    logs,
    logFile: join(logs, 'core.log'),
    blobs: join(home, 'blobs'),
    backups: join(home, 'backups'),
    coreFile: join(home, 'core.json'),
    lockFile: join(home, 'core.lock'),
    holdFile: join(home, 'core.hold'),
    devMasterKey: join(home, 'dev-master.key'),
    restoreMarker: join(home, 'restore.json'),
  }
}

export async function ensureDirs(paths: Paths): Promise<void> {
  for (const dir of [paths.home, paths.logs, paths.blobs, paths.backups]) {
    await mkdir(dir, { recursive: true })
  }
}
