// `cli install`: one command puts a staged build in the app's folder (#192). It copies the stage
// beside the install folder, asks the shell to quit, backs the database up, swaps the folders with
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
// Windows lets a folder be renamed while a program runs from it, so a rename proves nothing:
// before any swap the command waits until neither the shell nor core's Node runs from the
// install folder (InstallSystem.running). The stage is copied, never moved: this Node runs from
// it. Everything that touches the running app is an InstallSystem, so tests swap it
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
  /** The folder the command was run in: one inside the install folder would block the swap. */
  cwd: string
  /** End the shell's processes when it doesn't quit by itself. */
  force: boolean
  /** How long the started app's core has to answer as the expected build. */
  healthMs: number
  /**
   * How long, from the start, Telegram's poller has to show polling once core answers: a first
   * poll that fails fast only comes back after the next long poll (telegram/service.ts).
   */
  telegramMs: number
  /** How long it must then stay healthy. */
  settleMs: number
  /** How long the shell gets to quit before the owner is reminded (or `force` ends it). */
  quitMs: number
  /** When a run stops waiting for the install folder to be free. */
  giveUpMs: number
}

export const DEFAULT_TIMES = {
  healthMs: 30_000,
  telegramMs: 90_000,
  settleMs: 3_000,
  quitMs: 20_000,
  giveUpMs: 5 * 60_000,
} as const

export interface Health {
  ok: boolean
  /** What was seen, in plain words: it ends a sentence such as "Not healthy after 30 s: …". */
  detail: string
  /** Not healthy, but core itself answers as the expected build: only Telegram isn't polling. */
  coreUp?: boolean
}

/** A health check's last look, and how long it waited for it. */
type Waited = Health & { waitedMs: number }

/** The parts that touch the running app and the clock. */
export interface InstallSystem {
  /** Asks the shell running on the home to quit, and returns once it has been asked. */
  askQuit(): Promise<void>
  /** Whether the app still runs from this folder: its shell or the Node that runs core. */
  running(dir: string): Promise<boolean>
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
 * "Had migrations" is read from the database, not from the older build's folder, so one case is
 * missed: a plugin the older build shipped a migrations folder for, with none applied yet. A
 * build that has started once has applied all of its own.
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

function refuseOwnFolder(stage: string, install: string, cwd: string): void {
  if (within(stage, install) || within(install, stage)) {
    throw new CliError(
      `This command runs from ${stage}, which is the install folder ${install} or overlaps it, ` +
        'so its own Node would count as the app still running. Nothing was changed. ' +
        "Run install.cmd from a staged build's own folder.",
    )
  }
  if (within(cwd, install)) {
    throw new CliError(
      `This terminal's current folder is inside the install folder ${install}, which Windows ` +
        "then won't let be renamed. Nothing was changed. Change to another folder (cd ~) " +
        'and run this again.',
    )
  }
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

/**
 * Waits until nothing runs from the install folder. After `quitMs` it reminds the owner, or with
 * `force` ends the folder's processes (again every few seconds while any is left); after
 * `giveUpMs` it returns false.
 */
async function waitForQuit(
  dir: string,
  opts: InstallOptions,
  force: boolean,
  sys: InstallSystem,
): Promise<boolean> {
  const started = sys.now()
  let nudgedAt: number | null = null
  while (await sys.running(dir)) {
    const waited = sys.now() - started
    if (waited >= opts.giveUpMs) return false
    if (waited >= opts.quitMs) {
      if (force && (nudgedAt === null || sys.now() - nudgedAt >= 5000)) {
        if (nudgedAt === null) {
          sys.say(`It is still running after ${seconds(waited)} s: ending its processes.`)
        }
        nudgedAt = sys.now()
        await sys.forceQuit(dir)
      } else if (nudgedAt === null) {
        nudgedAt = sys.now()
        sys.say(
          `It is still running after ${seconds(waited)} s. Quit Silas Portals from its tray icon ` +
            '(an older build opens its hub window instead of quitting). Waiting up to ' +
            `${minutes(opts.giveUpMs - waited)} more; --force ends it without asking.`,
        )
      }
    }
    await sys.sleep(500)
  }
  return true
}

const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])

/**
 * A rename that waits out a passing lock for about ten seconds: a virus scanner's, or a short-lived
 * program from the folder that isn't the app, such as Claude Code's status line on its Node.
 */
async function renameSoon(from: string, to: string, sys: InstallSystem): Promise<void> {
  // Windows reports a folder in the way as "not permitted", which would look like a lock.
  if (existsSync(to)) throw new Error(`${to} is in the way`)
  for (let attempt = 0; ; attempt++) {
    try {
      await sys.rename(from, to)
      return
    } catch (err) {
      if (attempt >= 20 || !BUSY.has((err as NodeJS.ErrnoException).code ?? '')) throw err
    }
    await sys.sleep(500)
  }
}

/**
 * Takes the build in the install folder out and puts .prev in its place. If .prev can't be moved
 * in, the build that was taken out goes back, so the folder is never left empty by a failure.
 */
