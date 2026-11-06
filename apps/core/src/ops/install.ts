// `cli install`: one command puts a staged build in the app's folder (#192). It copies the stage
// beside the install folder, backs the database up, asks the shell to quit, swaps the folders with
// two renames (keeping the previous install), starts the app and waits for it to be healthy. A
// build that isn't healthy is swapped back, unless it has already migrated the database.
// `--rollback` puts the previous install back later, under the same rule.
//
// Beside <install>, this command uses:
//   .new          the copy of the stage, made and used within one run
//   .prev         the previous install, with install-record.json (what the database held then)
//   .prev.old     an older .prev, set aside until the swap has worked
//   .rolled-back  a build that was taken out again; deleted when it can be
//   .lock         one run at a time
// Windows refuses to rename a folder while a program in it runs, so a rename that works is also
// the proof that the app has quit. The stage is copied, never moved: this Node runs from it.
// Everything that touches the running app is an InstallSystem, so tests swap it
// (install-run.ts has the real one).
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { backupDatabase, pruneBackups } from '../db/backup.ts'
import { openDatabase } from '../db/client.ts'
import { resolvePaths } from '../paths.ts'
import { BUILD_FILE, DEV_BUILD, readBuild, sameBuild, type BuildInfo } from '../version.ts'
import { CliError } from './database.ts'

export const SHELL_EXE = 'SilasPortals.exe'

/** What a staged build must hold before it is installed. */
export const STAGE_FILES: readonly string[] = [
  SHELL_EXE,
  'node.exe',
  join('core', 'core.mjs'),
  join('core', 'cli.mjs'),
  join('core', BUILD_FILE),
]

/** Kept in the previous install: what the database held when that build was replaced. */
export const RECORD_FILE = 'install-record.json'

export interface InstallOptions {
  /** The staged build: by default the folder this CLI runs from. */
  stage: string
  /** The app's folder. */
  install: string
  /** The data home the app runs on. */
  home: string
  /** End the shell's processes when it doesn't quit by itself. */
  force: boolean
  /** How long the started app has to become healthy. */
  healthMs: number
  /** How long it must then stay healthy. */
  settleMs: number
  /** How long the shell gets to quit before the owner is reminded (or `force` ends it). */
  quitMs: number
  /** When a run stops waiting for the install folder to be free. */
  giveUpMs: number
}

export const DEFAULT_TIMES = {
  healthMs: 30_000,
  settleMs: 3_000,
  quitMs: 20_000,
  giveUpMs: 5 * 60_000,
} as const

export interface Health {
  ok: boolean
  /** What was seen, in plain words: it ends a sentence such as "Not healthy after 30 s: …". */
  detail: string
}

/** The parts that touch the running app and the clock. */
export interface InstallSystem {
  /** Asks the shell running on the home to quit, and returns once it has been asked. */
  askQuit(): Promise<void>
  /** Ends every process that runs from this folder. */
  forceQuit(dir: string): Promise<void>
  /** Starts the app from the install folder. */
  start(): Promise<void>
  /** One look at the running app: is this build up, and is Telegram polling if it is on? */
  probe(expect: BuildInfo): Promise<Health>
  rename(from: string, to: string): Promise<void>
  sleep(ms: number): Promise<void>
  now(): number
  say(line: string): void
}

const AppliedSchema = z.object({ owner: z.string(), id: z.string() })
export type Applied = z.infer<typeof AppliedSchema>

const RecordSchema = z.object({
  /** The build that took this one's place. */
  replacedBy: z.string(),
  replacedAt: z.string(),
  /** The database backup taken before the swap; null when the home had no database. */
  backup: z.string().nullable(),
  /** Every migration the database had applied before the newer build started. */
  migrations: z.array(AppliedSchema),
})
export type InstallRecord = z.infer<typeof RecordSchema>

