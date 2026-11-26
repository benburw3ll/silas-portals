// `cli doctor`: checks everything core depends on and says what to do about each problem.
// It only reads: it never creates the data home, the database or a key, and never migrates.
// Safe to run while core is running. Each portal that is on says its state (#206) through its
// own status hook, which reads only what the portal stored.
import { describeStatus, type PluginDef, type PortalStatus } from '@silas/sdk'
import { existsSync } from 'node:fs'
import { access, constants, readdir, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { count } from 'drizzle-orm'
import { pino } from 'pino'
import { Budget, formatUsd, nearCap } from '../ai/budget.ts'
import { CapsStore } from '../ai/caps.ts'
import { AI_KEY_SECRETS } from '../ai/client.ts'
import { GROQ_KEY_SECRETS, VoiceStore } from '../ai/transcribe.ts'
import { SqliteLedger } from '../ai/ledger.ts'
import type { AiService } from '../ai/service.ts'
import { BROWSER } from '../auth/scopes.ts'
import { readSeen } from '../plugins/browser-seen.ts'
import {
  extensionOlder,
  extensionVersion,
  PAUSED_IN_EXTENSION,
  STAGED_EXTENSION,
} from './browser-link.ts'
import { dbStats, judgeDbStats, type DbStatsOptions } from './db-stats.ts'
import { isRealHome, type Config } from '../config.ts'
import { probeCore, type CoreProbe } from '../core-file.ts'
import { parseBackupName, plainCopies, planPrune, RETENTION } from '../db/backup.ts'
import { hasTable, openDatabase, type Db } from '../db/client.ts'
import { EventBus } from '../events/bus.ts'
import { secrets as secretsTable, tokens as tokenRows } from '../db/schema/core.ts'
import { planMigrations } from '../db/migrate.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import type { Logger } from '../log.ts'
import { resolvePaths } from '../paths.ts'
import { blobStats } from '../plugins/blobs.ts'
import { RESTORE_INTERRUPTED } from '../backup/restore.ts'
import { readExported, readFolder, readStatus } from '../backup/settings.ts'
import { keyIdOf } from '../backup/format.ts'
import { PluginHost, unavailable } from '../plugins/host.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { checkStatus } from '../plugins/status.ts'
import { PortalSwitches } from '../plugins/switches.ts'
import { readPortalFolders } from '../plugins/folders.ts'
import { ProfileStore } from '../profile/store.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS, type TelegramClient } from '../telegram/client.ts'
import { checkToken, describeLive, liveOf } from '../telegram/live.ts'
import { createTelegramClient } from '../telegram/setup.ts'
import { TelegramStore } from '../telegram/store.ts'
import { API_VERSION, BUILD, DEV_BUILD, sameBuild, type BuildInfo } from '../version.ts'

export type CheckLevel = 'ok' | 'warn' | 'fail'

export interface Check {
  name: string
  level: CheckLevel
  detail: string
}

export interface DoctorOptions {
  /** Defaults to this process's Node version. */
  nodeVersion?: string
  /** Defaults to the core's built-in plugins. */
  plugins?: ConstructorParameters<typeof PluginRegistry>[0]
  /** Defaults to the build this command line runs from. */
  build?: BuildInfo
  /** The client the token check uses when no core runs; tests pass the fake. */
  telegramClient?: TelegramClient
  /** The clock the backup age is read against; tests set it. */
  now?: () => Date
  /** Where the synced folders are (OneDrive's variables); this process's unless a test says. */
  env?: Record<string, string | undefined>
  /** Runs the read-only disk encryption probe; tests pass a fake so nothing is spawned. */
  runCommand?: RunCommand
  /** Defaults to this process's platform; the probe runs only on Windows. */
  platform?: NodeJS.Platform
  /** The extension this build ships (its folder), or null for none; the build's own by default. */
  stagedExtension?: string | null
  /** Answers `PRAGMA quick_check` for the "Database size" check; tests stub a problem. */
  quickCheck?: DbStatsOptions['quickCheck']
}

/** What a finished command said. A command that can't start or times out rejects instead. */
export interface CommandResult {
  code: number
  stdout: string
  stderr: string
}

export type RunCommand = (
  file: string,
  args: readonly string[],
  opts: { timeoutMs: number },
) => Promise<CommandResult>

/** How long each probe may take before its child is killed. */
const PROBE_TIMEOUT_MS = 4_000

/**
 * The real runner: no shell (an args array, so nothing in them is ever parsed as a command), no
 * window, and the child killed when the timeout hits.
 */
export const execRunCommand: RunCommand = (file, args, { timeoutMs }) =>
  new Promise((done, fail) => {
    execFile(
      file,
      args,
      {
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        windowsHide: true,
        encoding: 'utf8',
        maxBuffer: 1024 * 1024,
      },
      (err, stdout, stderr) => {
        if (err === null) done({ code: 0, stdout, stderr })
        else if (typeof err.code === 'number' && err.killed !== true) {
          done({ code: err.code, stdout, stderr })
        } else
          fail(
            Object.assign(new Error('probe failed'), {
              code: err.code,
              killed: err.killed,
              signal: err.signal,
            }),
          )
      },
    )
  })

/**
 * The only three commands the doctor ever runs for the disk: all read the status, nothing else.
 * Full paths under the system folder, so a same-named program in the current folder never runs.
 * The text is fixed and the drive is its only variable; anything but one letter and a colon
 * gets no commands at all, so it can never reach a command line.
 */
export function diskProbeCommands(
  drive: string,
  systemRoot: string,
): { file: string; args: string[] }[] {
  if (!/^[A-Za-z]:$/.test(drive)) return []
  const system32 = win32.join(systemRoot, 'System32')
  const powershell = win32.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return [
    // Explorer's own BitLocker property: it needs no admin rights and answers in milliseconds.
    {
      file: powershell,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `(New-Object -ComObject Shell.Application).NameSpace('${drive}').Self` +
          ".ExtendedProperty('System.Volume.BitLockerProtection')",
      ],
    },
    // These two need admin rights; an elevated run reads them when the property can't tell.
    { file: win32.join(system32, 'manage-bde.exe'), args: ['-status', drive] },
    {
      file: powershell,
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '(Get-CimInstance -Namespace root/CIMV2/Security/MicrosoftVolumeEncryption ' +
          `-ClassName Win32_EncryptableVolume -Filter "DriveLetter='${drive}'").ProtectionStatus`,
      ],
    },
  ]
}

