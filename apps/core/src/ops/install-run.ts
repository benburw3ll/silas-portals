// `cli install` on the real machine: its flags, and the InstallSystem that asks the real shell to
// quit, starts it through Explorer and reads the running core's health (install.ts has the steps).
import { spawn } from 'node:child_process'
import { open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { DEFAULT_HOME_DIR, loadConfig } from '../config.ts'
import { readCoreFile } from '../core-file.ts'
import { resolvePaths } from '../paths.ts'
import { DEV_BUILD, sameBuild, type BuildInfo } from '../version.ts'
import { CliError } from './database.ts'
import {
  DEFAULT_TIMES,
  install,
  rollback,
  SHELL_EXE,
  type Health,
  type InstallOptions,
  type InstallSystem,
} from './install.ts'

/**
 * The exit code of `--quit` and `--restart-core` when a shell runs on the home and doesn't answer
 * (apps/desktop/src-tauri/src/main.rs, NO_ANSWER).
 */
const SHELL_STUCK = 3

/** The app's folder under %LOCALAPPDATA%. */
const INSTALL_DIR = join('Programs', 'SilasPortals')

export interface InstallFlags {
  rollback: boolean
  force: boolean
  stage: string | null
  to: string | null
  home: string | null
  waitMs: number | null
}

export function parseInstallArgs(args: readonly string[]): InstallFlags {
  const flags: InstallFlags = {
    rollback: false,
    force: false,
    stage: null,
    to: null,
    home: null,
    waitMs: null,
  }
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--rollback') flags.rollback = true
    else if (arg === '--force') flags.force = true
    else if (arg === '--stage' || arg === '--to' || arg === '--home' || arg === '--wait') {
      const value = args[++i]
      if (value === undefined || value === '') throw new CliError(`${arg} needs a value.`)
      if (arg === '--wait') {
        const secs = Number(value)
        if (!Number.isFinite(secs) || secs <= 0) {
          throw new CliError('--wait takes a number of seconds, such as 30.')
        }
        flags.waitMs = secs * 1000
      } else {
        if (!isAbsolute(value)) throw new CliError(`${arg} takes an absolute path.`)
        flags[arg === '--stage' ? 'stage' : arg === '--to' ? 'to' : 'home'] = resolve(value)
      }
    } else throw new CliError(`install doesn't know "${String(arg)}".`)
  }
  return flags
}

interface HealthBody {
  ok?: unknown
  build?: Partial<BuildInfo> | null
  telegram?: unknown
}

/**
 * One look at the core running on a home: core.json, then /v1/health. Healthy means the expected
 * build answers and, when Telegram is on for the home, its poller is polling. A build from before
 * stamps (#191) or before health named the poller's state is judged on what it does report.
 */
export async function probeHome(home: string, expect: BuildInfo): Promise<Health> {
  const info = await readCoreFile(resolvePaths(home).coreFile)
  if (info === null) return { ok: false, detail: "core hasn't written core.json" }
  let body: HealthBody
  try {
    const res = await fetch(`http://127.0.0.1:${String(info.port)}/v1/health`, {
      signal: AbortSignal.timeout(2000),
    })
    body = (await res.json()) as HealthBody
  } catch {
    return { ok: false, detail: `core.json names port ${String(info.port)}, but nothing answers` }
  }
  if (body.ok !== true) return { ok: false, detail: "core answers, but says it isn't healthy" }
  const stamped = expect.id !== DEV_BUILD.id
  if (stamped) {
    const theirs = body.build
    const same =
      typeof theirs?.id === 'string' &&
      sameBuild(
        { id: theirs.id, dirty: theirs.dirty ?? null, builtAt: theirs.builtAt ?? null },
        expect,
      )
    if (!same) {
      return {
        ok: false,
        detail: `build ${theirs?.id ?? 'unstamped'} is running, not build ${expect.id}`,
      }
    }
  }
  const telegram = typeof body.telegram === 'string' ? body.telegram : null
  if (telegram !== null && telegram !== 'off' && telegram !== 'polling') {
    return {
      ok: false,
      detail: `core runs, but Telegram isn't polling (${telegram})`,
      coreUp: true,
    }
  }
  return {
    ok: true,
    detail:
      (stamped ? `build ${expect.id} answers` : 'core answers') +
      (telegram === null ? '' : telegram === 'off' ? ', Telegram is off' : ', Telegram is polling'),
  }
}