export function appliedMigrations(sqlite: DatabaseSync): Applied[] {
  const hasTable =
    sqlite
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_migrations'")
      .get() !== undefined
  if (!hasTable) return []
  const rows = sqlite
    .prepare('SELECT owner, id FROM _migrations ORDER BY owner, id')
    .all() as unknown as Applied[]
  return rows.map(({ owner, id }) => ({ owner, id }))
}

/**
 * The migrations an older build would refuse the database for (db/migrate.ts): new ones for core
 * or for a plugin that had migrations before. A brand-new plugin's are ignored by the older build.
 */
export function movedOn(before: readonly Applied[], now: readonly Applied[]): Applied[] {
  const key = (m: Applied): string => `${m.owner}/${m.id}`
  const had = new Set(before.map(key))
  const owners = new Set(['core', ...before.map((m) => m.owner)])
  return now.filter((m) => owners.has(m.owner) && !had.has(key(m)))
}

const names = (migrations: readonly Applied[]): string =>
  migrations.map((m) => `${m.owner}/${m.id}`).join(', ')

/** What the home's database has applied; null when the home has no database yet. */
function readApplied(home: string): Applied[] | null {
  const { db: file } = resolvePaths(home)
  if (!existsSync(file)) return null
  const db = openDatabase(file)
  try {
    return appliedMigrations(db.sqlite)
  } finally {
    db.close()
  }
}

/** A backup of the database as it is: nothing is migrated, since this build may be newer. */
async function backUp(home: string): Promise<{ file: string; applied: Applied[] } | null> {
  const paths = resolvePaths(home)
  if (!existsSync(paths.db)) return null
  const db = openDatabase(paths.db)
  try {
    await mkdir(paths.backups, { recursive: true })
    const file = await backupDatabase(db.sqlite, paths.backups, 'install')
    await pruneBackups(paths.backups)
    return { file, applied: appliedMigrations(db.sqlite) }
  } finally {
    db.close()
  }
}

async function readRecord(dir: string): Promise<InstallRecord | null> {
  try {
    return RecordSchema.parse(JSON.parse(await readFile(join(dir, RECORD_FILE), 'utf8')))
  } catch {
    return null
  }
}

const beside = (install: string) => ({
  fresh: `${install}.new`,
  prev: `${install}.prev`,
  older: `${install}.prev.old`,
  undone: `${install}.rolled-back`,
  lock: `${install}.lock`,
})

const describe = (build: BuildInfo | null): string =>
  build === null ? 'none' : build.id === DEV_BUILD.id ? 'unstamped' : build.id

const buildIn = (dir: string): BuildInfo | null =>
  existsSync(dir) ? readBuild(join(dir, 'core')) : null

const seconds = (ms: number): string => String(Math.round(ms / 1000))
const minutes = (ms: number): string => {
  const n = Math.max(1, Math.round(ms / 60_000))
  return n === 1 ? '1 minute' : `${String(n)} minutes`
}

/** Whether `inner` is `outer` or a folder in it. */
function within(inner: string, outer: string): boolean {
  const rel = relative(resolve(outer), resolve(inner))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function checkStage(stage: string, what = 'a complete staged build'): BuildInfo {
  const missing = STAGE_FILES.filter((f) => !existsSync(join(stage, f)))
  if (missing.length > 0) {
    throw new CliError(
      `${stage} isn't ${what}: it has no ${missing.join(', ')}. Nothing was changed. ` +
        'Stage a build again, or name its folder with --stage.',
    )
  }
  return readBuild(join(stage, 'core'))
}

function refuseOwnFolder(stage: string, install: string): void {
  if (!within(stage, install) && !within(install, stage)) return
  throw new CliError(
    `This command runs from ${stage}, which is the install folder ${install} or overlaps it, ` +
      'and a program running in the install folder blocks the swap. Nothing was changed. ' +
      "Run install.cmd from a staged build's own folder.",
  )
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** One install or rollback at a time: a file holding the running one's process id. */
async function withLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  await mkdir(dirname(file), { recursive: true })
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile(file, String(process.pid), { flag: 'wx' })
      break
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      const pid = Number((await readFile(file, 'utf8').catch(() => '')).trim())
      const known = Number.isInteger(pid) && pid > 0
      // Left behind by a run that was cut off: its process is gone.
      if (attempt === 0 && known && !isRunning(pid)) {
        await rm(file, { force: true })
        continue
      }
      throw new CliError(
        `Another install is running${known ? ` (process ${String(pid)})` : ''}: ${file} exists. ` +
          'Nothing was changed. If none is running, delete that file and run this again.',
      )
    }
  }
  try {
    return await run()
  } finally {
    await rm(file, { force: true })
  }
}

