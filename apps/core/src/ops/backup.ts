// `cli backup now|list|verify|folder` (ADR-0021). Each works on the home's database while core
// runs: a snapshot copies it with SQLite's backup API, which takes turns with core's writes. The
// master key comes from where core keeps it, and none of these prints or logs it.
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { pino } from 'pino'
import { DatabaseSync } from 'node:sqlite'
import { BackupFormatError, exists, keyIdOf, readHeader, WrongKeyError } from '../backup/format.ts'
import { KeyStoreError, keyStoreFor, type KeyStore } from '../backup/keys.ts'
import { decodeRecoveryKey, RecoveryKeyError } from '../backup/recovery-key.ts'
import {
  AfterSwapError,
  FinishRefusedError,
  onCopy,
  restore,
  RestoreError,
  type RestoreReport,
} from '../backup/restore.ts'
import { runBackup, workDirOf, type RunResult } from '../backup/run.ts'
import { readFolder, writeFolder } from '../backup/settings.ts'
import {
  listSnapshots,
  missingBlobs,
  SNAPSHOT_SUFFIX,
  type SnapshotEntry,
} from '../backup/snapshot.ts'
import { SnapshotRefusedError, stageSnapshot, type StageResult } from '../backup/stage.ts'
import type { Config } from '../config.ts'
import { HomeInUseError } from '../home-lock.ts'
import { parseBackupName } from '../db/backup.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import { resolvePaths, type Paths } from '../paths.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { CliError, withDatabase } from './database.ts'

/** The home's master key, never created here: a home without one has nothing to back up yet. */
async function masterKey(config: Config): Promise<Buffer> {
  const paths = resolvePaths(config.home)
  const provider =
    config.keyProvider === 'file' ? fileProvider(paths.devMasterKey) : keyringProvider(config.home)
  const key = await provider.loadKey()
  if (key === null) throw new CliError('This home has no master key yet: start core once first.')
  return key
}

/** `cli backup now`: a manual snapshot, kept until the owner deletes it. */
export function backupNow(config: Config): Promise<RunResult> {
  return withDatabase(config, async (db) =>
    runBackup(
      {
        db,
        paths: resolvePaths(config.home),
        key: await masterKey(config),
        log: pino({ level: 'silent' }),
      },
      'manual',
    ),
  )
}

export interface ListedSnapshot extends SnapshotEntry {
  /** Blobs it lists that aren't in its folder; null when its manifest wasn't read. */
  missing: number | null
}

export interface ListedPlace {
  place: 'folder' | 'home'
  dir: string
  snapshots: ListedSnapshot[]
  /** Plain database copies (`silas-portals-...db`) in the data home: `cli install` makes them. */
  plain: number
}

/** `cli backup list`: the snapshots in the backup folder and in the data home, newest first. */
export function listBackups(
  config: Config,
): Promise<{ folder: string | null; places: ListedPlace[] }> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const key = await masterKey(config)
    const store = keyStoreFor(config)
    const folder = await readFolder(db)
    const places: ListedPlace[] = []
    const dirs = [
      ...(folder === null ? [] : [{ place: 'folder' as const, dir: folder }]),
      { place: 'home' as const, dir: paths.backups },
    ]
    for (const { place, dir } of dirs) {
      const snapshots: ListedSnapshot[] = []
      // The home's earlier keys too (#272): after a restore, its prerestore snapshot is under the
      // key the home had before, kept in the keyring under its id.
      let keys = [key]
      let entries = await listSnapshots(dir, keys)
      const kept = await keptKeys(
        store,
        entries.filter((e) => e.foreign).map((e) => e.keyId),
      )
      if (kept.length > 0) {
        keys = [key, ...kept]
        entries = await listSnapshots(dir, keys)
      }
      for (const entry of entries) {
        const own = keys.find((k) => keyIdOf(k) === entry.keyId)
        const missing =
          entry.manifest === null || own === undefined
            ? null
            : (await missingBlobs(dir, own, entry.manifest)).length
        snapshots.push({ ...entry, missing })
      }
      const plain =
        place === 'home'
          ? (await readdir(dir).catch(() => [])).filter((n) => parseBackupName(n) !== null).length
          : 0
      places.push({ place, dir, snapshots, plain })
    }
    return { folder, places }
  })
}

/** The keys the keyring keeps under these ids: the home's earlier ones. */
async function keptKeys(store: KeyStore, ids: readonly (string | null)[]): Promise<Buffer[]> {
  const found: Buffer[] = []
  for (const id of new Set(ids)) {
    if (id === null) continue
    const key = await store.byId(id)
    if (key !== null) found.push(key)
  }
  return found
}