type ProbeAnswer = { state: 'on' | 'off' } | { state: 'unknown'; reason: string }

/**
 * Microsoft does not document `System.Volume.BitLockerProtection`'s values. Widely used scripts
 * read 1, 3 and 5 as protected and 2 as off; anything else (or nothing) is "cannot tell", and the
 * next probe is asked. Only the number is ever looked at.
 */
function parseShellProperty(stdout: string): 'on' | 'off' | null {
  const value = stdout.trim()
  if (value === '1' || value === '3' || value === '5') return 'on'
  return value === '2' ? 'off' : null
}

/** Only the protection state is read from the output; nothing else in it is kept. */
function parseManageBde(stdout: string): 'on' | 'off' | null {
  const m = /Protection Status:\s*Protection (On|Off)/i.exec(stdout)
  return m === null ? null : m[1]?.toLowerCase() === 'on' ? 'on' : 'off'
}

function parseProtectionStatus(stdout: string): 'on' | 'off' | null {
  const value = stdout.trim()
  return value === '1' ? 'on' : value === '0' ? 'off' : null
}

/** A failed run in a few words, never the command's own text. */
function reasonOf(err: unknown): string {
  const e = err as { code?: unknown; killed?: unknown; signal?: unknown } | null
  if (e?.code === 'ENOENT') return 'the status tool is missing'
  if (e?.code === 'EACCES' || e?.code === 'EPERM') return 'access denied'
  if (e?.killed === true || e?.code === 'ETIMEDOUT' || e?.signal != null) return 'timed out'
  return "the status tool didn't run"
}

/** The most telling reason is kept: "access denied" beats "timed out", which beats the rest. */
function rankOf(reason: string): number {
  return reason === 'access denied' ? 2 : reason === 'timed out' ? 1 : 0
}

/** Whether BitLocker protects the volume that holds `home`; read-only. */
export async function probeDiskEncryption(
  home: string,
  run: RunCommand,
  platform: NodeJS.Platform,
  systemRoot: string,
): Promise<ProbeAnswer> {
  if (platform !== 'win32') return { state: 'unknown', reason: 'not Windows' }
  const drive = win32.parse(win32.resolve(home)).root.replace(/[\\/]+$/, '')
  if (!/^[A-Za-z]:$/.test(drive)) return { state: 'unknown', reason: 'no drive letter' }
  const parsers = [parseShellProperty, parseManageBde, parseProtectionStatus]
  let reason = 'unreadable answer'
  for (const [i, { file, args }] of diskProbeCommands(drive.toUpperCase(), systemRoot).entries()) {
    let next: string
    try {
      const out = await run(file, args, { timeoutMs: PROBE_TIMEOUT_MS })
      const state = out.code === 0 ? (parsers[i]?.(out.stdout) ?? null) : null
      if (state !== null) return { state }
      next =
        out.code !== 0 && /denied|administrator/i.test(out.stdout + out.stderr)
          ? 'access denied'
          : 'unreadable answer'
    } catch (err) {
      next = reasonOf(err)
    }
    if (rankOf(next) >= rankOf(reason)) reason = next
  }
  return { state: 'unknown', reason }
}

/** Folder names the common sync clients use; OneDrive's also come from its variables. */
const SYNCED_NAMES = [
  'onedrive',
  'dropbox',
  'google drive',
  'my drive',
  'icloud drive',
  'iclouddrive',
]

