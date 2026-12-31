// Starts and stops one core instance. main.ts wires it to the process; tests drive it directly.
// Each part of core is built in its own file under wire/ (#1154). This file keeps the order those
// files are called in, what a running core is, and the shutdown.
import type { PluginDef } from '@silas/sdk'
import type { AiService } from './ai/service.ts'
import type { AlertService } from './alerts/service.ts'
import type { Assistant } from './assistant/assistant.ts'
import type { TokenRegistry } from './auth/tokens.ts'
import type { AutomationEngine } from './automations/engine.ts'
import { exists } from './backup/format.ts'
import { RESTORE_INTERRUPTED } from './backup/restore.ts'
import { recordBuildStart, type BuildStart } from './build-start.ts'
import type { Config } from './config.ts'
import { removeCoreFile, writeCoreFile } from './core-file.ts'
import type { DailySummary } from './daily/summary.ts'
import { openDatabase, type Db } from './db/client.ts'
import { EventBus } from './events/bus.ts'
import { lockHome, type HomeLock } from './home-lock.ts'
import type { Scheduler } from './jobs/scheduler.ts'
import { scenePortals } from './layout/scene.ts'
import { createLogger, flushLogger, type Logger } from './log.ts'
import type { NudgeEngine } from './nudges/engine.ts'
import type { RunCommand } from './ops/doctor.ts'
import { adoptLegacyHome, legacyLines, type Keyring } from './ops/legacy-home.ts'
import { ensureDirs, resolvePaths, type Paths } from './paths.ts'
import { AFTER_STOP_MS, type PluginHost } from './plugins/host.ts'
import type { UrlOpener } from './plugins/loopback.ts'
import { PLUGINS } from './plugins/plugins.gen.ts'
import { PluginRegistry } from './plugins/registry.ts'
import type { PortalSwitches } from './plugins/switches.ts'
import type { ProfileStore } from './profile/store.ts'
import type { ProposalService } from './proposals/service.ts'
import { Scrubber } from './secrets/scrubber.ts'
import type { SecretStore } from './secrets/store.ts'
import { readAlive, type sayBack, writeAlive } from './telegram/back.ts'
import type { TelegramClient } from './telegram/client.ts'
import type { MenuSync } from './telegram/menu.ts'
import type { TelegramService } from './telegram/service.ts'
import type { Timeline } from './timeline/timeline.ts'
import { API_VERSION, APP_VERSION, BUILD, type BuildInfo } from './version.ts'
import { wireAi } from './wire/ai.ts'
import { wireAssistant } from './wire/assistant.ts'
import { wireAutomations } from './wire/automations.ts'
import { wireDoors } from './wire/doors.ts'
import { wireHttp } from './wire/http.ts'
import { wirePlugins } from './wire/plugins.ts'
import { wireStorage } from './wire/storage.ts'

export interface RunningCore {
  port: number
  /** The screens listener's port (#75), on loopback too; null while screens are off. */
  readonly screensPort: number | null
  paths: Paths
  log: Logger
  db: Db
  secrets: SecretStore
  tokens: TokenRegistry
  plugins: PluginHost
  bus: EventBus
  scheduler: Scheduler
  ai: AiService
  profile: ProfileStore
  assistant: Assistant
  telegram: TelegramService
  alerts: AlertService
  /** The proposals inbox (#148). */
  proposals: ProposalService
  /** Which portals are on in this home (#201); this core runs the ones that were as it started. */
  switches: PortalSwitches
  /** The build this core runs, and whether this is the first start on it (#191). */
  build: BuildStart
  /** Whether this start said Silas is back (#195), once it has decided; it never rejects. */
  back: Promise<Awaited<ReturnType<typeof sayBack>>>
  /** What this start did about the bot's profile and menu (#203), once done; it never rejects. */
  menu: Promise<MenuSync>
  /** Every portal service's start (ADR-0034), once each has settled; it never rejects. */
  servicesStarted: Promise<void>
  /** The shared timeline (#105): core's reads across the portals' rows. */
  timeline: Timeline
  /**
   * The ids of the portals whose timeline backfill this start ran (#105), once every pending one
   * has settled; it never rejects. A failed one is left for the next start.
   */
  backfilled: Promise<string[]>
  /** Stops listening, closes the database and removes core.json. Safe to call more than once. */
  stop: (reason: string) => Promise<void>
}