/** A snapshot named by its path, or by its file name in the backup folder or the data home. */
async function findSnapshot(config: Config, arg: string, folder: string | null): Promise<string> {
  const paths = resolvePaths(config.home)
  const candidates =
    isAbsolute(arg) || arg.includes('/') || arg.includes('\\')
      ? [resolve(arg)]
      : [...(folder === null ? [] : [join(folder, arg)]), join(paths.backups, arg)]
  for (const file of candidates) {
    if (file.endsWith(SNAPSHOT_SUFFIX) && (await exists(file))) return file
  }
  throw new CliError(
    `No snapshot "${arg}" found. "cli backup list" shows them; give a file name from it, or a path.`,
  )
}

export interface VerifyReport extends Omit<StageResult, 'db'> {
  file: string
}

/**
 * `cli backup verify <snapshot>`: stages it in the data home and checks it as restore would, then
 * throws the staging folder away. Safe on real data: the home itself is never changed.
 */
export function verifyBackup(config: Config, arg: string): Promise<VerifyReport> {
  return withDatabase(config, async (db) => {
    const paths = resolvePaths(config.home)
    const file = await findSnapshot(config, arg, await readFolder(db))
    const key = await masterKey(config)
    const workDir = workDirOf(paths)
    await mkdir(workDir, { recursive: true })
    const stagingDir = join(workDir, `verify-${randomUUID()}`)
    try {
      // Under this home's key, or an earlier one the keyring keeps under its id (#272).
      const { keyId } = await readHeader(file)
      const kept = keyId === keyIdOf(key) ? [] : await keptKeys(keyStoreFor(config), [keyId])
      const staged = await stageSnapshot({
        file,
        keys: [key, ...kept],
        stagingDir,
        migrations: [CORE_MIGRATIONS, ...new PluginRegistry(PLUGINS).migrationSources()],
        writeBlobs: false,
      })
      const { manifest, secrets, blobs, missing, bad } = staged
      return { file, manifest, secrets, blobs, missing, bad }
    } catch (err) {
      if (err instanceof WrongKeyError || err instanceof SnapshotRefusedError) {
        throw new CliError(`${arg}: ${err.message}`)
      }
      if (err instanceof BackupFormatError) {
        throw new CliError(`${arg} can't be used: ${err.message}.`)
      }
      throw err
    } finally {
      await rm(stagingDir, { recursive: true, force: true })
    }
  })
}

const mb = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`
const placeOf = (place: 'folder' | 'home', dir: string) =>
  place === 'folder' ? `the backup folder ${dir}` : `${dir} (the data home, on this disk)`

/** What `cli backup now` made, in a few lines. */
export function formatBackupRun(run: RunResult): string[] {
  const lines: string[] = []
  if (run.fellBack !== null) {
    lines.push(
      `The backup folder failed: ${run.fellBack.message}. This snapshot went to the data home instead.`,
    )
  }
  const { outcome } = run
  if (!outcome.made) return [...lines, 'Nothing changed since the last snapshot: none made.']
  const { manifest } = outcome
  lines.push(
    `Made ${outcome.name} in ${placeOf(run.place, run.dir)}.`,
    `  database ${mb(manifest.database.bytes)}, ${String(manifest.blobs.length)} portal files ` +
      `(${String(outcome.newBlobs)} new), ${outcome.whole ? 'whole' : 'not whole'}; read back and verified`,
  )
  for (const p of outcome.problems) {
    lines.push(
      `  portal file ${p.plugin} ${p.id} is ${p.problem === 'damaged' ? "damaged (its bytes don't match its id)" : 'unreadable'} in the data home; ` +
        (p.saved ? 'its good copy from before is kept and listed' : 'it is left out'),
    )
  }
  if (run.pruned !== null) {
    if (run.pruned.stopped !== null) lines.push(`  pruned nothing: ${run.pruned.stopped}`)
    else if (run.pruned.snapshots.length + run.pruned.blobs > 0) {
      lines.push(
        `  pruned ${String(run.pruned.snapshots.length)} old snapshots and ` +
          `${String(run.pruned.blobs)} files no kept snapshot lists`,
      )
    }
  }
  return lines
}

/** `cli backup list`, newest first in each place. Time and kind come from each manifest. */
export function formatBackupList(list: { folder: string | null; places: ListedPlace[] }): string[] {
  const lines: string[] = []
  if (list.folder === null) {
    lines.push(
      'No backup folder is set, so there is no copy off this disk: "cli backup folder <folder>".',
    )
  }
  for (const p of list.places) {
    lines.push('', `In ${placeOf(p.place, p.dir)}:`)
    if (p.snapshots.length === 0) lines.push('  no snapshots')
    for (const s of p.snapshots) {
      if (s.manifest === null) {
        lines.push(
          `  ${s.name}  ${s.foreign ? `made with another key (key id ${s.keyId ?? '?'})` : `can't be read: ${s.problem ?? ''}`}`,
        )
        continue
      }
      const whole =
        s.missing === 0
          ? 'whole'
          : `not whole: ${String(s.missing)} of ${String(s.manifest.blobs.length)} files missing`
      lines.push(
        `  ${s.manifest.at}  ${s.manifest.kind.padEnd(10)}  ${mb(s.manifest.database.bytes)}, ` +
          `${String(s.manifest.blobs.length)} files, ${whole}  ${s.name}`,
      )
    }
    if (p.plain > 0) {
      lines.push(
        `  and ${String(p.plain)} plain database copies (silas-portals-*.db: cli install's, and older ones)`,
      )
    }
  }
  return lines
}