/** The synced folder `home` sits in, when the doctor can tell; null otherwise. */
export function syncedFolderOf(
  home: string,
  env: Record<string, string | undefined>,
): string | null {
  const full = resolve(home)
  for (const root of [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial]) {
    if (root === undefined || root === '') continue
    const rel = relative(resolve(root), full)
    // Inside unless it climbs out: a folder named "..x" in the synced one is still inside it.
    if (rel === '' || (rel.split(/[\\/]/)[0] !== '..' && !isAbsolute(rel))) return root
  }
  const parts = full.split(/[\\/]+/)
  const at = parts.findIndex((p) => {
    const name = p.toLowerCase()
    return SYNCED_NAMES.includes(name) || name.startsWith('onedrive - ')
  })
  return at === -1 ? null : parts.slice(0, at + 1).join(sep)
}

/** One build in words: its id, when its commit was made, and what the id can't say. */
function describeBuild(build: BuildInfo): string {
  if (build.id === DEV_BUILD.id) return 'dev (run from source)'
  const built = build.builtAt === null ? '' : `, built ${build.builtAt}`
  if (build.commit === null) return `unknown: git couldn't be read when it was built${built}`
  const committed = build.commitTime === null ? '' : `, committed ${build.commitTime}`
  const dirty = build.dirty === true ? `, with uncommitted changes${built}` : ''
  return `${build.id}${committed}${dirty}`
}

/** The engines range in apps/core/package.json: >=26.13 <27. */
function nodeOk(version: string): boolean {
  const [major = 0, minor = 0] = version.split('.').map(Number)
  return major === 26 && minor >= 13
}

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  )

const message = (err: unknown) => (err instanceof Error ? err.message : String(err))