const tidy = (path: string): Promise<void> =>
  rm(path, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)

/** Puts right what a run that was cut off left behind: an older .prev that was set aside. */
async function heal(install: string, sys: InstallSystem): Promise<void> {
  const f = beside(install)
  if (!existsSync(f.older)) return
  if (existsSync(f.prev)) await tidy(f.older)
  else {
    await sys.rename(f.older, f.prev)
    sys.say(`An earlier run was cut off: ${f.prev} is back in its place.`)
  }
}

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'])

/**
 * Renames the install folder away once nothing in it runs. After `quitMs` it reminds the owner,
 * or with `force` ends the folder's processes; after `giveUpMs` it returns false.
 */
async function moveWhenFree(
  from: string,
  to: string,
  opts: InstallOptions,
  force: boolean,
  sys: InstallSystem,
): Promise<boolean> {
  const started = sys.now()
  let nudged = false
  for (;;) {
    try {
      await sys.rename(from, to)
      return true
    } catch (err) {
      if (!BUSY.has((err as NodeJS.ErrnoException).code ?? '')) throw err
    }
    const waited = sys.now() - started
    if (waited >= opts.giveUpMs) return false
    if (waited >= opts.quitMs && !nudged) {
      nudged = true
      if (force) {
        sys.say(`It is still running after ${seconds(waited)} s: ending its processes.`)
        await sys.forceQuit(from)
      } else {
        sys.say(
          `It is still running after ${seconds(waited)} s. Quit Silas Portals from its tray icon ` +
            '(an older build opens its hub window instead of quitting). Waiting up to ' +
            `${minutes(opts.giveUpMs - waited)} more; --force ends it without asking.`,
        )
      }
    }
    await sys.sleep(500)
  }
}

/** Waits until the app has been healthy for `settleMs`, or isn't healthy when `healthMs` is up. */
async function waitHealthy(
  expect: BuildInfo,
  opts: InstallOptions,
  sys: InstallSystem,
): Promise<Health> {
  const deadline = sys.now() + opts.healthMs
  let since: number | null = null
  for (;;) {
    const health = await sys.probe(expect)
    if (health.ok) {
      since ??= sys.now()
      if (sys.now() - since >= opts.settleMs) return health
    } else {
      since = null
      if (sys.now() >= deadline) return health
    }
    await sys.sleep(500)
  }
}