export interface StartOptions {
  /** Also log to stdout (default true). */
  stdout?: boolean
  /** The compiled-in plugins (plugins.gen.ts) unless a test passes its own. */
  plugins?: readonly PluginDef[]
  /** Which of them have a widget UI (WIDGET_IDS in plugins.gen.ts) unless a test says. */
  widgets?: ReadonlySet<string>
  /** Tests shorten how long the "back" line waits for the poller to settle (#195). */
  backSettleMs?: number
  /** A Telegram client a test drives, instead of the one the config picks. */
  telegramClient?: TelegramClient
  /** Opens plugins' sign-in pages; the default browser unless a test stands in. */
  openUrl?: UrlOpener
  /** Credential Manager, unless a test stands in (ops/legacy-home.ts). */
  keyring?: Keyring
  /** The build this core runs; the one beside its own code unless a test says. */
  build?: BuildInfo
  /**
   * Asks whoever runs core to restart it: the portals switched on or off changed (#201). main.ts
   * stops core and exits with RESTART_EXIT_CODE, and the shell starts it again. Without it, core
   * only logs that a restart would apply them.
   */
  onRestart?: (reason: string) => void
  /** How often core looks at the portal switches, and how long a change settles (tests). */
  switchWatch?: { everyMs: number; settleMs: number }
  /** The clock of the device tokens and pairing codes (#75); the real one unless a test says. */
  now?: () => Date
  /** How often core catches up with devices revoked from the command line (#75); 2 s. */
  devicesSyncMs?: number
  /** Runs Tailscale's command line for Settings → Devices (#1515); tests pass a fake. */
  runCommand?: RunCommand
  /** The built UI core serves; apps/ui/dist unless a test gives a small one. */
  uiDir?: string
}

/** core's exit code when it stops to restart (the portals changed), so the shell starts it again. */
export const RESTART_EXIT_CODE = 75

/** What every part of core is wired with (the files under wire/, #1154). */
export interface CoreBase {
  config: Config
  opts: StartOptions
  paths: Paths
  log: Logger
  scrubber: Scrubber
  bus: EventBus
  db: Db
}

/**
 * The parts made after a part that calls them. That part is handed a function, such as
 * `() => late.host`, and calls it only when it runs, never while core is being wired.
 */
interface Late {
  host: PluginHost
  daily: DailySummary
  automations: AutomationEngine
  nudges: NudgeEngine
  assistant: Assistant
  timeline: Timeline
}

export async function startCore(config: Config, opts: StartOptions = {}): Promise<RunningCore> {
  // A home from before the rename (ADR-0018), adopted before anything opens a file in it.
  const legacyHome = adoptLegacyHome(config.home, config.localAppData)
  const paths = resolvePaths(config.home)
  // A restore that stopped half way leaves the home half swapped: it is finished first (#71).
  // Checked before any folder is made, so an empty one never stands in the swap's way.
  if (await exists(paths.restoreMarker)) throw new Error(RESTORE_INTERRUPTED)
  await ensureDirs(paths)
  // One core per home (#193): taken before the log, the database or Telegram is touched, and
  // given up when the start fails or core stops.
  const homeLock = await lockHome(paths)
  return startLocked(config, opts, paths, legacyHome, homeLock).catch((err: unknown) => {
    homeLock.release()
    throw err
  })
}

/**
 * Builds every part of core but the HTTP server, in the order core has always started. The order
 * of these calls is the start order: a new part takes its place among them, in its area's file.
 */
