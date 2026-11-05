// `cli doctor`: checks everything core depends on and says what to do about each problem.
// It only reads: it never creates the data home, the database or a key, and never migrates.
// Safe to run while core is running.
import { existsSync } from 'node:fs'
import { access, constants, stat } from 'node:fs/promises'
import { pino } from 'pino'
import { Budget, formatUsd } from '../ai/budget.ts'
import { AI_KEY_SECRETS } from '../ai/client.ts'
import { LegacyLedger } from '../ai/legacy-ledger.ts'
import { SqliteLedger, type Ledger } from '../ai/ledger.ts'
import type { Config } from '../config.ts'
import { readCoreFile } from '../core-file.ts'
import { openDatabase, type Db } from '../db/client.ts'
import { planMigrations } from '../db/migrate.ts'
import { CORE_MIGRATIONS } from '../db/sources.ts'
import { LegacyBridge } from '../legacy/bridge.ts'
import type { Logger } from '../log.ts'
import { resolvePaths } from '../paths.ts'
import { blobStats } from '../plugins/blobs.ts'
import { PLUGINS } from '../plugins/plugins.gen.ts'
import { PluginModes } from '../plugins/modes.ts'
import { PluginRegistry } from '../plugins/registry.ts'
import { ProfileStore } from '../profile/store.ts'
import { fileProvider, keyringProvider } from '../secrets/key-provider.ts'
import { Scrubber } from '../secrets/scrubber.ts'
import { SecretStore } from '../secrets/store.ts'
import { TELEGRAM_KEY_SECRETS } from '../telegram/client.ts'
import { telegramInterlock } from '../telegram/interlock.ts'
import { TelegramStore } from '../telegram/store.ts'
import { API_VERSION } from '../version.ts'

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

  const node = opts.nodeVersion ?? process.versions.node
  if (nodeOk(node)) add('Node', 'ok', node)
  else add('Node', 'fail', `${node}, but core needs >=26.13 <27`)

  let registry: PluginRegistry | null = null
  try {
    registry = new PluginRegistry(
      (opts.plugins ?? PLUGINS).filter((p) => config.devPlugins || p.manifest.devOnly !== true),
    )
    add(
      'Plugins',
      'ok',
      `${String(registry.plugins.length)} loaded, ${String(registry.actions.length)} actions`,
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

  if (!(await exists(paths.home))) {
    add('Data home', 'warn', `${paths.home} doesn't exist yet; core creates it on its first start`)
  } else {
    try {
      await access(paths.home, constants.W_OK)
      add('Data home', 'ok', paths.home)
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
              `in ${paths.blobs} (the nightly backup covers the database only)`,
      )
    } catch (err) {
      add('Plugin files', 'fail', message(err))
    }
  }

  let db: Db | null = null
  try {
    if (!(await exists(paths.db))) {
      add('Database', 'warn', 'not created yet; core creates it on its first start')
    } else {
      db = openDatabase(paths.db)
      const sources = [CORE_MIGRATIONS, ...(registry?.migrationSources() ?? [])]
      const plan = await planMigrations(db.sqlite, sources)
      if (plan.pending.length === 0)
        add('Database', 'ok', `${String(plan.applied)} migrations applied`)
      else {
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

  if (db !== null && registry !== null) {
    // Cut-over ports export, so a missing export folder only matters once one is in write mode.
    let exporting = false
    try {
      const replacing = (await PluginModes.open(db, registry.plugins)).replacing()
      exporting = replacing.some((r) => r.mode === 'write')
      if (replacing.length > 0) {
        const list = replacing.map((r) => `${r.plugin.manifest.id} ${r.mode}`).join(', ')
        add('Plugin modes', 'ok', `${list} (cli plugins mode <id> shadow|write)`)
      }
    } catch (err) {
      add('Plugin modes', 'fail', message(err))
    }
    try {
      await checkExports(db, exporting, add, log)
    } catch (err) {
      add('Export folders', 'fail', message(err))
    }
  }

  try {
    await checkKeyAndData(config, db, add, log)
  } catch (err) {
    add('Stored data', 'fail', message(err))
  } finally {
    db?.close()
  }

  await checkRunningCore(paths.coreFile, add)
  if (config.legacyRoot !== null) await checkLegacy(config, config.legacyRoot, add, log)
  return checks
}

type Add = (name: string, level: CheckLevel, detail: string) => void

/**
 * The export folders (ADR-0013): none means plugins keep their data in the database only. A
 * missing folder warns only while a cut-over plugin exports there. Read-only: nothing is created.
 */
async function checkExports(db: Db, exporting: boolean, add: Add, log: Logger): Promise<void> {
  const folders = (await ProfileStore.open(db, log)).exportFolders()
  if (folders.length === 0) {
    add('Export folders', 'ok', 'none: plugins keep their data in the database only')
    return
  }
  const missing = folders.filter((f) => !existsSync(f))
  if (missing.length === 0) add('Export folders', 'ok', folders.join(', '))
  else if (!exporting) {
    add('Export folders', 'ok', `${folders.join(', ')} (not all there; nothing exports yet)`)
  } else {
    add('Export folders', 'warn', `missing: ${missing.join(', ')}; exports there fail`)
  }
}

async function checkKeyAndData(
  config: Config,
  db: Db | null,
  add: Add,
  log: Logger,
): Promise<void> {
  const paths = resolvePaths(config.home)
  const provider =
    config.keyProvider === 'file' ? fileProvider(paths.devMasterKey) : keyringProvider(config.home)
  const where = provider.kind === 'file' ? 'the dev key file' : 'Credential Manager'
  let key: Buffer | null
  try {
    key = await provider.loadKey()
  } catch (err) {
    add('Master key', 'fail', message(err))
    return
  }

  const stored = db === null ? 0 : countSecrets(db)
  if (key === null) {
    if (stored > 0) {
      add('Master key', 'fail', `missing from ${where}, but ${String(stored)} secrets need it`)
    } else add('Master key', 'warn', `not created yet; core creates one in ${where}`)
  } else add('Master key', 'ok', `in ${where}`)
  if (db === null) return

  let secrets: SecretStore | null = null
  if (key !== null) {
    try {
      secrets = await SecretStore.open(db, key, new Scrubber())
      add('Secrets', 'ok', `${String(stored)} stored, all readable`)
    } catch (err) {
      add('Secrets', 'fail', `can't be read with this master key: ${message(err)}`)
    }
  }

  const keyName = AI_KEY_SECRETS[config.aiKey]
  if (config.aiClient === 'fake') add('Claude', 'ok', 'the fake client answers (nothing is spent)')
  else if (secrets !== null && (await secrets.has(keyName)))
    add('Claude', 'ok', `key "${keyName}" stored`)
  else {
    add(
      'Claude',
      'warn',
      `no "${keyName}" key stored, so AI calls will fail; run "cli secrets import-legacy" or add it in Settings`,
    )
  }

  await checkTelegram(config, db, secrets, add)

  const profile = await ProfileStore.open(db, log)
  if (profile.updatedAt === null) {
    add('Owner profile', 'warn', "not saved: neutral defaults and the machine's time zone apply")
  } else add('Owner profile', 'ok', `saved; time zone ${profile.timeZone()}`)

  try {
    const ledger: Ledger =
      config.legacyRoot === null ? new SqliteLedger(db) : new LegacyLedger(config.legacyRoot, log)
    const budget = new Budget({ ledger, log, timeZone: () => profile.timeZone() })
    const { spend, caps } = await budget.status()
    const detail = `${formatUsd(spend.today)} of ${formatUsd(caps.dailyUsd)} today, ${formatUsd(spend.total)} of ${formatUsd(caps.totalUsd)} in total`
    const near =
      spend.today >= (caps.dailyUsd * caps.warnPct) / 100 || spend.total >= caps.totalUsd * 0.9
    add('AI spend', near ? 'warn' : 'ok', detail)
  } catch (err) {
    add('AI spend', 'fail', message(err))
  }
}

async function checkTelegram(
  config: Config,
  db: Db,
  secrets: SecretStore | null,
  add: Add,
): Promise<void> {
  const state = await new TelegramStore(db).get().catch(() => null)
  if (state === null) return
  if (state.mode === 'off') {
    add('Telegram', 'ok', "off: core doesn't poll the bot")
    return
  }
  const bot = `the ${config.telegramKey} bot`
  if (config.telegramClient === 'fake') {
    add('Telegram', 'ok', `on, ${bot}, with the fake client (nothing reaches Telegram)`)
    return
  }
  const token = TELEGRAM_KEY_SECRETS[config.telegramKey]
  const blocked = await telegramInterlock(config)
  if (secrets === null || !(await secrets.has(token))) {
    add('Telegram', 'fail', `on, but no "${token}" token is stored`)
  } else if (blocked !== null) {
    add('Telegram', 'warn', `on, but core won't poll: ${blocked}`)
  } else if (state.chatId === null) {
    add('Telegram', 'warn', `on, ${bot}; no chat yet: send /start to the bot in a private chat`)
  } else add('Telegram', 'ok', `on, ${bot}, answering one chat`)
}

function countSecrets(db: Db): number {
  try {
    const row = db.sqlite.prepare('SELECT count(*) AS n FROM secrets').get() as
      { n: number } | undefined
    return row?.n ?? 0
  } catch {
    // No secrets table: the database hasn't been migrated yet, which the database check reports.
    return 0
  }
}

async function checkRunningCore(coreFile: string, add: Add): Promise<void> {
  const info = await readCoreFile(coreFile).catch(() => null)
  if (info === null) {
    add('Core', 'warn', 'not running')
    return
  }
  try {
    const res = await fetch(`http://127.0.0.1:${String(info.port)}/v1/health`, {
      signal: AbortSignal.timeout(2_000),
    })
    const health = (await res.json()) as { ok?: boolean; apiVersion?: number }
    if (health.ok !== true)
      add('Core', 'fail', `port ${String(info.port)} answers, but not healthy`)
    else if (health.apiVersion !== API_VERSION) {
      add(
        'Core',
        'warn',
        `running API ${String(health.apiVersion)}, but this CLI is API ${String(API_VERSION)}`,
      )
    } else
      add(
        'Core',
        'ok',
        `running on port ${String(info.port)} (pid ${String(info.pid)}), version ${info.version}`,
      )
  } catch {
    add(
      'Core',
      'warn',
      `core.json names port ${String(info.port)}, but nothing answers there (a stale file)`,
    )
  }
}

async function checkLegacy(config: Config, root: string, add: Add, log: Logger): Promise<void> {
  if (!(await exists(root))) {
    add('v0.1 checkout', 'fail', `${root} doesn't exist (WIDGETBUTLER_LEGACY_ROOT)`)
    return
  }
  try {
    const caps = await new LegacyLedger(root, log).sharedCaps()
    add(
      'v0.1 checkout',
      'ok',
      `${root}; its AI caps are read (${formatUsd(caps.dailyUsd ?? 0)} a day)`,
    )
  } catch (err) {
    add('v0.1 checkout', 'fail', `${message(err)}; core refuses AI calls without it`)
  }
  const bridge = new LegacyBridge({
    legacyRoot: root,
    hubUrl: config.legacyHubUrl,
    log,
    scrubber: new Scrubber(),
  })
  if (await bridge.refresh())
    add('v0.1 hub', 'ok', `answering; ${String(bridge.actions.length)} actions bridged as legacy.*`)
  else
    add(
      'v0.1 hub',
      'warn',
      `not answering at ${config.legacyHubUrl}, so legacy.* actions will fail`,
    )
}