export async function install(opts: InstallOptions, sys: InstallSystem): Promise<number> {
  const { stage, install: dir, home } = opts
  const f = beside(dir)
  const logs = resolvePaths(home).logs
  const staged = checkStage(stage)
  refuseOwnFolder(stage, dir)
  const installed = buildIn(dir)
  sys.say(`Staged build ${describe(staged)}; installed build ${describe(installed)}.`)
  // An install with no stamp is from before builds had one, so it differs.
  if (installed !== null && installed.id !== DEV_BUILD.id && sameBuild(staged, installed)) {
    sys.say(
      `Build ${staged.id} is already installed: nothing to do. ` +
        "If it isn't running, start Silas Portals from the Start menu.",
    )
    return 0
  }

  return withLock(f.lock, async () => {
    await heal(dir, sys)
    let before: { file: string; applied: Applied[] } | null = null
    // Whether this run moved the installed build to .prev.
    let setAside = false
    try {
      await tidy(f.fresh)
      await cp(stage, f.fresh, { recursive: true })
      if (!sameBuild(checkStage(f.fresh, 'a complete copy of the staged build'), staged)) {
        throw new CliError(`${stage} changed while it was copied. Nothing was changed: run it again.`)
      }
      sys.say(`Copied the staged build to ${f.fresh}.`)

      before = await backUp(home)
      sys.say(
        before === null
          ? `No database in ${home} yet: nothing to back up.`
          : `Backed up the database to ${before.file}.`,
      )

      if (existsSync(dir)) {
        const record: InstallRecord = {
          replacedBy: staged.id,
          replacedAt: new Date(sys.now()).toISOString(),
          backup: before?.file ?? null,
          migrations: before?.applied ?? [],
        }
        // Written before the rename, so it is in .prev the moment .prev exists.
        await writeFile(join(dir, RECORD_FILE), JSON.stringify(record, null, 2) + '\n')
        if (existsSync(f.prev)) await sys.rename(f.prev, f.older)
        await sys.askQuit()
        sys.say('Asked Silas Portals to quit.')
        if (!(await moveWhenFree(dir, f.prev, opts, opts.force, sys))) {
          await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
          throw new CliError(
            `Silas Portals didn't quit within ${minutes(opts.giveUpMs)}, so nothing was ` +
              `changed: build ${describe(installed)} is still installed and running. ` +
              'Quit it from its tray icon and run this again, or run this again with --force.',
          )
        }
        setAside = true
      }
    } catch (err) {
      // Nothing has been swapped yet: leave things as they were.
      await tidy(f.fresh)
      if (!existsSync(f.prev) && existsSync(f.older)) await sys.rename(f.older, f.prev)
      throw err
    }

    try {
      await sys.rename(f.fresh, dir)
    } catch (err) {
      if (setAside) {
        await sys.rename(f.prev, dir)
        if (existsSync(f.older)) await sys.rename(f.older, f.prev)
        await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
        await sys.start()
      }
      throw new CliError(
        `The new build couldn't be moved into ${dir} (${(err as Error).message}). ` +
          (setAside
            ? `Build ${describe(installed)} is back in place and was started again. `
            : `Nothing was in ${dir} before, so nothing is there now. `) +
          `The copy is in ${f.fresh}. Next: run this again.`,
      )
    }
    // The build just set aside, or the one a cut-off run left there.
    const hadPrevious = existsSync(f.prev)
    await tidy(f.older)
    sys.say(
      `Swapped: build ${describe(staged)} is in ${dir}` +
        (hadPrevious ? `, and the previous build is kept in ${f.prev}.` : '.'),
    )

    await sys.start()
    sys.say('Started Silas Portals.')
    const health = await waitHealthy(staged, opts, sys)
    if (health.ok) {
      sys.say(`Healthy: ${health.detail}.`)
      return 0
    }
    sys.say(`Not healthy after ${seconds(opts.healthMs)} s: ${health.detail}.`)

    const backupNote =
      before === null ? '' : ` The database backup from before the install is ${before.file}.`
    const moved = movedOn(before?.applied ?? [], readApplied(home) ?? [])
    if (moved.length > 0) {
      sys.say(
        `The new build has already migrated the database (${names(moved)}), and the previous ` +
          `build refuses a database like that. So build ${describe(staged)} stays in ${dir}, ` +
          `not healthy.${backupNote} Next: read ${join(logs, 'core.log')} for the cause; ` +
          'a fixed build installs over this one with the same command.',
      )
      return 1
    }
    if (!hadPrevious) {
      sys.say(
        `There is no previous install to put back, so build ${describe(staged)} stays in ${dir}, ` +
          `not healthy. Next: read ${join(logs, 'core.log')} for the cause.`,
      )
      return 1
    }

    const previous = buildIn(f.prev) ?? DEV_BUILD
    await sys.askQuit()
    sys.say('Asked the new build to quit.')
    await tidy(f.undone)
    // The owner didn't choose this build's fate: one that won't quit when asked is ended.
    if (!(await moveWhenFree(dir, f.undone, opts, true, sys))) {
      sys.say(
        `The new build is still running and its folder couldn't be moved, so build ` +
          `${describe(staged)} stays in ${dir}, not healthy. The previous build is in ${f.prev}. ` +
          'Next: quit Silas Portals from its tray icon, then run this command with --rollback.',
      )
      return 1
    }
    await sys.rename(f.prev, dir)
    await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
    await tidy(f.undone)
    sys.say(`Swapped back: build ${describe(previous)} is in ${dir} again.`)
    await sys.start()
    sys.say('Started Silas Portals.')
    const again = await waitHealthy(previous, opts, sys)
    sys.say(
      again.ok
        ? `Healthy: ${again.detail}.`
        : `Not healthy either after ${seconds(opts.healthMs)} s: ${again.detail}. ` +
            `Next: read ${join(logs, 'core.log')}.`,
    )
    sys.say(
      `The install was undone, because build ${describe(staged)} wasn't healthy: ` +
        `${health.detail}. The staged build is still in ${stage}.${backupNote}`,
    )
    return 1
  })
}

