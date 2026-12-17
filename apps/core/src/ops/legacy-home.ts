// The product was called WidgetButler until ADR-0018 renamed it Silas Portals. A data home made
// before that is adopted once, first thing in core's start and in the CLI, before anything opens
// a file in the home or loads the master key:
//   1. the old default home %LOCALAPPDATA%\WidgetButler moves to the new default home, only
//      while that doesn't exist yet: the shell makes it for its log first and no longer moves the
//      folder (#1502), so this step acts only when the CLI or core runs before the shell;
//   2. widgetbutler.db becomes silas-portals.db, with its -wal and -shm, and the database
//      backups take the new prefix;
//   3. the master key is copied from the old Credential Manager entry to the new one, read back
//      and proven by opening a stored secret with it. The old entry is never deleted: it is the
//      rollback. Core refuses to start rather than make a new key over existing secrets.
// Only ids and counts are logged. This file and its test are the only TypeScript that may still
// say the old name (scripts/lib/old-name.ts).
import { existsSync, readdirSync, renameSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { AsyncEntry } from '@napi-rs/keyring'
import { count } from 'drizzle-orm'
import { DEFAULT_HOME_DIR, type Config } from '../config.ts'
import { BACKUP_PREFIX } from '../db/backup.ts'
import { hasTable, openDatabase, type Db } from '../db/client.ts'
import { secrets } from '../db/schema/core.ts'
import { resolvePaths } from '../paths.ts'
import { open } from '../secrets/crypto.ts'
import { decodeKey, KEYRING_SERVICE, keyringAccount } from '../secrets/key-provider.ts'

const LEGACY_HOME_DIR = 'WidgetButler'
const LEGACY_DB_FILE = 'widgetbutler.db'
const LEGACY_KEYRING_SERVICE = 'WidgetButler'
const LEGACY_BACKUP = /^widgetbutler-(\d{8}T\d{6}Z-(?:daily|weekly|premigrate|manual)\.db)$/
/** Renamed before the database itself, so a stop half way leaves the old name to finish from. */
const SIDECARS = ['-wal', '-shm', '-journal'] as const

export class LegacyHomeError extends Error {
  override name = 'LegacyHomeError'
}

const QUIT_FIRST = 'Quit WidgetButler first (its tray icon, then Quit), then try again.'

const samePath = (a: string, b: string) =>
  resolve(a)
    .toLowerCase()
    .replace(/[\\/]+$/, '') ===
  resolve(b)
    .toLowerCase()
    .replace(/[\\/]+$/, '')

/** The old default home, when `home` is the new default one; null for a dev or test home. */
export function legacyDefaultHome(home: string, localAppData: string | null): string | null {
  if (localAppData === null) return null
  return samePath(home, join(localAppData, DEFAULT_HOME_DIR))
    ? join(localAppData, LEGACY_HOME_DIR)
    : null
}

export interface HomeReport {
  /** The old default home folder became the new one. */
  folderMoved: boolean
  /** Database files renamed: the database and whichever of -wal, -shm and -journal it had. */
  databaseFiles: number
  /** Database backups renamed to the new prefix. */
  backups: number
}

/** Steps 1 and 2. Synchronous, and before anything opens a file in the home. */
export function adoptLegacyHome(home: string, localAppData: string | null): HomeReport {
  const report: HomeReport = { folderMoved: false, databaseFiles: 0, backups: 0 }
  const old = legacyDefaultHome(home, localAppData)
  if (old !== null && !existsSync(home) && existsSync(old)) {
    try {
      renameSync(old, home)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'error'
      throw new LegacyHomeError(
        `Can't move the data home ${old} to ${home} (${code}). ${QUIT_FIRST}`,
      )
    }
    report.folderMoved = true
  }

  const paths = resolvePaths(home)
  const oldDb = join(home, LEGACY_DB_FILE)
  if (!existsSync(paths.db) && existsSync(oldDb)) {
    try {
      for (const suffix of SIDECARS) {
        if (!existsSync(oldDb + suffix)) continue
        renameSync(oldDb + suffix, paths.db + suffix)
        report.databaseFiles++
      }
      renameSync(oldDb, paths.db)
      report.databaseFiles++
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? 'error'
      throw new LegacyHomeError(`Can't rename the database in ${home} (${code}). ${QUIT_FIRST}`)
    }
  }

  let names: string[] = []
  try {
    names = readdirSync(paths.backups)
  } catch {
    // No backups folder yet.
  }
  for (const name of names) {
    const rest = LEGACY_BACKUP.exec(name)?.[1]
    const target = rest === undefined ? null : join(paths.backups, BACKUP_PREFIX + rest)
    if (target === null || existsSync(target)) continue
    try {
      renameSync(join(paths.backups, name), target)
      report.backups++
    } catch {
      // A backup that can't be renamed keeps its old name; nothing depends on it.
    }
  }
  return report
}

/** The few calls this needs from Credential Manager, so tests can stand in for it. */
export interface Keyring {
  get: (service: string, account: string) => Promise<string | null>
  set: (service: string, account: string, value: string) => Promise<void>
}

export const credentialManager: Keyring = {
  get: async (service, account) => (await new AsyncEntry(service, account).getPassword()) ?? null,
  set: (service, account, value) => new AsyncEntry(service, account).setPassword(value),
}

export interface KeyReport {
  /**
   * file-key: a dev or test home, nothing to do; present: the new entry exists; none: no key
   * anywhere and no secrets, so core makes a new key; copied: the old key is in the new entry.
   */
  result: 'file-key' | 'present' | 'none' | 'copied'
  /** The new entry's account: a hash of the home's path, never the path. */
  account?: string
  /** Secrets in the database. A copied key was proven on one of them when there are any. */
  secrets?: number
}

/** Where the old key may be: the old default home's account first, then this home's own. */
function legacyAccounts(home: string, localAppData: string | null): string[] {
  const homes = [home]
  const old = legacyDefaultHome(home, localAppData)
  if (old !== null && localAppData !== null) {
    // Node's join and the shell's PathBuf::join can differ on odd LOCALAPPDATA values.
    homes.unshift(old, `${localAppData.replace(/[\\/]+$/, '')}\\${LEGACY_HOME_DIR}`)
  }
  return [...new Set(homes.map(keyringAccount))]
}

const opens = (key: Buffer, row: typeof secrets.$inferSelect | undefined): boolean => {
  if (row === undefined) return true
  try {
    open(key, row.name, row)
    return true
  } catch {
    return false
  }
}

/** Step 3: with the database open and migrated, before the master key is loaded. */
export async function adoptLegacyKey(opts: {
  home: string
  localAppData: string | null
  keyProvider: Config['keyProvider']
  db: Db
  keyring?: Keyring | undefined
}): Promise<KeyReport> {
  if (opts.keyProvider !== 'keyring') return { result: 'file-key' }
  const keyring = opts.keyring ?? credentialManager
  const account = keyringAccount(opts.home)
  if ((await keyring.get(KEYRING_SERVICE, account)) !== null) return { result: 'present', account }

  const stored = hasTable(opts.db, 'secrets')
    ? ((await opts.db.orm.select({ n: count() }).from(secrets))[0]?.n ?? 0)
    : 0
  const [probe] = stored > 0 ? await opts.db.orm.select().from(secrets).limit(1) : []

  for (const old of legacyAccounts(opts.home, opts.localAppData)) {
    const value = await keyring.get(LEGACY_KEYRING_SERVICE, old)
    if (value === null) continue
    // A key that can't open this home's secrets belongs to another home.
    if (!opens(decodeKey(value, `Credential Manager (${old})`), probe)) continue
    await keyring.set(KEYRING_SERVICE, account, value)
    const back = await keyring.get(KEYRING_SERVICE, account)
    if (back !== value || !opens(decodeKey(back, `Credential Manager (${account})`), probe)) {
      throw new LegacyHomeError(
        `Copied the master key to Credential Manager (${KEYRING_SERVICE}, ${account}), but it didn't read back the same. The old entry is untouched.`,
      )
    }
    return { result: 'copied', account, secrets: stored }
  }
  if (stored > 0) {
    throw new LegacyHomeError(
      `This home has ${String(stored)} stored secrets, but no master key in Credential Manager opens them (${KEYRING_SERVICE}, ${account}, or the old ${LEGACY_KEYRING_SERVICE} entries). Refusing to make a new key over them.`,
    )
  }
  return { result: 'none', account, secrets: 0 }
}

export interface LegacyLine {
  fields: Record<string, number | string>
  msg: string
}

/** One line per step that did something; nothing for a home that needed nothing. */
export function legacyLines(home: HomeReport | null, key: KeyReport | null): LegacyLine[] {
  const lines: LegacyLine[] = []
  if (home?.folderMoved === true) {
    lines.push({ fields: {}, msg: 'rename migration: data home folder moved' })
  }
  if (home !== null && home.databaseFiles > 0) {
    lines.push({ fields: { files: home.databaseFiles }, msg: 'rename migration: database renamed' })
  }
  if (home !== null && home.backups > 0) {
    lines.push({ fields: { renamed: home.backups }, msg: 'rename migration: backups renamed' })
  }
  if (key?.result === 'copied') {
    lines.push({
      fields: { account: key.account ?? '', secrets: key.secrets ?? 0 },
      msg: 'rename migration: master key copied and proven',
    })
  }
  return lines
}

/**
 * The CLI's way in: every step. The database is opened only when the key step has work to do:
 * not when this home's entry is in Credential Manager already, the usual case, so a damaged
 * database doesn't stop every command here (#272).
 */
export async function adoptLegacyHomeForCli(
  config: Pick<Config, 'home' | 'localAppData' | 'keyProvider'>,
  keyring?: Keyring,
): Promise<LegacyLine[]> {
  const home = adoptLegacyHome(config.home, config.localAppData)
  const file = resolvePaths(config.home).db
  let key: KeyReport | null = null
  const present = async () =>
    (await (keyring ?? credentialManager).get(KEYRING_SERVICE, keyringAccount(config.home))) !==
    null
  if (config.keyProvider === 'keyring' && existsSync(file) && !(await present())) {
    const db = openDatabase(file)
    try {
      key = await adoptLegacyKey({ ...config, db, keyring })
    } finally {
      db.close()
    }
  }
  return legacyLines(home, key)
}
