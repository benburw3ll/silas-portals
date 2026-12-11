// `cli install`: one command puts a staged build in the app's folder (#192). It copies the stage
// beside the install folder, asks the shell to quit, backs the database up, swaps the folders with
// two renames (keeping the previous install), starts the app and waits for it to be healthy. A
// build that isn't healthy is swapped back, unless it has already migrated the database.
// `--rollback` puts the previous install back later, under the same rule.
//
// A build that differs from the installed one only in core\ (#198) is installed without stopping
// the shell: the shell is asked to restart core (`--restart-core`) while <home>\core.hold tells it
// to wait, core\ is swapped once core has exited, and the hold goes, so the shell starts the new
// core at once and its windows reconnect. "Only core\" is proven: both folders' shell.json name
// the same shell, and every other file outside core\ is the same byte for byte. A shell from
// before this (no shell.json) or one that doesn't stop core in time gets the full install. The
// previous build is kept in .prev as it was installed, so --rollback and the same health and
// database rules apply as to a full install.
//
// Beside <install>, this command uses:
//   .new          the copy of the stage, made and used within one run; for a core-only install,
//                 the installed shell's files, which become .prev once the installed core joins
//   .core.new     the staged core\, for a core-only install
//   .prev         the previous install, with install-record.json (what the database held then)
//   .prev.old     an older .prev, set aside until the swap has worked
//   .rolled-back  a build (or core\) that was taken out again; deleted when it can be
//   .leftover-<n> a working folder that couldn't be removed because a file in it is still in use
//                 (an older build's helper keeps its keyring module loaded: the browser link's
//                 host, from a build before ADR-0091 retired the link, which the browser started
//                 and which runs until the browser closes). It is set aside under this name so the step after can use the
//                 working folder's name, and a later run removes it once nothing holds its files
//   .lock         one run at a time
// Working folders are removed file by file, never with a recursive rm: on Windows, with retries,
// that never returns while another process has a native module in the folder loaded (tidy).
// Windows lets a folder be renamed while a program runs from it, so a rename proves nothing:
// before any swap the command waits until neither the shell nor core's Node runs from the
// install folder (InstallSystem.running). The stage is copied, never moved: this Node runs from
// it. Everything that touches the running app is an InstallSystem, so tests swap it
// (install-run.ts has the real one).
import { createHash } from 'node:crypto'
import { createReadStream, existsSync, readdirSync } from 'node:fs'
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  rmdir,
  stat,
  writeFile,
} from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isInside } from './inside.ts'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { backupDatabase, pruneBackups, verifiedSnapshotAt } from '../db/backup.ts'
import { openDatabase } from '../db/client.ts'
import { resolvePaths } from '../paths.ts'
import {
  BUILD_FILE,
  DEV_BUILD,
  readBuild,
  sameBuild,
  UNKNOWN_BUILD_ID,
  type BuildInfo,
} from '../version.ts'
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

/**
 * Beside SilasPortals.exe: which shell it is (#198), `{ "id", "restartCore": true }`.
 * `pnpm desktop build` writes it (scripts/lib/shell-stamp.ts). The id is a hash of what the exe
 * is built from, since the exe's own bytes differ with every link even for the same code. Only
 * shells that know `--restart-core` have the file.
 */
export const SHELL_FILE = 'shell.json'

const ShellSchema = z.object({ id: z.string().min(1), restartCore: z.literal(true) })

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
  /** How long core gets to stop once the shell is asked to restart it (core-only installs). */
  coreStopMs: number
}