async function putPreviousBack(dir: string, sys: InstallSystem): Promise<void> {
  const f = beside(dir)
  await tidy(f.undone)
  const tookOut = existsSync(dir)
  if (tookOut) await renameSoon(dir, f.undone, sys)
  try {
    await renameSoon(f.prev, dir, sys)
  } catch (err) {
    if (tookOut) await renameSoon(f.undone, dir, sys)
    throw err
  }
  await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
  await tidy(f.undone)
}

/**
 * Waits until the app has been healthy for `settleMs`, in two stages: core must answer as the
 * expected build within `healthMs`, and Telegram then has until `telegramMs` from the start (or
 * `healthMs`, if longer) to show polling. Returns as soon as both hold, or at the deadline missed.
 */
async function waitHealthy(
  expect: BuildInfo,
  opts: InstallOptions,
  sys: InstallSystem,
): Promise<Waited> {
  const started = sys.now()
  const coreBy = started + opts.healthMs
  const allBy = started + Math.max(opts.healthMs, opts.telegramMs)
  let since: number | null = null
  for (;;) {
    const health = await sys.probe(expect)
    const now = sys.now()
    if (health.ok) {
      since ??= now
      if (now - since >= opts.settleMs) return { ...health, waitedMs: now - started }
    } else {
      since = null
      if (now >= (health.coreUp === true ? allBy : coreBy)) {
        return { ...health, waitedMs: now - started }
      }
    }
    await sys.sleep(500)
  }
}