export async function doctor(config: Config, opts: DoctorOptions = {}): Promise<Check[]> {
  const checks: Check[] = []
  const add = (name: string, level: CheckLevel, detail: string) => {
    checks.push({ name, level, detail })
  }
  const log: Logger = pino({ level: 'silent' })
  const paths = resolvePaths(config.home)
  const homeKind = isRealHome(config.home, config.localAppData) ? 'real home' : 'other home'
  // Asked first: a running core's own word on its poller beats the stored settings (#195).
  const probe = await probeCore(paths.coreFile)

  const node = opts.nodeVersion ?? process.versions.node
  if (nodeOk(node)) add('Node', 'ok', node)
  else add('Node', 'fail', `${node}, but core needs >=26.13 <27`)

  // A fact, not a fault: which code this command line is (#191). The Core line names core's.
  const build = opts.build ?? BUILD
  add('Build', 'ok', describeBuild(build))

  // Every compiled-in plugin is checked, on or off, as core does when it starts.
  const compiled = opts.plugins ?? PLUGINS
  let registry: PluginRegistry | null = null
  try {
    registry = new PluginRegistry(compiled)
    add(
      'Plugins',
      'ok',
      `${String(registry.plugins.length)} compiled in, ${String(registry.actions.length)} actions`,
    )
    // A plugin on an unofficial API can break without notice; the doctor says which, not a fault.
    for (const { manifest } of registry.plugins) {
      if (manifest.experimental !== undefined) {
        add(`Plugin ${manifest.id}`, 'ok', `experimental: ${manifest.experimental}`)
      }
    }
  } catch (err) {
    add('Plugins', 'fail', message(err))
  }

  if (await exists(paths.restoreMarker)) add('Restore', 'fail', RESTORE_INTERRUPTED)

  if (!(await exists(paths.home))) {
    add(
      'Data home',
      'warn',
      `${paths.home} (${homeKind}) doesn't exist yet; core creates it on its first start`,
    )
  } else {
    try {
      await access(paths.home, constants.W_OK)
      add('Data home', 'ok', `${paths.home} (${homeKind})`)
    } catch {
      add('Data home', 'fail', `${paths.home} is not writable`)
    }
    try {
      const { plugins, files, bytes } = await blobStats(paths.blobs)
      add(
        'Plugin files',
        'ok',
        files === 0
          ? 'none yet'
          : `${String(files)} from ${String(plugins)} plugins, ${(bytes / 1e6).toFixed(1)} MB, ` +
              `in ${paths.blobs}`,
      )
    } catch (err) {
      add('Plugin files', 'fail', message(err))
    }
  }

  let db: Db | null = null
  /** The portals on in this home, once their tables are up to date: they say their state. */
  let portals: PluginDef[] = []
  try {
    if (!(await exists(paths.db))) {
      add('Database', 'warn', 'not created yet; core creates it on its first start')
    } else {
      db = openDatabase(paths.db)
      // Only the portals switched on in this home migrate (#201); an off one's wait for it.
      const states = await new PortalSwitches(db, compiled, config.devPlugins).list()
      const off = states.filter((p) => !p.on).map((p) => p.id)
      add(
        'Portals',
        'ok',
        `${String(states.length - off.length)} on${off.length === 0 ? '' : `, off: ${off.join(', ')}`}`,
      )
      const onIds = new Set(states.filter((p) => p.on).map((p) => p.id))
      const sources = [
        CORE_MIGRATIONS,
        ...(registry?.migrationSources().filter((s) => onIds.has(s.owner)) ?? []),
      ]
      const plan = await planMigrations(db.sqlite, sources)
      if (plan.pending.length === 0) {
        add('Database', 'ok', `${String(plan.applied)} migrations applied`)
        portals = compiled.filter((p) => onIds.has(p.manifest.id))
      } else {
        add(
          'Database',
          'warn',
          `${String(plan.pending.length)} migrations pending; core applies them at its next start, after a backup`,
        )
      }
    }
  } catch (err) {
    add('Database', 'fail', message(err))
  }
  // How big it is, who holds it and whether SQLite finds it sound (#1150): read-only.
  if (db !== null) {
    try {
      const stats = await dbStats(db, {
        file: paths.db,
        pluginIds: compiled.map((p) => p.manifest.id),
        quickCheck: opts.quickCheck,
      })
      const { level, detail } = judgeDbStats(stats)
      add('Database size', level, detail)
    } catch (err) {
      add('Database size', 'fail', message(err))
    }
  }

  if (db !== null && registry !== null) {
    try {
      await checkExports(db, add, log)
    } catch (err) {
      add('Export folders', 'fail', message(err))
    }
    try {
      await checkPortalFolders(db, add)
    } catch (err) {
      add('Portal folders', 'fail', message(err))
    }
  }
  if (db !== null) {
    try {
      await checkBackups(db, paths.backups, add, opts.now?.() ?? new Date())
    } catch (err) {
      add('Backups', 'fail', message(err))
    }
  }
  // The live database never goes in a synced folder (ADR-0021): its write-ahead log would upload
  // apart from it. Said only when the doctor can tell.
  const synced = syncedFolderOf(paths.home, opts.env ?? process.env)
  if (synced !== null) {
    add(
      'Synced folder',
      'warn',
      `the data home is inside ${synced}, which a sync client uploads: a copy there can be a ` +
        'half-write. Keep the data home on this disk, and set that folder as the backup folder instead',
    )
  }
  // The live database, its WAL and blobs are plain files: only disk encryption guards them on a
  // lost disk. Read-only, and never a fail: the doctor can't always tell.
  const disk = await probeDiskEncryption(
    paths.home,
    opts.runCommand ?? execRunCommand,
    opts.platform ?? process.platform,
    (opts.env ?? process.env).SystemRoot ?? 'C:\\Windows',
  )
  if (disk.state === 'unknown') {
    add('Disk encryption', 'warn', `cannot tell (${disk.reason}): see docs/backups.md`)
  } else if (disk.state === 'on') add('Disk encryption', 'ok', 'BitLocker on')
  else add('Disk encryption', 'warn', 'BitLocker off: see docs/backups.md (Disk encryption)')

  try {
    const shipped = await extensionVersion(
      opts.stagedExtension === undefined ? STAGED_EXTENSION : opts.stagedExtension,
    )
    const secrets = await checkKeyAndData(config, db, add, log, probe, opts.telegramClient, shipped)
    if (db !== null && secrets !== null && registry !== null) {
      await checkPortals(config, db, secrets, portals, add, log)
    }
  } catch (err) {
    add('Stored data', 'fail', message(err))
  } finally {
    db?.close()
  }

  checkRunningCore(probe, build, add)
  return checks
}

type Add = (name: string, level: CheckLevel, detail: string) => void

/**
 * The export folders (ADR-0013): none means plugins keep their data in the database only.
 * Read-only: nothing is created.
 */
async function checkExports(db: Db, add: Add, log: Logger): Promise<void> {
  const folders = (await ProfileStore.open(db, log)).exportFolders()
  if (folders.length === 0) {
    add('Export folders', 'ok', 'none: plugins keep their data in the database only')
    return
  }
  const missing = folders.filter((f) => !existsSync(f))
  if (missing.length === 0) add('Export folders', 'ok', folders.join(', '))
  else {
    add('Export folders', 'warn', `missing: ${missing.join(', ')}; exports there fail`)
  }
}

/** The portals' own folders (ADR-0041), when the owner set any. Read-only. */
async function checkPortalFolders(db: Db, add: Add): Promise<void> {
  const folders = Object.entries(await readPortalFolders(db))
  if (folders.length === 0) return
  const missing = folders.filter(([, f]) => !existsSync(f))
  const all = folders.map(([id, f]) => `${id}: ${f}`).join(', ')
  if (missing.length === 0) add('Portal folders', 'ok', all)
  else {
    const names = missing.map(([id, f]) => `${id}: ${f}`).join(', ')
    add('Portal folders', 'warn', `missing: ${names}; copies there fail`)
  }
}

const DAY_MS = 24 * 60 * 60_000