/** `cli backup verify`: what was checked, and whether it would restore. */
export function formatVerify(r: VerifyReport): string[] {
  const m = r.manifest
  const lines = [
    r.file,
    `  made ${m.at} (${m.kind}) by version ${m.app}, build ${m.build}`,
    `  every chunk authenticated; database ${mb(m.database.bytes)}, matches its hash, ` +
      'passes integrity_check, not newer than this app',
    `  ${String(r.secrets)} stored secrets, all open with the key it was made with`,
    `  ${String(r.blobs)} of ${String(m.blobs.length)} portal files match their ids`,
  ]
  if (r.missing.length > 0) {
    lines.push(
      `  ${String(r.missing.length)} portal files are missing from its folder: it isn't whole`,
    )
  }
  if (r.bad.length > 0) {
    lines.push(`  ${String(r.bad.length)} portal files don't open or don't match their ids`)
  }
  lines.push(
    r.missing.length + r.bad.length === 0
      ? 'Good: it would restore as it is.'
      : 'Not good as it is: a restore would leave those files out.',
  )
  return lines
}

const inside = (parent: string, child: string): boolean => {
  const rel = relative(resolve(parent), resolve(child))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/**
 * `cli backup folder [<folder> | none]`: shows the backup folder, or sets it. Only the owner runs
 * this; nothing else in core changes it (ADR-0013). The folder must exist, be writable and lie
 * outside the data home; it is never created here.
 */
export function backupFolder(config: Config, arg: string | undefined): Promise<string | null> {
  return withDatabase(config, async (db) => {
    if (arg === undefined) return readFolder(db)
    if (arg === 'none') {
      await writeFolder(db, null)
      return null
    }
    if (!isAbsolute(arg)) throw new CliError(`Give the folder's full path, like D:\\Backups.`)
    const folder = resolve(arg)
    if (inside(config.home, folder) || inside(folder, config.home)) {
      throw new CliError(
        'Pick a folder outside the data home, and not one that holds it: a backup there is lost with the home.',
      )
    }
    const s = await stat(folder).catch(() => null)
    if (!s?.isDirectory()) {
      throw new CliError(`${folder} isn't a folder: create it first (or plug the disk in).`)
    }
    const probe = join(folder, `.silas-portals-probe-${randomUUID().slice(0, 8)}.tmp`)
    try {
      await writeFile(probe, '', { flag: 'wx' })
    } catch (err) {
      throw new CliError(
        `Can't write to ${folder}: ${err instanceof Error ? err.message : String(err)}`,
      )
    } finally {
      await rm(probe, { force: true })
    }
    await writeFolder(db, folder)
    return folder
  })
}

export interface RestoreArgs {
  /** A snapshot's path or file name; null with `finish`. */
  snapshot: string | null
  replace: boolean
  partial: boolean
  finish: boolean
}

/** `backup restore [<snapshot>] [--replace] [--partial] [--finish]`, as the CLI passes it. */
export function parseRestoreArgs(args: readonly string[]): RestoreArgs {
  const flags = new Set(args.filter((a) => a.startsWith('--')))
  const rest = args.filter((a) => !a.startsWith('--'))
  for (const f of flags) {
    if (!['--replace', '--partial', '--finish'].includes(f))
      throw new CliError(`Unknown option ${f}.`)
  }
  const finish = flags.has('--finish')
  if (rest.length > 1 || (rest.length === 0 && !finish)) {
    throw new CliError('Usage: backup restore <snapshot> [--replace] [--partial], or --finish.')
  }
  return {
    snapshot: rest[0] ?? null,
    replace: flags.has('--replace'),
    partial: flags.has('--partial'),
    finish,
  }
}

/**
 * The backup folder as the home's database names it, read from a copy so the live files are never
 * opened: null when there is none, or the database is damaged (a full path still finds it).
 */
async function folderOf(paths: Paths): Promise<string | null> {
  return onCopy(paths, (file) => {
    const sqlite = new DatabaseSync(file)
    try {
      const row = sqlite
        .prepare("SELECT value FROM settings WHERE owner = 'core' AND key = 'backup.folder'")
        .get()
      const value = row === undefined ? null : (JSON.parse(String(row.value)) as unknown)
      return typeof value === 'string' && value !== '' ? value : null
    } finally {
      sqlite.close()
    }
  }).catch(() => null)
}

/**
 * `cli backup restore`: puts a snapshot back, with core stopped (restore.ts). The key comes from
 * the keyring, or `typedKey` asks for the recovery key when the snapshot is another key's. The
 * live database is only read, never opened as core opens it: it may be the damaged thing this
 * restore replaces. Tests pass `keys` to stand in for Credential Manager.
 */
export async function restoreBackup(
  config: Config,
  args: RestoreArgs,
  typedKey: () => Promise<string | null>,
  keys: KeyStore = keyStoreFor(config),
): Promise<RestoreReport & { file: string | null }> {
  const paths = resolvePaths(config.home)
  let file: string | null = null
  if (args.snapshot !== null && !(await exists(paths.restoreMarker))) {
    const folder = (await exists(paths.db)) ? await folderOf(paths) : null
    file = await findSnapshot(config, args.snapshot, folder)
  }
  await mkdir(paths.home, { recursive: true })
  try {
    const report = await restore({
      paths,
      file,
      keys,
      typedKey: async () => {
        const text = await typedKey()
        if (text === null || text.trim() === '') return null
        try {
          return decodeRecoveryKey(text)
        } catch (err) {
          if (err instanceof RecoveryKeyError) throw new CliError(err.message)
          throw err
        }
      },
      replace: args.replace,
      partial: args.partial,
      migrations: [CORE_MIGRATIONS, ...new PluginRegistry(PLUGINS).migrationSources()],
    })
    return { ...report, file }
  } catch (err) {
    if (err instanceof HomeInUseError) {
      throw new CliError(
        'Silas Portals is running on this home: quit it (the tray, then Quit) first.',
      )
    }
    const why = err instanceof Error ? err.message : String(err)
    if (err instanceof AfterSwapError) {
      throw new CliError(`The data is restored, but ${why}. Run "cli doctor".`)
    }
    if (err instanceof FinishRefusedError) throw new CliError(err.message)
    // After the marker the home is part way through the swap: finishing is the way on.
    if (await exists(paths.restoreMarker)) {
      throw new CliError(
        `The restore stopped part way (${why}). Run "cli backup restore --finish" to finish it.`,
      )
    }
    if (
      err instanceof RestoreError ||
      err instanceof WrongKeyError ||
      err instanceof SnapshotRefusedError ||
      err instanceof KeyStoreError
    ) {
      throw new CliError(`Nothing was restored: ${err.message}`)
    }
    if (err instanceof BackupFormatError) {
      throw new CliError(`Nothing was restored: that snapshot can't be used: ${err.message}.`)
    }
    throw err
  }
}

/** What a restore did, and what the owner does next. */
export function formatRestore(r: RestoreReport & { file: string | null }): string[] {
  // A restore with no stored secret proves the key by the key id the database recorded: said
  // plainly, never as "secrets open".
  const proof =
    r.secrets > 0
      ? `${String(r.secrets)} stored secrets open with this home's key`
      : "there is no stored secret to prove the key with; the database's recorded key id matches it"
  if (r.manifest === null) {
    return [
      `Finished the interrupted restore: ${proof}.`,
      ...(r.replaced === null
        ? []
        : [`The replaced files are kept as they were in ${r.replaced}; delete it when happy.`]),
      'Start Silas Portals, then run "cli doctor".',
    ]
  }
  const m = r.manifest
  const lines = [
    `Restored ${r.file ?? ''}: made ${m.at} (${m.kind}) by version ${m.app}.`,
    `  The home's key is now the backup's: ${proof}.`,
    `  ${String(r.blobs)} of ${String(m.blobs.length)} portal files are back.`,
  ]
  if (r.leftOut.length > 0) {
    lines.push(`  ${String(r.leftOut.length)} portal files were left out (--partial).`)
  }
  if (r.safety !== null) {
    lines.push(`  What was here is in the snapshot ${r.safety}, in the data home's backups folder.`)
  }
  if (r.replaced !== null) {
    lines.push(
      `  The replaced files are kept as they were in ${r.replaced}: plain, so delete that folder`,
      '  once you are happy with the restore.',
    )
  }
  if (r.previousKeyId !== null) {
    lines.push(`  The home's previous key is kept under key id ${r.previousKeyId}.`)
  }
  lines.push(
    '  The backup folder and the export folders were cleared: they named places on the old',
    '  machine. Set them again ("cli backup folder <folder>").',
    'Next: start Silas Portals and run "cli doctor". Ring and WHOOP may ask you to sign in again.',
    'Never run the old hub at the same time: they would fight over Telegram.',
  )
  return lines
}