/** Runs a program to its end: its exit code (null when it had to be ended) and what it printed. */
function run(
  file: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{ code: number | null; out: string }> {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] })
    let out = ''
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString('utf8')))
    const timer = setTimeout(() => child.kill(), timeoutMs)
    child.on('error', (err) => {
      clearTimeout(timer)
      fail(new CliError(`${file} couldn't be run: ${err.message}`))
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      done({ code, out })
    })
  })
}

/** Starts a program that outlives this one. */
function launch(file: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(file, args, { env, detached: true, stdio: 'ignore' })
    child.on('error', (err) => {
      fail(new CliError(`${file} couldn't be started: ${err.message}`))
    })
    child.on('spawn', () => {
      child.unref()
      done()
    })
  })
}

/**
 * The process ids of everything running from a folder, read with PowerShell: the shell first, so
 * it can't start core again while its processes are ended one by one.
 */
const PIDS_IN_DIR =
  'Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and ' +
  "$_.ExecutablePath.StartsWith($env:SILAS_INSTALL_DIR + '\\', " +
  '[System.StringComparison]::OrdinalIgnoreCase) } | ' +
  `Sort-Object { $_.Name -ne '${SHELL_EXE}' } | ForEach-Object { $_.ProcessId }`

/**
 * The browser link's hosts from an older build (#1124): a Node whose command line names
 * browser-host.mjs and that started before the installed core\ folder was made (each install and
 * each core swap makes it anew). Windows still names a renamed folder's program by its old path,
 * so its path can't tell an old host from the installed build's; its start time can. ADR-0091
 * retired the link and no build after it ships the host, but a build from before it may still
 * run one, held open by the browser until it closes, so an install over it still names it.
 */
const OLD_HOSTS =
  "$core = Join-Path $env:SILAS_INSTALL_DIR 'core'; " +
  '$born = (Get-Item -LiteralPath $core -ErrorAction SilentlyContinue).CreationTime; ' +
  'if ($born) { Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | Where-Object { ' +
  "$_.CommandLine -like '*browser-host.mjs*' -and $_.CreationDate -lt $born } | " +
  'ForEach-Object { $_.ProcessId } }'

/** The longest the installer asks Windows for old hosts: it never waits on them (#1124). */
const HOLDERS_TIMEOUT_MS = 10_000

/**
 * Whether a program runs from this file. Windows refuses to open a running program's file for
 * writing (EBUSY) and allows it again the moment the process is gone. Renaming its folder would
 * say nothing: Windows allows that while the program runs.
 */
async function inUse(file: string): Promise<boolean> {
  try {
    await (await open(file, 'r+')).close()
    return false
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EBUSY'
  }
}

/** The command lines of the node.exe processes that run from a folder, read with PowerShell. */
const NODE_LINES_IN_DIR =
  'Get-CimInstance Win32_Process -Filter "Name = \'node.exe\'" | Where-Object { ' +
  "$_.ExecutablePath -and $_.ExecutablePath.StartsWith($env:SILAS_INSTALL_DIR + '\\', " +
  '[System.StringComparison]::OrdinalIgnoreCase) } | ForEach-Object { $_.CommandLine }'

/**
 * Whether a command line runs core (`core\core.mjs`), not another script on the same Node, such
 * as Claude Code's status line (`core\claude-statusline.mjs`), which runs every few seconds.
 */
export function runsCore(commandLine: string): boolean {
  return /(?:^|[\s"\\/])core\.mjs(?=$|[\s"])/i.test(commandLine)
}