/** An age in plain words: minutes, hours or days. */
function ageOf(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000))
  if (minutes < 90) return `${String(minutes)} minutes`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${String(hours)} hours`
  return `${String(Math.round(hours / 24))} days`
}

/**
 * The backups (ADR-0021): the backup folder, and the last good snapshot, its age and where it is.
 * Warns when no folder is set (no copy off this disk), when the folder failed, and when the last
 * good snapshot is over a day old or gone. Reads only the status the runs record, and the folder.
 */
async function checkBackups(db: Db, homeBackups: string, add: Add, now: Date): Promise<void> {
  const folder = await readFolder(db)
  const { last, failed, pruneStopped, lastFolder, blobProblems } = await readStatus(db)
  if (folder === null) {
    add(
      'Backup folder',
      'warn',
      `not set: backups stay in ${homeBackups}, so there is no copy off this disk; ` +
        'set one with "cli backup folder <folder>"',
    )
  } else if (!existsSync(folder)) {
    add(
      'Backup folder',
      'warn',
      `${folder} is missing or offline: backups go to the data home until it is back`,
    )
  } else if (failed?.place === 'folder') {
    add(
      'Backup folder',
      'warn',
      `${folder}: the last run there failed at ${failed.at} (${failed.message}), ` +
        'so it went to the data home instead',
    )
  } else add('Backup folder', 'ok', folder)

  if (last === null) {
    add(
      'Backups',
      'warn',
      failed === null
        ? 'none yet: core makes one within the hour, or run "cli backup now"'
        : `none yet; the last run failed at ${failed.at}: ${failed.message}`,
    )
  } else {
    const age = now.getTime() - Date.parse(last.at)
    const where =
      last.place === 'folder' ? `in the backup folder ${last.dir}` : `in ${last.dir}, on this disk`
    const text =
      `last good: ${last.kind}, ${ageOf(age)} old, ${last.name} ${where}` +
      (last.whole ? '' : ' (not whole: some portal files are missing beside it)')
    if (!existsSync(join(last.dir, last.name))) {
      add('Backups', 'warn', `the last good one, ${last.name}, is gone from ${last.dir}`)
    } else if (age > DAY_MS) {
      add('Backups', 'warn', `${text}; over a day old: is core running? "cli backup now" makes one`)
    } else if (failed?.place === 'home') {
      add('Backups', 'warn', `${text}; the last run failed at ${failed.at}: ${failed.message}`)
    } else if (folder !== null && last.place === 'home') {
      // A fallback in the data home is fresh, but the copy off this disk is what counts.
      const off =
        lastFolder === null
          ? 'none has reached the backup folder yet'
          : `the last one in the backup folder is ${ageOf(now.getTime() - Date.parse(lastFolder.at))} old`
      add('Backups', 'warn', `${text}; ${off}`)
    } else add('Backups', 'ok', text)
  }
  await checkPlainCopies(homeBackups, add, now)
  if (blobProblems.length > 0) {
    const list = blobProblems
      .map(
        (p) =>
          `${p.plugin} ${p.id} (${p.problem}, ${p.saved ? 'its older copy kept' : 'left out'})`,
      )
      .join(', ')
    add(
      'Portal files',
      'warn',
      `${String(blobProblems.length)} in the data home are damaged or can't be read: ${list}`,
    )
  }
  if (pruneStopped !== null) {
    add(
      'Backup pruning',
      'warn',
      `stopped, because ${pruneStopped}; old snapshots pile up until that file is moved away`,
    )
  }
}

/**
 * The doctor warns past these many plain copies the pruning keeps, or this many bytes of them
 * (#1151). The count is the pruning's own: every kind's newest RETENTION copies, so a folder the
 * pruning keeps as it means to never warns (#1207); only manual copies, which it never removes,
 * can go past it.
 */
export const PLAIN_COPY_LIMITS: { readonly count: number; readonly bytes: number } = {
  count: Object.values(RETENTION).reduce((a, b) => a + b, 0),
  bytes: 500e6,
}

/**
 * The plain (unencrypted) database copies left in the data home's backups folder (#1151): how
 * many and how large. It warns when some are past the pruning's rules (past their kind's newest
 * copies, or a daily, weekly or premigrate copy over 30 days old: `planPrune`, as if a snapshot
 * were verified now), since those wait for the next prune; when those it keeps pass
 * PLAIN_COPY_LIMITS; and names the manual ones when they are most of it, since nothing removes
 * those. Reads the folder only.
 */