async function wireAll(base: CoreBase, compiled: readonly PluginDef[]) {
  const late = {} as Late
  const portals = await wirePlugins(base, compiled)
  const { registry, pluginIds, audit } = portals
  const stores = await wireStorage(base, registry)
  const ai = wireAi(base, stores)
  const auto = wireAutomations(base, {
    registry,
    stores,
    host: () => late.host,
    nudges: () => late.nudges,
  })
  const doors = wireDoors(base, {
    registry,
    pluginIds,
    stores,
    nudgeDefs: auto.nudgeDefs,
    host: () => late.host,
    assistant: () => late.assistant,
  })
  const { alerts } = doors
  const brain = wireAssistant(base, {
    portals,
    stores,
    ai,
    doors,
    lights: auto.lights,
    host: () => late.host,
    daily: () => late.daily,
    automations: () => late.automations,
    assistant: () => late.assistant,
    timeline: () => late.timeline,
  })
  const { proposals } = brain
  const { host, daily, timeline, backfill } = portals.host({
    stores,
    ai,
    alerts,
    proposals,
    // ctx.memory (#151): a portal's own facts, read-only.
    memory: brain.portalMemory,
    // ctx.nudges (#525): the one engine, read when a portal starts a nudge.
    nudges: () => late.nudges,
    // An automation's OK (ADR-0082), read from the engine at each of its calls; none before it.
    automationOk: async (id, run) =>
      (late.automations as AutomationEngine | undefined) === undefined
        ? false
        : await late.automations.okHolds(id, run),
    // The actions that are no portal's: Silas's own, then the owner's lock rules and light rules.
    extraActions: [brain.actions, auto.ownerActions, auto.ownActions],
  })
  late.host = host
  late.daily = daily
  late.timeline = timeline
  const engines = auto.engines({ host, alerts, proposals, audit })
  late.automations = engines.automations
  late.nudges = engines.nudges
  const silas = await brain.finish({ host, daily, automations: engines.automations })
  late.assistant = silas.assistant
  const tg = doors.telegram({
    host,
    daily,
    // /day follows the desktop's portal order (#1439), read at each /day.
    portalOrder: async () =>
      (await stores.layout.scene(scenePortals(registry.plugins, portals.widgets))).belt.order,
    automations: engines.automations,
    brain,
    silas,
  })
  const scheduler = await portals.jobs({
    host,
    daily,
    timeline,
    stores,
    engines,
    proposals,
    trust: silas.trust,
    alerts,
    notices: silas.notices,
    coach: silas.brief,
  })
  return {
    portals,
    stores,
    ai,
    auto,
    doors,
    brain,
    host,
    daily,
    timeline,
    backfill,
    engines,
    silas,
    tg,
    scheduler,
  }
}