export function realSystem(o: {
  stage: string
  install: string
  home: string
  /** The real data home: only its app can be started through Explorer. */
  defaultHome: boolean
  env: NodeJS.ProcessEnv
}): InstallSystem {
  const env = { ...o.env, SILAS_HOME: o.home }
  const shellRunning = (dir: string): Promise<boolean> => inUse(join(dir, SHELL_EXE))
  // The Node that runs core. Any other script on that Node (the status line) is short-lived and
  // doesn't count; the folder renames wait it out (renameSoon).
  const coreRunning = async (dir: string): Promise<boolean> => {
    if (!(await inUse(join(dir, 'node.exe')))) return false
    try {
      const found = await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', NODE_LINES_IN_DIR],
        { ...o.env, SILAS_INSTALL_DIR: resolve(dir) },
        30_000,
      )
      if (found.code !== 0) return true
      return found.out.split(/\r?\n/).some(runsCore)
    } catch {
      // Can't tell which script it runs: count it, as before.
      return true
    }
  }
  return {
    // The staged shell asks, because it knows --quit whatever the installed one knows. For this
    // home it is a second launch: a running shell takes the request, and with none running the
    // staged shell exits without starting anything (apps/desktop/src-tauri/src/main.rs).
    async askQuit() {
      return (await run(join(o.stage, SHELL_EXE), ['--quit'], env, 20_000)).code !== SHELL_STUCK
    },
    // The same way as --quit: the staged shell hands the request to the running one, and with
    // none running exits without starting anything.
    async restartCore() {
      const asked = await run(join(o.stage, SHELL_EXE), ['--restart-core'], env, 20_000)
      return asked.code !== SHELL_STUCK
    },
    // The shell, or a Node from the folder that runs core.
    running: async (dir) => (await shellRunning(dir)) || (await coreRunning(dir)),
    shellRunning,
    coreRunning,
    async forceQuit(dir) {
      const found = await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', PIDS_IN_DIR],
        { ...o.env, SILAS_INSTALL_DIR: resolve(dir) },
        30_000,
      )
      const pids = found.out
        .split(/\s+/)
        .map(Number)
        .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
      // The whole tree: the shell's core and its WebView2 processes go with it.
      for (const pid of pids)
        await run('taskkill.exe', ['/PID', String(pid), '/T', '/F'], o.env, 30_000)
    },
    async start() {
      const exe = join(o.install, SHELL_EXE)
      // Through Explorer, so the app isn't a child of this terminal and outlives it (AGENTS.md,
      // "Start and restart"). Explorer can't carry SILAS_HOME, so a test home's app starts directly.
      if (o.defaultHome) await launch('explorer.exe', [exe], o.env)
      else await launch(exe, [], env)
    },
    probe: (expect) => probeHome(o.home, expect),
    rename,
    unlink,
    // Named, never ended: only --force ends a program (#1124).
    async holders(dir) {
      const found = await run(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', OLD_HOSTS],
        { ...o.env, SILAS_INSTALL_DIR: resolve(dir) },
        HOLDERS_TIMEOUT_MS,
      ).catch(() => ({ out: '' }))
      return found.out
        .split(/\s+/)
        .map(Number)
        .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid)
        .map((pid) => ({ pid, name: 'browser link host' }))
    },
    sleep: (ms) => delay(ms),
    now: () => Date.now(),
    say: (line) => {
      console.log(line)
    },
  }
}

const samePath = (a: string, b: string): boolean => {
  const norm = (p: string): string =>
    process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p)
  return norm(a) === norm(b)
}

/** `cli install [flags]`: the exit code. */
export async function installCommand(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<number> {
  const flags = parseInstallArgs(args)
  const config = loadConfig(flags.home === null ? env : { ...env, SILAS_HOME: flags.home })
  // A bundle's cli.mjs is in <stage>\core.
  const stage = flags.stage ?? resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const to =
    flags.to ?? (config.localAppData === null ? null : join(config.localAppData, INSTALL_DIR))
  if (to === null)
    throw new CliError('Name the install folder with --to (LOCALAPPDATA is not set).')
  const opts: InstallOptions = {
    ...DEFAULT_TIMES,
    stage,
    install: to,
    home: config.home,
    cwd: process.cwd(),
    force: flags.force,
    healthMs: flags.waitMs ?? DEFAULT_TIMES.healthMs,
  }
  const sys = realSystem({
    stage,
    install: to,
    home: config.home,
    defaultHome:
      config.localAppData !== null &&
      samePath(config.home, join(config.localAppData, DEFAULT_HOME_DIR)),
    env,
  })
  return flags.rollback ? rollback(opts, sys) : install(opts, sys)
}