export const DEFAULT_TIMES = {
  healthMs: 30_000,
  telegramMs: 90_000,
  settleMs: 3_000,
  quitMs: 20_000,
  giveUpMs: 5 * 60_000,
  // The shell gives core 5 s to shut down cleanly before it ends it (core_proc.rs).
  coreStopMs: 15_000,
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

/** A program that may hold a set-aside folder's files (#1124): its process id and what it is. */
export interface Holder {
  pid: number
  name: string
}

/** The parts that touch the running app and the clock. */
export interface InstallSystem {
  /**
   * Asks the shell running on the home to quit, and returns once it has been asked: false when a
   * shell runs there and doesn't answer, so it took nothing (#1425).
   */
  askQuit(): Promise<boolean>
  /**
   * Asks the shell running on the home to restart core (`--restart-core`), and returns once it
   * has been asked. A shell from before #198 opens its hub instead; with none running, nothing
   * happens. False as for askQuit.
   */
  restartCore(): Promise<boolean>
  /** Whether the app still runs from this folder: its shell or the Node that runs core. */
  running(dir: string): Promise<boolean>
  /** Whether the shell runs from this folder. */
  shellRunning(dir: string): Promise<boolean>
  /** Whether core runs from this folder: its Node, with core.mjs. */
  coreRunning(dir: string): Promise<boolean>
  /** Ends every process that runs from this folder. */
  forceQuit(dir: string): Promise<void>
  /** Starts the app from the install folder. */
  start(): Promise<void>
  /** One look at the running app: is this build up, and is Telegram polling if it is on? */
  probe(expect: BuildInfo): Promise<Health>
  rename(from: string, to: string): Promise<void>
  /** Deletes one file; it fails for a file still in use, such as a module a program has loaded. */
  unlink(file: string): Promise<void>
  /**
   * The programs of an older build that may still hold files in the install's set-aside folders
   * (#1124): the browser link's host of a build from before ADR-0091 retired the link, which the
   * browser started and no quit or restart ends, started before the installed build. Windows still names a renamed folder's program by its old
   * path, so it is found by its command line. Ids and names only; none when it can't tell.
   */
  holders?(install: string): Promise<readonly Holder[]>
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
 * The plugins a bundled build ships migrations for, from its core folder (the bundle copies each
 * one's migrations to assets/plugins/<id>/migrations/); none for a folder without them.
 */
export function migrationOwners(core: string): string[] {
  const plugins = join(core, 'assets', 'plugins')
  try {
    return readdirSync(plugins, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(plugins, e.name, 'migrations')))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

/**
 * The migrations an older build would refuse the database for (db/migrate.ts): new ones for core,
 * for a plugin that had migrations before, or for one the older build ships migrations for
 * (`ships`, from its folder). A portal switched off in a home has none of its migrations applied
 * (#201), so the database alone can't tell that the older build knows it. A brand-new plugin's
 * are ignored by the older build.
 */
export function movedOn(
  before: readonly Applied[],
  now: readonly Applied[],
  ships: readonly string[] = [],
): Applied[] {
  const key = (m: Applied): string => `${m.owner}/${m.id}`
  const had = new Set(before.map(key))
  const owners = new Set(['core', ...before.map((m) => m.owner), ...ships])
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

/** What an install backed up: the file, what was applied, and what the replaced build ships. */
interface Before {
  file: string
  applied: Applied[]
  /** The plugins the installed build, the one being replaced, ships migrations for. */
  ships: string[]
}

/** A backup of the database as it is: nothing is migrated, since this build may be newer. */
async function backUp(home: string, installedCore: string): Promise<Before | null> {
  const paths = resolvePaths(home)
  if (!existsSync(paths.db)) return null
  const db = openDatabase(paths.db)
  try {
    await mkdir(paths.backups, { recursive: true })
    const file = await backupDatabase(db.sqlite, paths.backups, 'install')
    await pruneBackups(paths.backups, await verifiedSnapshotAt(db))
    return { file, applied: appliedMigrations(db.sqlite), ships: migrationOwners(installedCore) }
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
  coreNew: `${install}.core.new`,
  prev: `${install}.prev`,
  older: `${install}.prev.old`,
  undone: `${install}.rolled-back`,
  leftover: (n: number) => `${install}.leftover-${String(n)}`,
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

/** Refuses a stage that is, holds or sits in the install folder, and a terminal standing in it. */
export function refuseOwnFolder(stage: string, install: string, cwd: string): void {
  if (isInside(stage, install) || isInside(install, stage)) {
    throw new CliError(
      `This command runs from ${stage}, which is the install folder ${install} or overlaps it, ` +
        'so its own Node would count as the app still running. Nothing was changed. ' +
        "Run install.cmd from a staged build's own folder.",
    )
  }
  if (isInside(cwd, install)) {
    throw new CliError(
      `This terminal's current folder is inside the install folder ${install}, which Windows ` +
        "then won't let be renamed. Nothing was changed. Change to another folder (cd ~) " +
        'and run this again.',
    )
  }
}

/** The shell stamp beside a folder's exe; null when it has none or it can't be read. */
async function readShell(dir: string): Promise<z.infer<typeof ShellSchema> | null> {
  try {
    return ShellSchema.parse(JSON.parse(await readFile(join(dir, SHELL_FILE), 'utf8')))
  } catch {
    return null
  }
}

/** Every file in a folder outside its core\, as paths relative to it. */
async function filesOutsideCore(dir: string): Promise<string[]> {
  const found: string[] = []
  const walk = async (rel: string): Promise<void> => {
    for (const entry of await readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel === '' ? entry.name : join(rel, entry.name)
      if (rel === '' && entry.name.toLowerCase() === 'core') continue
      if (entry.isDirectory()) await walk(path)
      else found.push(path)
    }
  }
  await walk('')
  return found.sort()
}

async function digest(file: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

async function sameBytes(a: string, b: string): Promise<boolean> {
  if ((await stat(a)).size !== (await stat(b)).size) return false
  return (await digest(a)) === (await digest(b))
}

/**
 * Why the stage isn't a core-only change from the install (#198), in words that end a sentence;
 * null when only core\ differs. It must be proven, never assumed: the installed shell knows
 * `--restart-core` (it has a shell.json), both shell.json name the same shell, and every other
 * file outside core\ is in both folders, the same byte for byte. The exe is the one file compared
 * by its stamp: its bytes differ with every link, even for the same code.
 */
export async function notCoreOnly(stage: string, install: string): Promise<string | null> {
  const installedShell = await readShell(install)
  if (installedShell === null) {
    return `the installed shell has no ${SHELL_FILE}, so it may not know --restart-core`
  }
  const stagedShell = await readShell(stage)
  if (stagedShell === null) return `the staged build has no ${SHELL_FILE}`
  if (stagedShell.id !== installedShell.id) return 'the shell (SilasPortals.exe) changed'
  const staged = await filesOutsideCore(stage)
  const installed = await filesOutsideCore(install)
  const key = (p: string): string => p.toLowerCase()
  const have = new Set(installed.map(key))
  const extra = staged.find((p) => !have.has(key(p)))
  if (extra !== undefined) return `${extra} is new`
  const want = new Set(staged.map(key))
  const gone = installed.find((p) => !want.has(key(p)))
  if (gone !== undefined) return `${gone} is only in the installed build`
  for (const file of staged) {
    if (key(file) === key(SHELL_EXE)) continue
    if (!(await sameBytes(join(stage, file), join(install, file)))) return `${file} changed`
  }
  return null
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

/** Whether nothing is at this path any more, not even a link. */
const gone = (path: string): Promise<boolean> =>
  lstat(path).then(
    () => false,
    (err: unknown) => (err as NodeJS.ErrnoException).code === 'ENOENT',
  )

/**
 * Removes a file or folder as far as it can, and always returns: whether it is gone. It walks the
 * tree itself, deleting each file and each folder once it is empty, and catches every error, so a
 * file still in use stays, with the folders that hold it, and the rest goes. Never a recursive
 * rm: on Windows, `rm(dir, { recursive: true, force: true, maxRetries })` never returns while
 * another process has a native module in the folder loaded (an older build's helper keeps its
 * keyring module loaded), where deleting that one file fails at once.
 */
export async function tidy(path: string, sys: Pick<InstallSystem, 'unlink'>): Promise<boolean> {
  const info = await lstat(path).catch(() => null)
  if (info === null) return gone(path)
  // A link or junction is removed itself, never followed.
  if (info.isDirectory()) {
    const entries = await readdir(path).catch((): string[] => [])
    for (const entry of entries) await tidy(join(path, entry), sys)
    await rmdir(path).catch(() => undefined)
  } else {
    await sys.unlink(path).catch(async () => {
      // A read-only file goes once it is writable; one still in use stays.
      await chmod(path, 0o666).catch(() => undefined)
      await sys.unlink(path).catch(() => undefined)
    })
  }
  return gone(path)
}

/**
 * Who holds a folder's files, in words (#1124): the programs `holders` names, with their process
 * ids, or "an older build's helper" when it names none or can't tell.
 */
async function holdersOf(install: string, sys: InstallSystem): Promise<string> {
  const found = (await sys.holders?.(install).catch((): Holder[] => [])) ?? []
  if (found.length === 0) return "an older build's helper"
  return found.map((h) => `the ${h.name} (process ${String(h.pid)})`).join(', ')
}

/** What a run says of a folder it couldn't remove; it names who holds it, and how to free it. */
const stillInUse = (path: string, who: string, aside?: string): string =>
  `${path} is still in use by ${who} and was left${aside === undefined ? '' : ` as ${aside}`}; ` +
  'the next install clears it, or close the browser to free it now.'

/**
 * Removes a working folder so the step after can use its name. What can't be removed is set
 * aside as the first free .leftover-<n>, which a later run removes (clearLeftovers), and the line
 * names what holds it (#1124). It never waits on it longer than renameSoon tries (10 s).
 */
async function clear(path: string, install: string, sys: InstallSystem): Promise<void> {
  if (await tidy(path, sys)) return
  const f = beside(install)
  let n = 1
  while (existsSync(f.leftover(n))) n++
  const who = await holdersOf(install, sys)
  try {
    await renameSoon(path, f.leftover(n), sys)
  } catch {
    sys.say(stillInUse(path, who))
    return
  }
  sys.say(stillInUse(path, who, f.leftover(n)))
}

/** Removes the leftovers earlier runs set aside, once nothing holds their files. */
async function clearLeftovers(install: string, sys: InstallSystem): Promise<void> {
  const parent = dirname(install)
  const prefix = `${basename(install)}.leftover-`
  for (const name of await readdir(parent).catch((): string[] => [])) {
    if (!name.startsWith(prefix) || !/^\d+$/.test(name.slice(prefix.length))) continue
    const path = join(parent, name)
    if (!(await tidy(path, sys))) sys.say(stillInUse(path, await holdersOf(install, sys)))
  }
}

/**
 * Puts right what a run that was cut off left behind: a core-only swap halfway through, its hold,
 * and an older .prev that was set aside. It also removes the leftovers that are free now.
 */
async function heal(install: string, home: string, sys: InstallSystem): Promise<void> {
  const f = beside(install)
  const core = join(install, 'core')
  const oldCore = join(f.fresh, 'core')
  // Cut off between the two renames of a core-only swap: the installed core\ goes back.
  if (existsSync(install) && !existsSync(core) && existsSync(oldCore)) {
    await sys.rename(oldCore, core)
    sys.say(`An earlier run was cut off: the installed core\\ is back in ${core}.`)
  }
  // Cut off after a core-only swap, before the build it replaced became .prev.
  if (!existsSync(f.prev) && existsSync(join(f.fresh, RECORD_FILE)) && existsSync(oldCore)) {
    await sys.rename(f.fresh, f.prev)
    sys.say(`An earlier run was cut off: the build it replaced is kept in ${f.prev}.`)
  }
  // This run holds the lock, so a hold left by another run is stale: core may start again.
  await rm(resolvePaths(home).holdFile, { force: true })
  await clearLeftovers(install, sys)
  await clear(f.coreNew, install, sys)
  if (!existsSync(f.older)) return
  // Cleared, or set aside, so the swap's .prev → .prev.old finds the name free.
  if (existsSync(f.prev)) await clear(f.older, install, sys)
  else {
    await sys.rename(f.older, f.prev)
    sys.say(`An earlier run was cut off: ${f.prev} is back in its place.`)
  }
}

/**
 * Waits until nothing runs from the install folder. After `quitMs` it reminds the owner, or with
 * `force` ends the folder's processes (again every few seconds while any is left); after
 * `giveUpMs` it returns false. A shell that didn't answer the request (`answered`) is named at
 * once, and never ended without `force`: its tray can't quit it (#1425).
 */
async function waitForQuit(
  dir: string,
  opts: InstallOptions,
  force: boolean,
  answered: boolean,
  sys: InstallSystem,
): Promise<boolean> {
  const started = sys.now()
  const remindMs = answered || force ? opts.quitMs : 0
  let nudgedAt: number | null = null
  if (force && !answered && (await sys.running(dir))) sys.say("Silas Portals doesn't answer.")
  while (await sys.running(dir)) {
    const waited = sys.now() - started
    if (waited >= opts.giveUpMs) return false
    if (waited >= remindMs) {
      if (force && (nudgedAt === null || sys.now() - nudgedAt >= 5000)) {
        if (nudgedAt === null) {
          sys.say(`It is still running after ${seconds(waited)} s: ending its processes.`)
        }
        nudgedAt = sys.now()
        await sys.forceQuit(dir)
      } else if (nudgedAt === null) {
        nudgedAt = sys.now()
        sys.say(
          answered
            ? `It is still running after ${seconds(waited)} s. Quit Silas Portals from its tray icon ` +
                '(an older build opens its hub window instead of quitting). Waiting up to ' +
                `${minutes(opts.giveUpMs - waited)} more; --force ends it without asking.`
            : `Silas Portals doesn't answer: ${STUCK}. Waiting up to ` +
                `${minutes(opts.giveUpMs - waited)} for it to end; --force ends it without asking.`,
        )
      }
    }
    await sys.sleep(500)
  }
  return true
}

/** What the owner is told of a shell that takes no request. */
const STUCK = `it is stuck, so it can't quit, not from its tray icon either. End ${SHELL_EXE} in Task Manager`

/** The run gave up on the quit, with nothing changed. */
const didntQuit = (opts: InstallOptions, current: BuildInfo | null, answered: boolean): CliError =>
  new CliError(
    `Silas Portals didn't quit within ${minutes(opts.giveUpMs)}, so nothing was ` +
      `changed: build ${describe(current)} is still installed and running. ` +
      (answered ? 'Quit it from its tray icon' : `It doesn't answer: ${STUCK}`) +
      ' and run this again, or run this again with --force.',
  )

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
  await clear(f.undone, dir, sys)
  const tookOut = existsSync(dir)
  if (tookOut) await renameSoon(dir, f.undone, sys)
  try {
    await renameSoon(f.prev, dir, sys)
  } catch (err) {
    if (tookOut) await renameSoon(f.undone, dir, sys)
    throw err
  }
  await rm(join(dir, RECORD_FILE), { force: true }).catch(() => undefined)
  await clear(f.undone, dir, sys)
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

/** Written again before each step: the shell honours a hold for 2 minutes from its last write. */
const writeHold = (file: string): Promise<void> =>
  writeFile(file, JSON.stringify({ by: 'install', pid: process.pid }) + '\n')

/**
 * Holds core and asks the shell to restart it, then waits until core has exited: null then, else
 * why it still runs (a shell that doesn't answer, or after `coreStopMs` one that doesn't know
 * --restart-core). The hold stays.
 */
async function holdCore(
  dir: string,
  hold: string,
  opts: InstallOptions,
  sys: InstallSystem,
): Promise<string | null> {
  await writeHold(hold)
  if (!(await sys.restartCore())) return "The running shell doesn't answer"
  const started = sys.now()
  while (await sys.coreRunning(dir)) {
    if (sys.now() - started >= opts.coreStopMs) {
      return `Core still runs ${seconds(opts.coreStopMs)} s after the shell was asked to restart it`
    }
    await sys.sleep(250)
  }
  return null
}

/**
 * A core-only install (#198): core\ is swapped while the shell and its windows keep running.
 * Returns null, with nothing changed, when the running shell doesn't stop core when asked: the
 * caller then does the full install.
 */
async function swapCore(
  opts: InstallOptions,
  sys: InstallSystem,
  staged: BuildInfo,
  installed: BuildInfo,
): Promise<number | null> {
  const { stage, install: dir, home } = opts
  const f = beside(dir)
  const { holdFile: hold, logs } = resolvePaths(home)
  const core = join(dir, 'core')
  // Where the installed core goes: .new, with the installed shell's own files, is then the
  // installed build exactly, and becomes .prev.
  const oldCore = join(f.fresh, 'core')
  const letGo = (): Promise<void> => rm(hold, { force: true })

  await clear(f.fresh, dir, sys)
  await clear(f.coreNew, dir, sys)
  try {
    await cp(dir, f.fresh, { recursive: true, filter: (src) => !isInside(src, core) })
    await cp(join(stage, 'core'), f.coreNew, { recursive: true })
    if (!sameBuild(readBuild(f.coreNew), staged)) {
      throw new CliError(`${stage} changed while it was copied. Nothing was changed: run it again.`)
    }
  } catch (err) {
    await clear(f.fresh, dir, sys)
    await clear(f.coreNew, dir, sys)
    throw err
  }
  sys.say(`Copied the staged core\\ to ${f.coreNew}.`)

  const notHeld = await holdCore(dir, hold, opts, sys)
  if (notHeld !== null) {
    await letGo()
    await clear(f.fresh, dir, sys)
    await clear(f.coreNew, dir, sys)
    sys.say(`${notHeld}, so this is a full install instead.`)
    return null
  }
  sys.say('Core has stopped and is held; the shell and its windows keep running.')

  let before: Before | null
  try {
    // Taken once core has closed the database, as for a full install.
    before = await backUp(home, join(dir, 'core'))
    sys.say(
      before === null
        ? `No database in ${home} yet: nothing to back up.`
        : `Backed up the database to ${before.file}.`,
    )
    const record: InstallRecord = {
      replacedBy: staged.id,
      replacedAt: new Date(sys.now()).toISOString(),
      backup: before?.file ?? null,
      migrations: before?.applied ?? [],
    }
    await writeFile(join(f.fresh, RECORD_FILE), JSON.stringify(record, null, 2) + '\n')
    await writeHold(hold)
    if (await sys.coreRunning(dir)) throw new Error('core started again while it was held')
    if (existsSync(f.prev)) await renameSoon(f.prev, f.older, sys)
    await renameSoon(core, oldCore, sys)
    try {
      await renameSoon(f.coreNew, core, sys)
    } catch (err) {
      await sys.rename(oldCore, core)
      throw err
    }
    try {
      await renameSoon(f.fresh, f.prev, sys)
    } catch (err) {
      await sys.rename(core, f.coreNew)
      await sys.rename(oldCore, core)
      throw err
    }
  } catch (err) {
    const why = (err as Error).message
    await letGo()
    if (!existsSync(core)) {
      // Putting it back failed too: the next run does it first (heal).
      throw new CliError(
        `core\\ couldn't be swapped (${why}), and the installed core\\ couldn't be put back: ` +
          `it is in ${oldCore}. Next: run this again, which puts it back first.`,
      )
    }
    if (!existsSync(f.prev) && existsSync(f.older)) {
      await sys.rename(f.older, f.prev).catch(() => undefined)
    }
    await clear(f.fresh, dir, sys)
    await clear(f.coreNew, dir, sys)
    throw new CliError(
      `core\\ couldn't be swapped (${why}), so nothing was changed: build ` +
        `${describe(installed)} is still in ${dir}, and the shell starts its core again. ` +
        'Next: run this again.',
    )
  }
  await letGo()
  sys.say(
    `Swapped core\\: build ${describe(staged)} is in ${core}, and the previous build is kept ` +
      `in ${f.prev}. The shell starts the new core now.`,
  )

  const health = await waitHealthy(staged, opts, sys)
  if (health.ok) {
    // Said first: the clean-up may wait on files still in use (#1114).
    sys.say(`Healthy: ${health.detail}.`)
    await clear(f.older, dir, sys)
    return 0
  }
  sys.say(`Not healthy after ${seconds(health.waitedMs)} s: ${health.detail}.`)
  const backupNote =
    before === null ? '' : ` The database backup from before the install is ${before.file}.`
  const stays = (migrated: readonly Applied[]): string =>
    `The new core has already migrated the database (${names(migrated)}), and the previous ` +
    `build refuses a database like that. So build ${describe(staged)} stays in ${dir}, ` +
    `not healthy.${backupNote} Next: read ${join(logs, 'core.log')} for the cause; ` +
    'a fixed build installs over this one with the same command.'
  let moved = movedOn(before?.applied ?? [], readApplied(home) ?? [], before?.ships)
  if (moved.length > 0) {
    await clear(f.older, dir, sys)
    sys.say(stays(moved))
    return 1
  }

  // Swap back: the same hand-off the other way.
  if ((await holdCore(dir, hold, opts, sys)) !== null) {
    await letGo()
    await clear(f.older, dir, sys)
    sys.say(
      `The new core still runs, so build ${describe(staged)} stays in ${dir}, not healthy. ` +
        `The previous build is in ${f.prev}. Next: run this command with --rollback.`,
    )
    return 1
  }
  // A slow start may have been migrating until it was stopped: look again now nothing runs.
  moved = movedOn(before?.applied ?? [], readApplied(home) ?? [], before?.ships)
  if (moved.length > 0) {
    await letGo()
    await clear(f.older, dir, sys)
    sys.say(`${stays(moved)} Its core was started again.`)
    return 1
  }
  try {
    await clear(f.undone, dir, sys)
    await renameSoon(core, f.undone, sys)
    try {
      await renameSoon(join(f.prev, 'core'), core, sys)
    } catch (err) {
      await sys.rename(f.undone, core)
      throw err
    }
  } catch (err) {
    await letGo()
    await clear(f.older, dir, sys)
    sys.say(
      `The previous core couldn't be put back (${(err as Error).message}), so build ` +
        `${describe(staged)} stays in ${dir}, not healthy, and its core starts again. The ` +
        `previous build is in ${f.prev}. Next: run this command with --rollback.`,
    )
    return 1
  }
  await letGo()
  // What is left of .prev is the shell's files without a core: the .prev from before goes back.
  await clear(f.fresh, dir, sys)
  await renameSoon(f.prev, f.fresh, sys).catch(() => undefined)
  if (!existsSync(f.prev) && existsSync(f.older)) await sys.rename(f.older, f.prev)
  await clear(f.fresh, dir, sys)
  await clear(f.undone, dir, sys)
  sys.say(
    `Swapped back: build ${describe(installed)}'s core is in ${core} again, and the shell ` +
      'starts it.',
  )
  const again = await waitHealthy(installed, opts, sys)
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
}

export async function install(opts: InstallOptions, sys: InstallSystem): Promise<number> {
  const { stage, install: dir, home } = opts
  const f = beside(dir)
  const logs = resolvePaths(home).logs
  const staged = checkStage(stage)
  refuseOwnFolder(stage, dir, opts.cwd)
  let installed = buildIn(dir)
  sys.say(`Staged build ${describe(staged)}; installed build ${describe(installed)}.`)

  return withLock(f.lock, async () => {
    await heal(dir, home, sys)
    // Healing may have put the installed core\ back.
    installed = buildIn(dir)
    const stagedShell = await readShell(stage)
    const installedShell = await readShell(dir)
    // An install with no stamp is from before builds had one, so it differs. So does one whose
    // shell isn't proven the same: no shell.json on either side counts as another shell. So does
    // a stage whose stamp can't be read: two stamps a reset cut off both read as unknown with no
    // build time. One built without git is unknown too, but its build time still proves it.
    if (
      installed !== null &&
      installed.id !== DEV_BUILD.id &&
      !(staged.id === UNKNOWN_BUILD_ID && staged.builtAt === null) &&
      sameBuild(staged, installed) &&
      stagedShell !== null &&
      installedShell !== null &&
      stagedShell.id === installedShell.id
    ) {
      // Nothing to swap. A run that was cut off after its swap leaves the app stopped, though.
      await clear(f.fresh, dir, sys)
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

    if (installed !== null && installed.id !== DEV_BUILD.id) {
      const why = await notCoreOnly(stage, dir)
      if (why !== null) sys.say(`A full install: ${why}.`)
      else if (!(await sys.shellRunning(dir))) {
        sys.say("Only core\\ differs, but Silas Portals isn't running: a full install.")
      } else {
        sys.say('Only core\\ differs: swapping it while Silas Portals keeps running.')
        const done = await swapCore(opts, sys, staged, installed)
        if (done !== null) return done
      }
    }

    let before: Before | null
    // Whether this run moved the installed build to .prev.
    let setAside = false
    try {
      await clear(f.fresh, dir, sys)
      await cp(stage, f.fresh, { recursive: true })
      if (!sameBuild(checkStage(f.fresh, 'a complete copy of the staged build'), staged)) {
        throw new CliError(
          `${stage} changed while it was copied. Nothing was changed: run it again.`,
        )
      }
      sys.say(`Copied the staged build to ${f.fresh}.`)

      // Taken once the app has quit and closed the database, so nothing written while this run
      // waited for the quit is missing from it.
      const takeBackup = async (): Promise<Before | null> => {
        const taken = await backUp(home, join(dir, 'core'))
        sys.say(
          taken === null
            ? `No database in ${home} yet: nothing to back up.`
            : `Backed up the database to ${taken.file}.`,
        )
        return taken
      }

      if (!existsSync(dir)) before = await takeBackup()
      else {
        const answered = await sys.askQuit()
        if (answered) sys.say('Asked Silas Portals to quit.')
        if (!(await waitForQuit(dir, opts, opts.force, answered, sys))) {
          throw didntQuit(opts, installed, answered)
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
      await clear(f.fresh, dir, sys)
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
    await clear(f.older, dir, sys)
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
    let moved = movedOn(before?.applied ?? [], readApplied(home) ?? [], before?.ships)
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
    const answered = await sys.askQuit()
    if (answered) sys.say('Asked the new build to quit.')
    // A build that failed its check and won't quit when asked is ended, flag or no flag.
    if (!(await waitForQuit(dir, opts, true, answered, sys))) {
      sys.say(
        `The new build is still running, so build ${describe(staged)} stays in ${dir}, ` +
          `not healthy. The previous build is in ${f.prev}. Next: quit Silas Portals from its ` +
          'tray icon, then run this command with --rollback.',
      )
      return 1
    }
    // A slow start may have been migrating until it was stopped: look again now nothing runs.
    moved = movedOn(before?.applied ?? [], readApplied(home) ?? [], before?.ships)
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
    await heal(dir, home, sys)
    if (!existsSync(f.prev)) {
      throw new CliError(
        `There is no previous install at ${f.prev}: nothing to roll back to. Nothing was changed.`,
      )
    }
    const incomplete = STAGE_FILES.filter((file) => !existsSync(join(f.prev, file)))
    if (incomplete.length > 0) {
      throw new CliError(
        `${f.prev} isn't a complete build: it has no ${incomplete.join(', ')}. Nothing was changed.`,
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
    // What the previous build ships is read from its folder: records from before #201 lack it.
    const moved = movedOn(
      record.migrations,
      readApplied(home) ?? [],
      migrationOwners(join(f.prev, 'core')),
    )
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
      const answered = await sys.askQuit()
      if (answered) sys.say('Asked Silas Portals to quit.')
      if (!(await waitForQuit(dir, opts, opts.force, answered, sys))) {
        throw didntQuit(opts, current, answered)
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