async function checkPlainCopies(homeBackups: string, add: Add, now: Date): Promise<void> {
  const plain = await plainCopies(homeBackups)
  if (plain.count === 0) {
    add('Plain copies', 'ok', "none in the data home's backups folder")
    return
  }
  const names = await readdir(homeBackups).catch(() => [] as string[])
  const due = planPrune(names, { snapshotAt: now, now }).filter(
    (n) => parseBackupName(n) !== null,
  ).length
  const kept = plain.count - due
  const over = kept > PLAIN_COPY_LIMITS.count || plain.bytes > PLAIN_COPY_LIMITS.bytes
  const text = `${String(plain.count)} in the data home's backups folder, ${(plain.bytes / 1e6).toFixed(1)} MB`
  if (due === 0 && !over) {
    add('Plain copies', 'ok', text)
    return
  }
  const manualMost = plain.manual * 2 > plain.count || plain.manualBytes * 2 > plain.bytes
  const parts: string[] = []
  if (due > 0) {
    parts.push(
      `${String(due)} ${due === 1 ? 'is' : 'are'} past what the pruning keeps (each kind's ` +
        'newest copies, and 30 days for daily, weekly and premigrate ones): the next prune ' +
        'removes them once a newer snapshot is verified',
    )
  }
  if (over) {
    parts.push(
      `past ${String(PLAIN_COPY_LIMITS.count)} copies or ${String(PLAIN_COPY_LIMITS.bytes / 1e6)} MB`,
    )
  }
  add(
    'Plain copies',
    'warn',
    `${text}: ${parts.join('; ')}. ` +
      (manualMost
        ? `${String(plain.manual)} are manual copies, which nothing removes: delete the ones ` +
          `you no longer need from ${homeBackups}`
        : 'See docs/backups.md (Plain copies)'),
  )
}

/**
 * How a portal's state reads in the doctor: needs setup and failing both warn. A service that is
 * down isn't a broken install, so it never makes the doctor exit 1.
 */
const STATE_LEVEL: Record<PortalStatus['state'], CheckLevel> = {
  ready: 'ok',
  'needs-setup': 'warn',
  failing: 'warn',
}

/**
 * Each portal's state (#206), from its status hook, within its time limit: ready, needs setup
 * with the step to take, or failing with the cause. The hooks get the home's database and the
 * portal's secrets, and no AI: a status hook never needs it.
 */
async function checkPortals(
  config: Config,
  db: Db,
  secrets: SecretStore,
  plugins: readonly PluginDef[],
  add: Add,
  log: Logger,
): Promise<void> {
  if (plugins.length === 0) return
  const profile = await ProfileStore.open(db, log)
  const noAi = { forPlugin: () => unavailable('AI') } as unknown as AiService
  const host = new PluginHost(new PluginRegistry(plugins), {
    bus: new EventBus(log),
    log,
    ai: noAi,
    profile: () => profile.get(),
    home: config.home,
    db: db.plugins,
    secrets,
  })
  for (const plugin of plugins) {
    const { status } = await checkStatus(host, plugin, log)
    add(`Portal ${plugin.manifest.id}`, STATE_LEVEL[status.state], describeStatus(status))
  }
}

