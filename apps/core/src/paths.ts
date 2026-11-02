import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'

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
  /** Master key for WIDGETBUTLER_KEY_PROVIDER=file (dev and tests only). */
  devMasterKey: string
}

export function resolvePaths(home: string): Paths {
  const logs = join(home, 'logs')
  return {
    home,
    db: join(home, 'widgetbutler.db'),
    logs,
    logFile: join(logs, 'core.log'),
    blobs: join(home, 'blobs'),
    backups: join(home, 'backups'),
    coreFile: join(home, 'core.json'),
    devMasterKey: join(home, 'dev-master.key'),
  }
}

export async function ensureDirs(paths: Paths): Promise<void> {
  for (const dir of [paths.home, paths.logs, paths.blobs, paths.backups]) {
    await mkdir(dir, { recursive: true })
  }
}