async function startLocked(
  config: Config,
  opts: StartOptions,
  paths: Paths,
  legacyHome: ReturnType<typeof adoptLegacyHome>,
  homeLock: HomeLock,
): Promise<RunningCore> {
  const scrubber = new Scrubber()
  const log = createLogger({
    level: config.logLevel,
    file: paths.logFile,
    stdout: opts.stdout ?? true,
    scrubber,
  })
  if (config.devOverrides.length > 0) {
    log.warn(
      { variables: config.devOverrides },
      'dev-only settings allowed on the real data home by SILAS_DEV=1',
    )
  }
  for (const line of legacyLines(legacyHome, null)) log.info(line.fields, line.msg)

  // Checked before anything opens: a broken plugin stops startup with a clear error. Every
  // compiled-in plugin is checked, on or off, so switching one on can't stop core from starting.
  const compiled = opts.plugins ?? PLUGINS
  new PluginRegistry(compiled)
  const bus = new EventBus(log)

  const db = openDatabase(paths.db)
  const base: CoreBase = { config, opts, paths, log, scrubber, bus, db }
  const parts = await wireAll(base, compiled).catch((err: unknown) => {
    db.close()
    throw err
  })
  const { portals, stores, host, engines, tg, scheduler } = parts
  // Listeners get other portals' events after emit returns (ADR-0026, #156); the nudges and the
  // automations follow them once delivery runs.
  const delivery = portals.deliver(host)
  await engines.start(delivery)
  portals.warnAbsent()

  const http = await wireHttp(base, parts)
  const { port } = http
  // The server is up, so this start counts: note the build it runs.
  const build = await recordBuildStart(db, opts.build ?? BUILD, log)
  log.info({ build }, 'build')
  // How long core was down: the last record before this start writes its own (#195).
  const now = new Date()
  const previous = await readAlive(db).catch(() => null)
  const alive = () => writeAlive(db, { at: new Date().toISOString(), plugins: portals.pluginIds })
  await alive().catch((err: unknown) => {
    log.warn({ err }, "couldn't note that core is alive")
  })
  scheduler.start()
  await tg.telegram.start()
  const said = tg.announce({ build, previous, now })

  await writeCoreFile(paths.coreFile, {
    port,
    pid: process.pid,
    apiVersion: API_VERSION,
    version: APP_VERSION,
    startedAt: new Date(http.startedAt).toISOString(),
  })
  log.info({ port, version: APP_VERSION, apiVersion: API_VERSION }, 'core listening')

  // What changed outside this core while it runs: a portal switched on or off asks for a restart;
  // the desktop scene is published again.
  const unwatch = portals.watch()
  const unwatchScene = http.watchScene()

  // Portal services (ADR-0034), once core is up: only for a running portal the home's own switch
  // turned on. Not awaited: a slow or failing start never holds core up, and one that throws
  // leaves its portal failing.
  const servicesStarted = host.startServices(portals.switchedOn)

  // The timeline's backfill (#105): each running portal's hook that hasn't run in this home, one
  // after another, once core is up. Not awaited, so a first start stays fast; a failure is tried
  // again at the next start, and a stop ends it.
  const backfillStop = new AbortController()
  const backfilled = parts.backfill.pending(backfillStop.signal).catch((err: unknown) => {
    log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'timeline backfill stopped')
    return []
  })

  let stopping: Promise<void> | undefined
  const stop = (reason: string): Promise<void> => {
    stopping ??= (async () => {
      log.info({ reason }, 'core stopping')
      unwatch()
      unwatchScene()
      engines.automations.stop()
      // A clean stop ends no nudge and no lock: the rows stay and the next start picks them up.
      engines.nudges.stop()
      delivery.stop()
      backfillStop.abort()
      said.abort()
      // The services stop alongside Telegram and the jobs, two seconds at most, and are awaited
      // before the database closes, so their last state write lands (ADR-0034).
      const servicesStopped = host.stopServices()
      // Telegram's stop lets a running answer finish (3 s at most, #202), and the jobs wind down,
      // while the back line gets its time: together well inside the shell's 5 seconds.
      const telegramStopped = tg.telegram.stop()
      const jobsStopped = scheduler.stop(3_000)
      // A send stuck inside Telegram must not hold the quit up: two seconds at most.
      let backTimer: NodeJS.Timeout | undefined
      await Promise.race([
        Promise.all([said.back, said.menu]),
        new Promise((resolve) => {
          backTimer = setTimeout(resolve, 2_000)
        }),
      ])
      clearTimeout(backTimer)
      await Promise.all([telegramStopped, jobsStopped])
      // A clean stop is the last moment core was alive.
      await alive().catch((err: unknown) => {
        log.warn({ err }, "couldn't note that core is alive")
      })
      host.stop()
      // Handed-over work (a cart fill, ADR-0079) was told to end with the actions: its last
      // write lands before the database closes, two seconds at most.
      const handedStopped = host.afterIdle(AFTER_STOP_MS)
      await http.close()
      await servicesStopped
      if (!(await handedStopped)) log.warn({ limitMs: AFTER_STOP_MS }, 'handed-over work left')
      // A backfill was told to stop with the rest; its write under way lands first, two seconds
      // at most.
      let backfillTimer: NodeJS.Timeout | undefined
      await Promise.race([
        backfilled,
        new Promise((resolve) => {
          backfillTimer = setTimeout(resolve, AFTER_STOP_MS)
        }),
      ])
      clearTimeout(backfillTimer)
      db.close()
      await removeCoreFile(paths.coreFile, process.pid)
      homeLock.release()
      await flushLogger(log)
    })()
    return stopping
  }
  return {
    port,
    get screensPort() {
      return http.screensPort
    },
    paths,
    log,
    db,
    secrets: stores.secrets,
    tokens: stores.tokens,
    plugins: host,
    bus,
    scheduler,
    ai: parts.ai,
    profile: stores.profile,
    assistant: parts.silas.assistant,
    telegram: tg.telegram,
    alerts: parts.doors.alerts,
    proposals: parts.brain.proposals,
    switches: portals.switches,
    build,
    back: said.back,
    menu: said.menu,
    servicesStarted,
    timeline: parts.timeline,
    backfilled,
    stop,
  }
}