/** The key, secrets, Claude, Telegram, profile and AI spend; answers the secret store it opened. */
async function checkKeyAndData(
  config: Config,
  db: Db | null,
  add: Add,
  log: Logger,
  probe: CoreProbe,
  telegramClient: TelegramClient | undefined,
  shipped: string | null,
): Promise<SecretStore | null> {
  const paths = resolvePaths(config.home)
  const provider =
    config.keyProvider === 'file' ? fileProvider(paths.devMasterKey) : keyringProvider(config.home)
  const where = provider.kind === 'file' ? 'the dev key file' : 'Credential Manager'
  let key: Buffer | null
  try {
    key = await provider.loadKey()
  } catch (err) {
    add('Master key', 'fail', message(err))
    return null
  }

  const stored = db === null ? 0 : await countSecrets(db)
  if (key === null) {
    if (stored > 0) {
      add('Master key', 'fail', `missing from ${where}, but ${String(stored)} secrets need it`)
    } else add('Master key', 'warn', `not created yet; core creates one in ${where}`)
  } else add('Master key', 'ok', `in ${where}`)
  if (db === null) return null

  let secrets: SecretStore | null = null
  if (key !== null) {
    try {
      secrets = await SecretStore.open(db, key, new Scrubber())
      add('Secrets', 'ok', `${String(stored)} stored, all readable`)
    } catch (err) {
      add('Secrets', 'fail', `can't be read with this master key: ${message(err)}`)
    }
    // ADR-0021: until a kept copy of the recovery key is proven, the backups may open only on
    // this account. Only a passed "cli recovery-key check" records that (#272), not the export.
    const checked = await readExported(db)
    if (checked === null) {
      add(
        'Recovery key',
        'warn',
        'no kept copy checked yet: until one is, the backups open only on this Windows account; ' +
          'run "cli recovery-key export" in a terminal, keep it in a password manager, then ' +
          'test that copy with "cli recovery-key check"',
      )
    } else if (checked.keyId !== keyIdOf(key)) {
      add(
        'Recovery key',
        'warn',
        `the copy checked at ${checked.at} was another key's: export this home's, then check it`,
      )
    } else add('Recovery key', 'ok', `a kept copy passed the check at ${checked.at}`)
  }

  const keyName = AI_KEY_SECRETS[config.aiKey]
  if (config.aiClient === 'fake') add('Claude', 'ok', 'the fake client answers (nothing is spent)')
  else if (secrets !== null && (await secrets.has(keyName)))
    add('Claude', 'ok', `key "${keyName}" stored`)
  else {
    add(
      'Claude',
      'warn',
      `no "${keyName}" key stored, so AI calls will fail; store it with "cli secrets set ${keyName}"`,
    )
  }

  // Voice notes (ADR-0028): off, on with the key stored, on without it, or the fake answering.
  try {
    const voice = await new VoiceStore(db).get()
    const groqKey = GROQ_KEY_SECRETS[config.aiKey]
    if (voice.transcriber === 'off') add('Voice notes', 'ok', 'off (cli ai voice shows the steps)')
    else if (config.aiClient === 'fake')
      add('Voice notes', 'ok', 'on; the fake transcriber answers')
    else if (secrets !== null && (await secrets.has(groqKey)))
      add('Voice notes', 'ok', `on with ${voice.transcriber}; key "${groqKey}" stored`)
    else {
      add(
        'Voice notes',
        'warn',
        `on with ${voice.transcriber}, but no "${groqKey}" key is stored, so notes fail; store it with "cli secrets set ${groqKey}"`,
      )
    }
  } catch (err) {
    add('Voice notes', 'fail', message(err))
  }

  await checkTelegram(config, db, secrets, add, probe, telegramClient)
  await checkBrowserLink(db, add, probe, shipped)

  const profile = await ProfileStore.open(db, log)
  if (profile.updatedAt === null) {
    add('Owner profile', 'warn', "not saved: neutral defaults and the machine's time zone apply")
  } else add('Owner profile', 'ok', `saved; time zone ${profile.timeZone()}`)

  try {
    const ledger = new SqliteLedger(db)
    const capsStore = new CapsStore(db)
    const budget = new Budget({
      ledger,
      log,
      timeZone: () => profile.timeZone(),
      caps: () => capsStore.get(),
    })
    const { spend, caps } = await budget.status()
    const total =
      caps.totalUsd === null
        ? `${formatUsd(spend.total)} in total (no total cap)`
        : `${formatUsd(spend.total)} of ${formatUsd(caps.totalUsd)} in total`
    const detail =
      `${formatUsd(spend.today)} of ${formatUsd(caps.dailyUsd)} today, ` +
      `${formatUsd(spend.month)} of ${formatUsd(caps.monthlyUsd)} this month, ${total}`
    const near =
      nearCap(spend.today, caps.dailyUsd, caps.warnPct) ||
      nearCap(spend.month, caps.monthlyUsd, caps.warnPct) ||
      (caps.totalUsd !== null && nearCap(spend.total, caps.totalUsd, caps.warnPct))
    add('AI spend', near ? 'warn' : 'ok', detail)
  } catch (err) {
    add('AI spend', 'fail', message(err))
  }
  return secrets
}

/**
 * The browser link (ADR-0051, #1015): not linked, or linked and when the running core last heard
 * from the extension, or that the browser is away. A fact, never a fault: reading needs the
 * browser open, and a closed one is the owner's choice. A paused extension (#1031) or one older
 * than the build's warns, since nothing (or nothing drawn) is read until the owner acts there.
 */
async function checkBrowserLink(
  db: Db,
  add: Add,
  probe: CoreProbe,
  shipped: string | null,
): Promise<void> {
  const rows = await db.orm.select({ scopes: tokenRows.scopes }).from(tokenRows)
  if (!rows.some((r) => r.scopes.includes(BROWSER))) {
    add('Browser link', 'ok', 'not linked (cli browser link links one)')
    return
  }
  const live = (probe?.health as { browser?: { connected?: unknown; lastSeenAt?: unknown } } | null)
    ?.browser
  const seen = typeof live?.lastSeenAt === 'string' ? live.lastSeenAt : null
  let detail: string
  if (live === undefined) detail = 'linked'
  else if (live.connected === true) detail = `linked, seen ${seen ?? 'just now'}`
  else detail = `linked and away${seen === null ? '' : `, last seen ${seen}`}`
  // What the extension last said (ADR-0052): paused (#1031), the drawn sites, and whether it
  // needs a Reload.
  const said = { seen: await readSeen(db), shippedVersion: shipped }
  if (said.seen !== null) {
    if (said.seen.paused) detail += `; ${PAUSED_IN_EXTENSION}`
    detail +=
      said.seen.drawn.length === 0
        ? '; reads drawn pages on no site'
        : `; reads drawn pages on ${said.seen.drawn.join(', ')}`
    // The third switch (ADR-0054), named only where it is on.
    if ((said.seen.acting ?? []).length > 0) {
      detail += `; clicks and types on ${(said.seen.acting ?? []).join(', ')}`
    }
  }
  if (extensionOlder(said)) {
    add(
      'Browser link',
      'warn',
      `${detail}; the extension in the browser is ${said.seen?.version ?? ''}, older than this build's ${String(shipped)}: press Reload on the browser's extensions page`,
    )
  } else if (said.seen?.paused === true) {
    // The owner's switch, never a fault; a warning, because nothing is read until they resume.
    add('Browser link', 'warn', detail)
  } else add('Browser link', 'ok', detail)
}