export async function install(opts: InstallOptions, sys: InstallSystem): Promise<number> {
  const { stage, install: dir, home } = opts
  const f = beside(dir)
  const logs = resolvePaths(home).logs
  const staged = checkStage(stage)
  refuseOwnFolder(stage, dir, opts.cwd)
  const installed = buildIn(dir)
  sys.say(`Staged build ${describe(staged)}; installed build ${describe(installed)}.`)

  return withLock(f.lock, async () => {
    await heal(dir, sys)
    // An install with no stamp is from before builds had one, so it differs.
    if (installed !== null && installed.id !== DEV_BUILD.id && sameBuild(staged, installed)) {
      // Nothing to swap. A run that was cut off after its swap leaves the app stopped, though.
      await tidy(f.fresh)
      const now = await sys.probe(staged)
      if (now.ok) {
        sys.say(`Build ${staged.id} is already installed and healthy: nothing to do.`)
        return 0
      }
      sys.say(`Build ${staged.id} is already installed, but ${now.detail}: starting it.`)
      await sys.start()
      const health = await waitHealthy(staged, opts, sys)
      if (health.ok) {
        sys.say(`Healthy: ${health.detail}.`)
        return 0
      }
      // Most likely an earlier run of this line was cut off after its swap: say so, and the way back.
      const previous = buildIn(f.prev)
      sys.say(
        `Not healthy after ${seconds(health.waitedMs)} s: ${health.detail}. Build ${staged.id} ` +
          `was already in ${dir}, probably from an earlier run that was cut off, so this run ` +
          `left it there. Next: read ${join(logs, 'core.log')} for the cause. ` +
          (previous === null
            ? `There is no previous install in ${f.prev} to go back to.`
            : `To go back to build ${describe(previous)}, run: ` +
              `& "${join(stage, 'install.cmd')}" --rollback`),
      )
      return 1
    }
    let before: { file: string; applied: Applied[] } | null
    // Whether this run moved the installed build to .prev.
    let setAside = false
    try {
      await tidy(f.fresh)
      await cp(stage, f.fresh, { recursive: true })
      if (!sameBuild(checkStage(f.fresh, 'a complete copy of the staged build'), staged)) {
        throw new CliError(
          `${stage} changed while it was copied. Nothing was changed: run it again.`,
        )
      }
      sys.say(`Copied the staged build to ${f.fresh}.`)

      // Taken once the app has quit and closed the database, so nothing written while this run
      // waited for the quit is missing from it.
      const takeBackup = async (): Promise<{ file: string; applied: Applied[] } | null> => {
        const taken = await backUp(home)
        sys.say(
          taken === null
            ? `No database in ${home} yet: nothing to back up.`
            : `Backed up the database to ${taken.file}.`,
        )
        return taken
      }

      if (!existsSync(dir)) before = await takeBackup()
      else {
        await sys.askQuit()
        sys.say('Asked Silas Portals to quit.')
        if (!(await waitForQuit(dir, opts, opts.force, sys))) {
          throw new CliError(
            `Silas Portals didn't quit within ${minutes(opts.giveUpMs)}, so nothing was ` +
              `changed: build ${describe(installed)} is still installed and running. ` +
              'Quit it from its tray icon and run this again, or run this again with --force.',
          )
        }
        try {
          before = await takeBackup()
          const record: InstallRecord = {
            replacedBy: staged.id,
            replacedAt: new Date(sys.now()).toISOString(),
            backup: before?.file ?? null,
            migrations: before?.applied ?? [],
          }
          // Written before the rename, so it is in .prev the moment .prev exists.
          await writeFile(join(dir, RECORD_FILE), JSON.stringify(record, null, 2) + '\n')
        } catch (err) {
          // The app has quit, but there is no backup: start it again as it was.
          await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
          await sys.start()
          throw new CliError(
            `The database couldn't be backed up (${(err as Error).message}), so nothing was ` +
              `changed. Build ${describe(installed)} was started again. Next: run this again.`,
          )
        }
        try {
          if (existsSync(f.prev)) await renameSoon(f.prev, f.older, sys)
          await renameSoon(dir, f.prev, sys)
        } catch (err) {
          // The app has quit, but its folder couldn't be set aside: start it again as it was.
          await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
          await sys.start()
          throw new CliError(
            `${dir} couldn't be set aside (${(err as Error).message}), so nothing was changed. ` +
              `Build ${describe(installed)} was started again. Next: run this again.`,
          )
        }
        setAside = true
      }
    } catch (err) {
      // Nothing has been swapped yet: leave things as they were, and report the first failure.
      await tidy(f.fresh)
      if (!existsSync(f.prev) && existsSync(f.older)) {
        await sys.rename(f.older, f.prev).catch(() => undefined)
      }
      throw err
    }

    try {
      await renameSoon(f.fresh, dir, sys)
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
    sys.say(`Not healthy after ${seconds(health.waitedMs)} s: ${health.detail}.`)

    const backupNote =
      before === null ? '' : ` The database backup from before the install is ${before.file}.`
    const stays = (migrated: readonly Applied[]): string =>
      `The new build has already migrated the database (${names(migrated)}), and the previous ` +
      `build refuses a database like that. So build ${describe(staged)} stays in ${dir}, ` +
      `not healthy.${backupNote} Next: read ${join(logs, 'core.log')} for the cause; ` +
      'a fixed build installs over this one with the same command.'
    let moved = movedOn(before?.applied ?? [], readApplied(home) ?? [])
    if (moved.length > 0) {
      sys.say(stays(moved))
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
    // A build that failed its check and won't quit when asked is ended, flag or no flag.
    if (!(await waitForQuit(dir, opts, true, sys))) {
      sys.say(
        `The new build is still running, so build ${describe(staged)} stays in ${dir}, ` +
          `not healthy. The previous build is in ${f.prev}. Next: quit Silas Portals from its ` +
          'tray icon, then run this command with --rollback.',
      )
      return 1
    }
    // A slow start may have been migrating until it was stopped: look again now nothing runs.
    moved = movedOn(before?.applied ?? [], readApplied(home) ?? [])
    if (moved.length > 0) {
      await sys.start()
      sys.say(`${stays(moved)} It was started again.`)
      return 1
    }
    try {
      await putPreviousBack(dir, sys)
    } catch (err) {
      if (existsSync(dir)) await sys.start()
      sys.say(
        `The previous build couldn't be put back (${(err as Error).message}), so build ` +
          `${describe(staged)} stays in ${dir}, not healthy, and was started again. ` +
          `The previous build is in ${f.prev}. Next: run this command with --rollback.`,
      )
      return 1
    }
    sys.say(`Swapped back: build ${describe(previous)} is in ${dir} again.`)
    await sys.start()
    sys.say('Started Silas Portals.')
    const again = await waitHealthy(previous, opts, sys)
    sys.say(
      again.ok
        ? `Healthy: ${again.detail}.`
        : `Not healthy either after ${seconds(again.waitedMs)} s: ${again.detail}. ` +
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
  refuseOwnFolder(stage, dir, opts.cwd)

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
      if (!(await waitForQuit(dir, opts, opts.force, sys))) {
        throw new CliError(
          `Silas Portals didn't quit within ${minutes(opts.giveUpMs)}, so nothing was ` +
            `changed: build ${describe(current)} is still installed and running. ` +
            'Quit it from its tray icon and run this again, or run this again with --force.',
        )
      }
    }
    try {
      await putPreviousBack(dir, sys)
    } catch (err) {
      const back = existsSync(dir)
      if (back) await sys.start()
      throw new CliError(
        `The previous build couldn't be moved into ${dir} (${(err as Error).message}). ` +
          (back
            ? `Build ${describe(current)} is still in place and was started again.`
            : `${dir} is missing now. Next: run this again.`),
      )
    }
    sys.say(`Swapped back: build ${describe(previous)} is in ${dir}.`)

    await sys.start()
    sys.say('Started Silas Portals.')
    const health = await waitHealthy(previous, opts, sys)
    if (health.ok) {
      sys.say(`Healthy: ${health.detail}.`)
      return 0
    }
    sys.say(
      `Not healthy after ${seconds(health.waitedMs)} s: ${health.detail}. ` +
        `Build ${describe(previous)} stays in ${dir}. Next: read ` +
        `${join(resolvePaths(home).logs, 'core.log')} for the cause.`,
    )
    return 1
  })
}