export async function rollback(opts: InstallOptions, sys: InstallSystem): Promise<number> {
  const { stage, install: dir, home } = opts
  const f = beside(dir)
  refuseOwnFolder(stage, dir)

  return withLock(f.lock, async () => {
    await heal(dir, sys)
    if (!existsSync(f.prev)) {
      throw new CliError(
        `There is no previous install at ${f.prev}: nothing to roll back to. Nothing was changed.`,
      )
    }
    const record = await readRecord(f.prev)
    if (record === null) {
      throw new CliError(
        `${f.prev} has no readable ${RECORD_FILE}, so this command can't tell whether the ` +
          'database has moved on since that build ran. Nothing was changed.',
      )
    }
    const current = buildIn(dir)
    const previous = buildIn(f.prev) ?? DEV_BUILD
    const moved = movedOn(record.migrations, readApplied(home) ?? [])
    if (moved.length > 0) {
      throw new CliError(
        `Can't roll back: build ${describe(current)} has migrated the database ` +
          `(${names(moved)}), and build ${describe(previous)} refuses a database like that. ` +
          'Nothing was changed. ' +
          (record.backup === null
            ? 'There is no backup from before that install. '
            : `The backup from before that install is ${record.backup}; `) +
          "putting a backup back needs the restore command, which doesn't exist yet (#71).",
      )
    }

    sys.say(`Rolling back from build ${describe(current)} to build ${describe(previous)}.`)
    if (existsSync(dir)) {
      await sys.askQuit()
      sys.say('Asked Silas Portals to quit.')
      await tidy(f.undone)
      if (!(await moveWhenFree(dir, f.undone, opts, opts.force, sys))) {
        throw new CliError(
          `Silas Portals didn't quit within ${minutes(opts.giveUpMs)}, so nothing was ` +
            `changed: build ${describe(current)} is still installed and running. ` +
            'Quit it from its tray icon and run this again, or run this again with --force.',
        )
      }
    }
    try {
      await sys.rename(f.prev, dir)
    } catch (err) {
      if (existsSync(f.undone)) {
        await sys.rename(f.undone, dir)
        await sys.start()
      }
      throw new CliError(
        `The previous build couldn't be moved into ${dir} (${(err as Error).message}). ` +
          `Build ${describe(current)} is back in place and was started again.`,
      )
    }
    await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
    await tidy(f.undone)
    sys.say(`Swapped back: build ${describe(previous)} is in ${dir}.`)

    await sys.start()
    sys.say('Started Silas Portals.')
    const health = await waitHealthy(previous, opts, sys)
    if (health.ok) {
      sys.say(`Healthy: ${health.detail}.`)
      return 0
    }
    sys.say(
      `Not healthy after ${seconds(opts.healthMs)} s: ${health.detail}. ` +
        `Build ${describe(previous)} stays in ${dir}. Next: read ` +
        `${join(resolvePaths(home).logs, 'core.log')} for the cause.`,
    )
    return 1
  })
}