async function checkTelegram(
  config: Config,
  db: Db,
  secrets: SecretStore | null,
  add: Add,
  probe: CoreProbe,
  client: TelegramClient | undefined,
): Promise<void> {
  const state = await new TelegramStore(db).get().catch(() => null)
  if (state === null) return
  const bot = `the ${config.telegramKey} bot`
  // The code comes from the running core, so from the hub (#297): `cli telegram pair` points there.
  const noChat = `${bot}; no chat yet: make a code with the hub's Pair a chat button (Silas page) and send /start <code> to the bot in a private chat`

  // A running core says what its poller is doing; the stored mode only says what was asked for.
  const live = probe?.health == null ? null : liveOf(probe.health)
  if (live !== null) {
    const { level, detail } = describeLive(live)
    if (live.state === 'off') {
      if (state.mode === 'on') {
        add('Telegram', 'warn', 'switched on after core started: restart Silas Portals to poll')
      } else add('Telegram', 'ok', detail)
    } else if (level === 'ok' && state.chatId === null) add('Telegram', 'warn', `on, ${noChat}`)
    else add('Telegram', level, `on, ${bot}, ${detail}`)
    return
  }

  if (state.mode === 'off') {
    add('Telegram', 'ok', "off: core doesn't poll the bot")
    return
  }
  if (client === undefined && config.telegramClient === 'fake') {
    add('Telegram', 'ok', `on, ${bot}, with the fake client (nothing reaches Telegram)`)
    return
  }
  const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
  if (client === undefined && (secrets === null || !(await secrets.has(token)))) {
    add('Telegram', 'fail', `on, but no "${token}" token is stored`)
    return
  }
  // No core answers: one getMe says whether the token works, without polling.
  const checked =
    client ?? (secrets === null ? null : createTelegramClient(config, secrets, new Scrubber()))
  const tokenCheck =
    checked === null
      ? { level: 'warn' as const, detail: "the token couldn't be read" }
      : await checkToken(checked)
  if (tokenCheck.level === 'fail') add('Telegram', 'fail', `on, ${bot}, but ${tokenCheck.detail}`)
  else if (state.chatId === null) add('Telegram', 'warn', `on, ${noChat}; ${tokenCheck.detail}`)
  else add('Telegram', tokenCheck.level, `on, ${bot}, answering one chat; ${tokenCheck.detail}`)
}

async function countSecrets(db: Db): Promise<number> {
  try {
    // No secrets table: the database hasn't been migrated yet, which the database check reports.
    if (!hasTable(db, 'secrets')) return 0
    return (await db.orm.select({ n: count() }).from(secretsTable))[0]?.n ?? 0
  } catch {
    // An unreadable database: the database check reports that too.
    return 0
  }
}

function checkRunningCore(probe: CoreProbe, build: BuildInfo, add: Add): void {
  if (probe === null) {
    add('Core', 'warn', 'not running')
    return
  }
  const { info } = probe
  if (probe.health !== null) {
    const health = probe.health as {
      ok?: boolean
      apiVersion?: number
      build?: { id?: unknown; dirty?: unknown; builtAt?: unknown }
    }
    // A core from before builds were stamped reports none.
    const theirs = health.build
    const running = typeof theirs?.id === 'string' ? theirs.id : null
    const where = `running on port ${String(info.port)} (pid ${String(info.pid)}), version ${info.version}`
    if (health.ok !== true)
      add('Core', 'fail', `port ${String(info.port)} answers, but not healthy`)
    else if (health.apiVersion !== API_VERSION) {
      add(
        'Core',
        'warn',
        `running API ${String(health.apiVersion)}, but this CLI is API ${String(API_VERSION)}`,
      )
    } else if (running === null) add('Core', 'ok', where)
    else if (
      // Only two stamped builds can be told apart this way. With a run from source on either
      // side, the command line and core are simply different code, and no restart changes that.
      running !== DEV_BUILD.id &&
      build.id !== DEV_BUILD.id &&
      !sameBuild(
        {
          id: running,
          dirty: typeof theirs?.dirty === 'boolean' ? theirs.dirty : null,
          builtAt: typeof theirs?.builtAt === 'string' ? theirs.builtAt : null,
        },
        build,
      )
    ) {
      // The code in memory isn't the code in this folder: an install that hasn't restarted core
      // yet, or a command line from another folder than the running core's.
      add(
        'Core',
        'warn',
        `${where}, build ${running}, but this command line is build ${build.id}; ` +
          'if a new build was just installed, restart Silas Portals to run it',
      )
    } else add('Core', 'ok', `${where}, build ${running}`)
  } else {
    add(
      'Core',
      'fail',
      `core.json names port ${String(info.port)}, but core didn't answer there ` +
        '(it has stopped, or hangs); restart Silas Portals',
    )
  }
}
