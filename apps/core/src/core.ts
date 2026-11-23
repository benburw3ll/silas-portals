// Starts and stops one core instance. main.ts wires it to the process; tests drive it directly.
import { serve, type ServerType, type WebSocketServerLike } from '@hono/node-server'
import { ownerOf, type PluginDef } from '@silas/sdk'
import { randomBytes } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { CapsStore } from './ai/caps.ts'
import type { AiService } from './ai/service.ts'
import { createAiService } from './ai/setup.ts'
import { CORE_ALERTS } from './alerts/core-alerts.ts'
import { AlertService, alertsJob } from './alerts/service.ts'
import { AUTOMATION_ALERT, AUTOMATION_STOPPED, AutomationEngine } from './automations/engine.ts'
import { MasterStore, wantsOf } from './masters/masters.ts'
import { QuietCheck, QuietSwitch } from './coach/quiet.ts'
import { NudgeEngine, nudgeAlerts } from './nudges/engine.ts'
import { NudgeOwnerActions } from './nudges/owner-actions.ts'
import { NudgeStatsReader } from './nudges/stats.ts'
import { lockReadiness, NudgeSettingsStore } from './nudges/settings.ts'
import { MayTrust, type TrustChecks } from './coach/trust.ts'
import { automationKind, checkinKind, mayKind, nudgeKind, ruleKind } from './proposals/appliers.ts'
import { ProposalService } from './proposals/service.ts'
import { FindingsStore } from './findings/store.ts'
import { ProposalStore } from './proposals/store.ts'
import { AssistantActions, type ListedLight } from './assistant/actions.ts'
import { desktopPlanHooks, desktopTools } from './assistant/desktop.ts'
import { ASSISTANT_PLUGIN, AUTOMATIONS_ACTION, RULES_ACTION } from './assistant/prompt.ts'
import { ownOf, Plans } from './confirm/plan.ts'
import { CatalogService } from './catalog/service.ts'
import {
  automationPlanHooks,
  registerAutomationChange,
  type AutomationChanges,
} from './assistant/automation-change.ts'
import { nudgeViews } from './http/routes/nudges.ts'
import { Assistant, type Channel } from './assistant/assistant.ts'
import { ChatMemory } from './assistant/memory.ts'
import { AssistantStore } from './assistant/store.ts'
import { registerRuleChange, rulePlanHooks } from './assistant/rule-change.ts'
import { ConfirmService } from './confirm/service.ts'
import type { TelegramClient } from './telegram/client.ts'
import { PluginCommands } from './telegram/commands.ts'
import type { TelegramService } from './telegram/service.ts'
import { syncMenu, type MenuSync } from './telegram/menu.ts'
import { createTelegram, createTelegramClient } from './telegram/setup.ts'
import { TelegramStore } from './telegram/store.ts'
import { ADMIN } from './auth/scopes.ts'
import { TokenRegistry } from './auth/tokens.ts'
import { recordBuildStart, type BuildStart } from './build-start.ts'
import { aliveJob, BACK_ALERT, readAlive, sayBack, writeAlive } from './telegram/back.ts'
import type { Config } from './config.ts'
import { removeCoreFile, writeCoreFile } from './core-file.ts'
import { DailySummary } from './daily/summary.ts'
import { exists, keyIdOf } from './backup/format.ts'
import { RESTORE_INTERRUPTED } from './backup/restore.ts'
import { premigrateSnapshot } from './backup/run.ts'
import { recordKeyId } from './backup/settings.ts'
import { backupDatabase, pruneBackups, verifiedSnapshotAt } from './db/backup.ts'
import { openDatabase, type Db } from './db/client.ts'
import { migrate } from './db/migrate.ts'
import { CORE_MIGRATIONS } from './db/sources.ts'
import { EventBus } from './events/bus.ts'
import { Delivery } from './events/delivery.ts'
import { lockHome, type HomeLock } from './home-lock.ts'
import { createApp } from './http/app.ts'
import { BROWSER_PROTOCOL } from './http/routes/browser.ts'
import { EVENTS_PROTOCOL } from './http/routes/events.ts'
import { coreJobs } from './jobs/core-jobs.ts'
import { Scheduler } from './jobs/scheduler.ts'
import { publishScene, scenePortals, watchScene } from './layout/scene.ts'
import { standIns } from './plugins/stand-ins.ts'
import { LayoutStore } from './layout/store.ts'
import { createLogger, flushLogger, LogRotation, type Logger } from './log.ts'
import { adoptLegacyHome, adoptLegacyKey, legacyLines, type Keyring } from './ops/legacy-home.ts'
import { ensureDirs, resolvePaths, type Paths } from './paths.ts'
import { BlobService } from './plugins/blobs.ts'
import {
  actAuditAction,
  auditAction,
  BEFORE_LEAVING,
  BrowserService,
  type BrowserSource,
} from './plugins/browser.ts'
import { FakeBrowser } from './plugins/browser-fake.ts'
import { clearSeen, readSeen, writeSeen } from './plugins/browser-seen.ts'
import {
  browserLink,
  extensionVersion,
  guidePath,
  hostScriptPath,
  keyringStore,
  memoryKeys,
  memoryRegistry,
  refreshExtensionCopy,
  STAGED_EXTENSION,
  watchBrowserLink,
  windowsRegistry,
  writeGuide,
  type BrowserLinkOps,
} from './ops/browser-link.ts'
import { fakeLauncher, windowsLauncher, type BrowserLauncher } from './ops/browser-launcher.ts'
import { BROWSER } from './auth/scopes.ts'
import { tokens as tokenRows } from './db/schema/core.ts'
import { ExportService } from './plugins/exports.ts'
import { readPortalFolders } from './plugins/folders.ts'
import { CallAudit } from './plugins/audit.ts'
import { PluginHost } from './plugins/host.ts'
import { LoopbackService, openInBrowser, type UrlOpener } from './plugins/loopback.ts'
import { ProfileStore } from './profile/store.ts'
import { PLUGINS, WIDGET_IDS } from './plugins/plugins.gen.ts'
import { listensTargets, PluginRegistry, usesTargets } from './plugins/registry.ts'
import { PortalSwitches, watchSwitches } from './plugins/switches.ts'
import { fileProvider, keyringProvider } from './secrets/key-provider.ts'
import { Scrubber } from './secrets/scrubber.ts'
import { SecretStore } from './secrets/store.ts'
import { clockTime, dayKey } from './time.ts'
import { API_VERSION, APP_VERSION, BUILD, DEV_BUILD, type BuildInfo } from './version.ts'

/** Incoming event-socket messages are small subscribe/unsubscribe requests. */
const MAX_SOCKET_MESSAGE_BYTES = 64 * 1024

export interface RunningCore {
  port: number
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
}

/** core's exit code when it stops to restart (the portals changed), so the shell starts it again. */
export const RESTART_EXIT_CODE = 75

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
  let profile: ProfileStore
  let scheduler: Scheduler
  let secrets: SecretStore
  let tokens: TokenRegistry
  let ai: AiService
  let plugins: PluginHost
  let assistant: Assistant
  let telegram: TelegramService
  let commands: PluginCommands
  let plans: Plans
  let telegramClient: TelegramClient
  let alerts: AlertService
  let masters: MasterStore
  let daily: DailySummary
  let audit: CallAudit
  /** ctx.browser's source (ADR-0051): the linked extension, or the dev fake. */
  let browser: BrowserSource
  /** The extension's end of the link, when it is the real one. */
  let browserService: BrowserService | null = null
  let link: BrowserLinkOps
  /** What opens core's guide page in a browser (ADR-0053): Explorer's, or the dev fake. */
  let launcher: BrowserLauncher
  let automations: AutomationEngine
  let nudgeEngine: NudgeEngine
  const nudgeSettings = new NudgeSettingsStore(db)
  // The settings' lock action and why it can't run now (#673), read at call time, once the host is
  // made: for a rule's write, `nudges.allowLock` and Silas's light-rule tool.
  const lockState = async () => {
    const s = await nudgeSettings.get()
    return { action: s.lockAction, why: (await lockReadiness(plugins, s)).why }
  }
  let proposals: ProposalService
  let findings: FindingsStore
  let confirms: ConfirmService
  let telegramStore: TelegramStore
  let assistantName: () => string
  let switches: PortalSwitches
  let switchedOn: ReadonlySet<string>
  let registry: PluginRegistry
  let pluginIds: string[]
  let masterKey: Buffer
  let logs: LogRotation
  try {
    // Only the portals switched on in this home run (#201). An off one's migrations wait too:
    // its tables stay as they are until it's switched on, and that start migrates them.
    switches = new PortalSwitches(db, compiled, config.devPlugins)
    // Read once: the registry and the services (ADR-0034) follow the same switches.
    const states = await switches.list()
    const onIds = new Set(states.filter((s) => s.on).map((s) => s.id))
    const on = compiled.filter((p) => onIds.has(p.manifest.id))
    // A service starts only for a portal the home's own switch turned on, never one
    // SILAS_DEV_PLUGINS alone did.
    switchedOn = new Set(states.filter((s) => s.chosen === true).map((s) => s.id))
    registry = new PluginRegistry(
      on,
      compiled.filter((p) => !on.includes(p)),
    )
    pluginIds = registry.plugins.map((p) => p.manifest.id)
    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    const { applied } = await migrate(
      db.sqlite,
      [CORE_MIGRATIONS, ...registry.migrationSources()],
      {
        beforeApply: async () => {
          // An encrypted snapshot in the data home (ADR-0021). A home whose key isn't in place
          // yet (an old home whose key moves after the migrations) gets a plain copy there.
          const key = await keys.loadKey()
          if (key === null) {
            const file = await backupDatabase(db.sqlite, paths.backups, 'premigrate')
            const pruned = await pruneBackups(paths.backups, await verifiedSnapshotAt(db))
            log.info({ file, pruned: pruned.length }, 'backed up the database before migrating')
            return
          }
          const name = await premigrateSnapshot({ sqlite: db.sqlite, paths, key, log })
          log.info({ name }, 'backed up the database before migrating')
        },
      },
    )
    if (applied.length > 0) log.info({ applied }, 'database migrated')

    profile = await ProfileStore.open(db, log)
    log.info({ timeZone: profile.timeZone(), saved: profile.updatedAt !== null }, 'owner profile')
    const timeZone = () => profile.timeZone()
    // The startup rotation (#298), once the owner's day is known: a log from an earlier day or
    // past 10 MB moves aside, with this start's first lines. The job does the same while it runs.
    logs = new LogRotation({
      log,
      file: paths.logFile,
      timeZone,
      retentionDays: config.logRetentionDays,
    })
    await logs.run()
    const assistantStore = await AssistantStore.open(db, log, () =>
      dayKey(new Date(), profile.timeZone()),
    )
    assistantName = () => assistantStore.get().name
    masters = await MasterStore.open(db)
    audit = new CallAudit(db)
    scheduler = new Scheduler({ db, log, scrubber, timeZone })

    // Before the key loads: the new Credential Manager entry gets the old key, never a new one.
    const legacyKey = await adoptLegacyKey({ ...config, db, keyring: opts.keyring })
    for (const line of legacyLines(null, legacyKey)) log.info(line.fields, line.msg)
    masterKey = await keys.loadOrCreateKey()
    // Which key this home's data is under, so "cli recovery-key import" can prove a key in a
    // home with no secrets (ADR-0021).
    await recordKeyId(db, keyIdOf(masterKey))
    secrets = await SecretStore.open(db, masterKey, scrubber)
    log.info({ keyProvider: keys.kind, secrets: scrubber.size }, 'secrets unlocked')

    tokens = await TokenRegistry.open(db, scrubber)
    if (config.bootstrapToken !== null) tokens.addEphemeral(config.bootstrapToken, 'shell', [ADMIN])

    // The browser link (ADR-0051, #1015): nothing is written until the owner links a browser.
    const linkTokens = tokens
    const linked = () => linkTokens.list().some((t) => t.scopes.includes(BROWSER))
    const callAudit = audit
    // The sites the loaded portals declare drawn (ADR-0052), for the hub's card.
    const drawnSites = [
      ...new Set(registry.plugins.flatMap((p) => p.manifest.browserDrawnHosts ?? [])),
    ].sort()
    // And the sites they click and type on (ADR-0054).
    const actSites = [
      ...new Set(registry.plugins.flatMap((p) => p.manifest.browserActHosts ?? [])),
    ].sort()
    // The fake browser's link never touches this machine: its registry keys and token stay in
    // memory, and its launcher opens nothing (ADR-0053).
    const fakeBrowser = config.browserClient !== 'extension'
    if (fakeBrowser) {
      const fake = new FakeBrowser({
        dir: config.browserPages,
        log,
        drawnSites,
        actSites,
        ...(config.browserClient === 'fake-setup'
          ? { setup: { linked, stepMs: config.browserStepMs } }
          : {}),
      })
      browser = fake
      launcher = fakeLauncher(() => {
        fake.extensionLoaded()
      })
    } else {
      if (linked()) {
        await refreshExtensionCopy(config.home, STAGED_EXTENSION).catch((err: unknown) => {
          log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'extension copy kept')
        })
        // The guide page follows the build's words (ADR-0053).
        await writeGuide(config.home).catch((err: unknown) => {
          log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'guide page kept')
        })
      }
      launcher = windowsLauncher({ guide: guidePath(config.home) })
      browserService = new BrowserService({
        log,
        linked,
        stagedVersion: await extensionVersion(STAGED_EXTENSION),
        drawnSites,
        actSites,
        record: (row) =>
          callAudit.record({
            at: row.at,
            callerKind: 'plugin',
            callerId: row.plugin,
            action:
              row.kind === undefined
                ? auditAction(row.host, row.drawn)
                : actAuditAction(row.host, row.kind),
            outcome: row.outcome,
            ms: row.ms,
            causeId: row.causeId,
            depth: 0,
          }),
        pastFetches: (host, since) =>
          callAudit.timesOf(
            [auditAction(host), auditAction(host, true), actAuditAction(host, 'act')],
            since,
            BEFORE_LEAVING,
          ),
        remember: (seen) => writeSeen(db, seen),
      })
      browser = browserService
    }
    link = browserLink({
      home: config.home,
      tokens,
      registry: fakeBrowser ? memoryRegistry() : windowsRegistry,
      keys: fakeBrowser ? memoryKeys() : keyringStore,
      keyProvider: config.keyProvider,
      stagedExtension: STAGED_EXTENSION,
      node: process.execPath,
      hostScript: hostScriptPath(),
      seen: { read: () => readSeen(db), clear: () => clearSeen(db) },
    })

    ai = createAiService({ config, db, secrets, profile, log })
    log.info(
      { client: config.aiClient, key: config.aiKey, ledger: ai.budget.ledgerKind },
      'AI ready',
    )
    telegramClient = opts.telegramClient ?? createTelegramClient(config, secrets, scrubber)
    telegramStore = new TelegramStore(db)
    // Core's questions (#86): Telegram's buttons, and the hub's presses and Silas's rule changes
    // (#290), all through the one service.
    confirms = new ConfirmService({
      db,
      client: telegramClient,
      log,
      owner: async () => (await telegramStore.get()).chatId,
    })
    registerRuleChange(confirms, assistantStore, log)
    // An automation the owner asks Silas for (#293): the engine and `may`, read at call time.
    // Its question's Confirm and a plan's Save both end in the one apply step.
    const automationChanges: AutomationChanges = {
      engine: () => automations,
      mayFor: (name) => plugins.mayFor(name),
      clock: (at) => clockTime(at, timeZone(), new Date()),
      log,
    }
    registerAutomationChange(confirms, automationChanges)
    // Each nudge's message is a hidden alert (#145, ADR-0033), its presses answered by the engine.
    const nudgeDefs = nudgeAlerts(
      registry.plugins,
      new Set(registry.alerts.map((a) => a.name)),
      log,
      () => nudgeEngine,
    )
    alerts = new AlertService({
      defs: [...registry.alerts, ...nudgeDefs, ...CORE_ALERTS],
      hidden: nudgeDefs.map((d) => d.name),
      db,
      telegram: telegramStore,
      client: telegramClient,
      host: () => plugins,
      log,
      off: (id) => registry.offPlugin(id),
      timeZone,
      // Nothing answers them, so the next raise sends afresh.
      closeOnSend: [BACK_ALERT.name, AUTOMATION_ALERT.name, AUTOMATION_STOPPED.name],
      portalName: (id) => registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id,
      // What went joins the owner's conversation (#208); alerts go only to the owner's chat.
      noteSent: (chat, note) => assistant.noteSent('telegram', String(chat), note),
      bus,
    })
    // Silas and the portals propose into it (#148); only the doors approve.
    proposals = new ProposalService({
      store: new ProposalStore(db),
      log,
      timeZone,
      // The change line names an action by its label (#812), as an automation's summary does.
      actionLabel: (name) => registry.action(name)?.contract.label,
    })
    // The owner's findings (#505), their captures in core's own blob folder.
    findings = new FindingsStore({
      db,
      blobs: new BlobService({ dir: paths.blobs, log }).forCore(),
      log,
    })
    // Silas's desktop tools (#977) and the plan's picture of them: the layout store is made below
    // and read at call time.
    const desktop = desktopTools({
      store: () => layout,
      plugins: () => registry.plugins,
      widgets: opts.widgets ?? WIDGET_IDS,
      publish: (scene) => {
        publishScene(bus, scene, new Date())
      },
      log,
    })
    plugins = new PluginHost(registry, {
      bus,
      log,
      ai,
      profile: () => profile.get(),
      home: config.home,
      db: db.plugins,
      exports: new ExportService({
        folders: () => profile.exportFolders(),
        portalFolder: async (id) => (await readPortalFolders(db))[id] ?? null,
        log,
      }),
      secrets,
      blobs: new BlobService({ dir: paths.blobs, log }),
      loopback: new LoopbackService({ log, open: opts.openUrl ?? openInBrowser }),
      browser,
      alerts,
      proposals,
      // ctx.nudges (#525): the one engine, made below, read when a portal starts a nudge.
      nudges: () => nudgeEngine,
      extraActions: [
        new AssistantActions({
          store: assistantStore,
          assistant: () => assistant,
          proposals,
          desktop,
          // Silas reads back every portal's days (#1000); the summary is made below.
          days: {
            daily: () => daily,
            off: () =>
              new Map(
                compiled
                  .filter((p) => !registry.plugins.includes(p))
                  .map((p) => [p.manifest.id, p.manifest.name]),
              ),
            log,
          },
          ruleChanges: { confirms, log },
          nudgeStats: new NudgeStatsReader({ db, timeZone }),
          // Read and switched by asking Silas (#292); both are made below, read at call time.
          automations: {
            engine: () => automations,
            mayFor: (name) => plugins.mayFor(name),
            // What an automation may name (#291), as the hub's route reads it.
            catalog: () =>
              new CatalogService({
                registry,
                statuses: () => assistant.portals.all(),
                mayFor: (name) => plugins.mayFor(name),
                engine: automations,
              }).catalog(),
            changes: { confirms, deps: automationChanges },
          },
          // Reads only (#671): the tools file a proposal and never reach the masters' writes.
          lightRules: {
            plugins: () => registry.plugins,
            quietHours: async () => (await nudgeSettings.get()).quietHours,
            // Read at call time, after `lightKinds` below exists.
            lights: () => lightKinds(),
            lock: lockState,
            nudges: () =>
              nudgeViews({
                db,
                plugins: () => registry.plugins,
                masters: {
                  refresh: () => masters.refresh(),
                  values: (id) => masters.values(id),
                },
                timeZone,
              }),
            pending: () => proposals.pending(),
          },
        }),
        // The owner's lock-rule actions from a portal's window (ADR-0037 decision 2).
        new NudgeOwnerActions({
          plugins: () => registry.plugins,
          masters: {
            update: (plugin, patch) => masters.update(plugin, patch),
            clearLight: (light) => masters.clearLight(light),
            setBack: (light, minutes) => masters.setBack(light, minutes),
          },
          quietHours: async () => (await nudgeSettings.get()).quietHours,
          // Read at call time, after `lightKinds` below exists: the same read the approval makes.
          lights: () => lightKinds(),
          lock: lockState,
          log,
        }),
      ],
      audit,
      // Read afresh for each call, like the assistant does per message (ADR-0025).
      // Core's action a portal names (ADR-0037) reads it from that portal's master.
      ownerMay: async (action, portal) => {
        await masters.refresh()
        return masters.values(portal ?? ownerOf(action)).may[action]
      },
      // A portal's own wants (#683), read afresh like `may`, so the hub's change shows next call.
      ownerWants: async (portal) => {
        await masters.refresh()
        const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
        return wantsOf(master, masters.values(portal))
      },
    })
    daily = new DailySummary({ db, host: plugins, log, timeZone, bus })
    // Automations (#109): defaults upserted and events followed once delivery starts, below.
    automations = new AutomationEngine({
      db,
      registry,
      host: plugins,
      // A `nudge` action (#525) goes to the one nudge engine, made below.
      nudges: () => nudgeEngine,
      alerts,
      bus,
      profile: () => profile.get(),
      log,
    })
    // Nudges (#145): every lock and every nudge ships off; the job moves the switched-on ones.
    nudgeEngine = new NudgeEngine({
      db,
      plugins: () => registry.plugins,
      host: plugins,
      alerts,
      defs: nudgeDefs,
      bus,
      masters,
      settings: nudgeSettings,
      timeZone,
      log,
    })
    // A read of the portal the lock step calls (`hue.rooms`, `hue.lights` by default), with no AI:
    // only a read, never one the owner set to Never; null when it can't be read (a portal off).
    const lightsRead = async (what: 'rooms' | 'lights') => {
      const name = `${ownerOf((await nudgeSettings.get()).lockAction)}.${what}`
      const read = plugins.action(name)
      if (read === undefined || read.contract.mutates) return null
      if ((await plugins.mayFor(name)) === 'never') return null
      const out = await plugins.call(name, {}, { via: 'automation' })
      if (!out.ok) return null
      const { choices } = out.output as {
        choices?: { id: string; kind?: unknown; label?: unknown; room?: unknown }[]
      }
      return Array.isArray(choices) ? choices : null
    }
    // Its lights (`hue.lights`), each with what it can show (ADR-0037 decision 8), the same way,
    // with its name and room for Silas's light-rule tools (#671).
    const lightKinds = async (): Promise<ListedLight[] | null> => {
      const choices = await lightsRead('lights')
      return (
        choices?.flatMap((c) =>
          typeof c.kind === 'string'
            ? [
                {
                  id: c.id,
                  kind: c.kind,
                  label: typeof c.label === 'string' ? c.label : '',
                  room: typeof c.room === 'string' ? c.room : null,
                },
              ]
            : [],
        ) ?? null
      )
    }
    // The proposals inbox (#148): each kind's applier runs only on the owner's Approve.
    proposals.register('rule', ruleKind(assistantStore))
    proposals.register(
      'automation',
      automationKind({ engine: automations, mayFor: (a) => plugins.mayFor(a) }),
    )
    proposals.register(
      'nudge',
      nudgeKind({
        plugins: () => registry.plugins,
        masters,
        quietHours: async () => (await nudgeSettings.get()).quietHours,
        // The rooms of the portal the lock step calls (`hue.rooms` by default), read with no AI:
        // only a read, and never one the owner set to Never.
        rooms: async () => {
          const choices = await lightsRead('rooms')
          return choices?.map((c) => c.id) ?? null
        },
        lights: () => lightKinds(),
        lock: lockState,
        lockMay: async () => {
          const action = (await nudgeSettings.get()).lockAction
          const owner = ownerOf(action)
          const portal = registry.plugins.find((p) => p.manifest.id === owner)?.manifest.name
          return { action, portal: portal ?? owner, may: await plugins.mayFor(action) }
        },
      }),
    )
    // The quiet check's question (#513): its own buttons; Pause it switches a master's nudges off.
    proposals.register('checkin', checkinKind({ plugins: () => registry.plugins, masters }))
    await proposals.sweep()
    // After repeated approvals, Silas asks to do it without asking (#515): the never-list reads
    // the running portals, the owner's values and what Silas may do now.
    const checks: TrustChecks = {
      action: (name) => plugins.action(name),
      plugin: (id) => registry.plugins.find((p) => p.manifest.id === id),
      values: (id) => masters.values(id),
      may: (name) => assistant.may(name),
    }
    proposals.register('may', mayKind({ checks, masters }))
    const inbox = proposals
    const trust = new MayTrust({
      db,
      log,
      checks,
      propose: (input) => inbox.propose(input, 'core'),
    })
    // The chats' open plans (ADR-0049, ADR-0050): held by a plan turn, changed by talking, run on
    // the owner's Save. One engine for the desktop prompt's chat and each Telegram chat. Made
    // before the assistant, which adds to them; its own calls back reach the assistant later.
    plans = new Plans({
      db,
      host: plugins,
      may: (action) => assistant.may(action),
      portalName: (id) =>
        id === ASSISTANT_PLUGIN
          ? assistantStore.get().name
          : (registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id),
      log,
      trust,
      noted: (chat, what, lines) =>
        assistant.notePlan(chat.channel as Channel, chat.chat, what, lines),
      ...desktopPlanHooks(desktop),
      // A portal's own line for a held call (#992), so an input that is only an id can be read.
      describe: (action, input) => plugins.describe(action, input),
      // A rule's change and an automation's are applied by the Save itself (#1054, #293).
      own: ownOf(
        rulePlanHooks(RULES_ACTION, assistantStore, log),
        automationPlanHooks(AUTOMATIONS_ACTION, automationChanges),
      ),
    })
    assistant = new Assistant({
      store: assistantStore,
      masters,
      daily,
      memory: new ChatMemory(db),
      plans,
      bus,
      host: plugins,
      ai,
      log,
      profile: () => profile.get(),
    })
    // Once, for the bot and the command bar (#504), so a home with no bot still has the bar.
    commands = new PluginCommands(plugins, log)
    telegram = createTelegram({
      config,
      db,
      secrets,
      scrubber,
      assistant,
      log,
      host: plugins,
      commands,
      client: telegramClient,
      store: telegramStore,
      alerts,
      daily,
      proposals,
      confirms,
      automations: { door: automations, timeZone },
      findings,
      bus,
      trust,
      plans,
    })

    const own = [
      ...coreJobs({
        db,
        paths,
        key: masterKey,
        log,
        daily,
        audit,
        automations,
        logs,
        proposals,
        nudges: nudgeEngine,
        trust,
        // One question for a portal gone quiet (#513), off until the owner switches it on.
        quiet: new QuietCheck({
          db,
          host: plugins,
          log,
          timeZone,
          switch: new QuietSwitch(db),
          file: (input) => proposals.propose(input, 'core'),
        }),
      }),
      aliveJob({ db, plugins: pluginIds }),
      alertsJob(alerts),
    ]
    for (const job of [...own, ...plugins.jobs()]) await scheduler.add(job)
  } catch (err) {
    db.close()
    throw err
  }
  log.info(
    {
      plugins: pluginIds,
      off: compiled.map((p) => p.manifest.id).filter((id) => !pluginIds.includes(id)),
      actions: registry.actions.length,
      jobs: registry.jobs.length,
    },
    'plugins loaded',
  )
  // Listeners get other portals' events after emit returns (ADR-0026, #156). A `listens` target
  // that doesn't run here is logged once; core still starts.
  const delivery = new Delivery({
    bus,
    log,
    retained: (topic) => registry.event(topic)?.retain ?? false,
  })
  for (const listener of plugins.listeners()) delivery.subscribe(listener)
  nudgeEngine.start()
  // A failure here leaves automations stopped (none run, the safe side); core still starts.
  await automations.start(delivery).catch((err: unknown) => {
    log.error({ error: err instanceof Error ? err.name : typeof err }, "automations didn't start")
  })
  const known = listensTargets(compiled)
  for (const { plugin, topic, problem } of listensTargets(registry.plugins)) {
    if (problem === 'alias') continue // resolved; `pnpm check` warns about it
    const unknown = known.some((t) => t.topic === topic && t.problem === 'unknown')
    log.warn(
      { plugin, topic },
      unknown ? 'listens to an unknown event' : 'listens to an off portal',
    )
  }
  // A `uses` target that doesn't run here is logged once; a call to it answers `portal_off`.
  const knownUses = usesTargets(compiled)
  for (const { plugin, action, problem } of usesTargets(registry.plugins)) {
    if (problem === 'alias') continue // resolved; `pnpm check` warns about it
    const unknown = knownUses.some((t) => t.action === action && t.problem === 'unknown')
    log.warn({ plugin, action }, unknown ? 'uses an unknown action' : 'uses an off portal')
  }

  let port = 0
  const startedAt = Date.now()
  const layout = new LayoutStore(db)
  // Dev homes only (config refuses the variable on the real one): listings, never plugins (#395).
  const stands = standIns(
    config.syntheticPortals,
    new Set(pluginIds),
    new Set(compiled.map((p) => p.manifest.id)),
  )
  const standInIds = stands.map((s) => s.id)
  if (stands.length > 0) log.info({ count: stands.length }, 'synthetic stand-in portals listed')
  else if (config.syntheticPortals > 0) {
    log.warn(
      {},
      'SILAS_SYNTHETIC_PORTALS needs the example portal on (SILAS_DEV_PLUGINS=1): none listed',
    )
  }
  // This start's proof key (core-file.ts): the browser link's host checks it before its token.
  const proofKey = randomBytes(32).toString('base64url')
  const app = createApp({
    log,
    tokens,
    host: plugins,
    widgets: opts.widgets ?? WIDGET_IDS,
    standIns: stands,
    bus,
    scheduler,
    budget: ai.budget,
    caps: new CapsStore(db),
    profile,
    layout,
    assistant,
    commands,
    plans,
    telegram,
    alerts,
    masters,
    nudges: { settings: nudgeSettings, db, timeZone: () => profile.timeZone() },
    daily,
    audit,
    automations,
    proposals,
    quiet: new QuietSwitch(db),
    confirms,
    findings,
    switches,
    allowedOrigins: config.allowedOrigins,
    port: () => port,
    startedAt,
    build: opts.build ?? BUILD,
    uiKey: config.bootstrapToken,
    browser: { service: browserService, source: browser, link, launcher },
    proofKey,
  })
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_SOCKET_MESSAGE_BYTES,
    // Echo only our protocol back, never the "bearer.<token>" one.
    handleProtocols: (offered) =>
      offered.has(EVENTS_PROTOCOL)
        ? EVENTS_PROTOCOL
        : offered.has(BROWSER_PROTOCOL)
          ? BROWSER_PROTOCOL
          : false,
  })
  const server = await listen(app.fetch, config.port, wss).catch((err: unknown) => {
    db.close()
    throw err
  })
  port = (server.address() as AddressInfo).port
  // The server is up, so this start counts: note the build it runs.
  const build = await recordBuildStart(db, opts.build ?? BUILD, log)
  log.info({ build }, 'build')
  // How long core was down: the last record before this start writes its own (#195).
  const now = new Date()
  const previousAlive = await readAlive(db).catch(() => null)
  const alive = () => writeAlive(db, { at: new Date().toISOString(), plugins: pluginIds })
  await alive().catch((err: unknown) => {
    log.warn({ err }, "couldn't note that core is alive")
  })
  scheduler.start()
  await telegram.start()
  // Not awaited: the line waits for the poller, and the start never waits for the line.
  const backStop = new AbortController()
  const back = sayBack({
    name: assistantName,
    build,
    previous: previousAlive,
    plugins: pluginIds,
    now,
    alerts: alerts.forOwner('core'),
    telegram,
    store: telegramStore,
    log,
    signal: backStop.signal,
    ...(opts.backSettleMs === undefined ? {} : { settleMs: opts.backSettleMs, tickMs: 10 }),
  })
  // The bot's profile and menu follow the portals (#203): set once the poller is up, and only
  // what changed since core last set it. Not awaited either.
  const menu = syncMenu({
    client: telegramClient,
    store: telegramStore,
    bot: { key: config.telegramKey, client: config.telegramClient },
    name: assistant.store.updatedAt === null ? null : assistant.store.get().name,
    plugins: registry.plugins,
    dev: config.devPlugins || (opts.build ?? BUILD).id === DEV_BUILD.id,
    telegram,
    log,
    signal: backStop.signal,
    ...(opts.backSettleMs === undefined ? {} : { settleMs: opts.backSettleMs, tickMs: 10 }),
  })

  await writeCoreFile(paths.coreFile, {
    port,
    pid: process.pid,
    apiVersion: API_VERSION,
    version: APP_VERSION,
    startedAt: new Date(startedAt).toISOString(),
    proofKey,
  })
  log.info({ port, version: APP_VERSION, apiVersion: API_VERSION }, 'core listening')

  // A switch changed while core runs (the hub, the CLI): restart, so every door and the shell's
  // widget windows follow it.
  const unwatch = watchSwitches({
    switches,
    running: new Set(pluginIds),
    everyMs: opts.switchWatch?.everyMs ?? 1_000,
    settleMs: opts.switchWatch?.settleMs ?? config.switchSettleMs,
    log,
    onChange: () => {
      log.info({}, 'portals switched on or off: core restarts to apply them')
      opts.onRestart?.('portals switched')
    },
  })
  // The desktop scene (#387, ADR-0030): its settings go out as retained state. No change to them
  // restarts core: the scene is the only mode (ADR-0039).
  // A link made or undone by the CLI while core runs: restart, so the token registry knows it.
  const unwatchLink = watchBrowserLink({
    read: async () =>
      (await db.orm.select({ id: tokenRows.id, scopes: tokenRows.scopes }).from(tokenRows))
        .filter((t) => t.scopes.includes(BROWSER))
        .map((t) => t.id),
    known: () =>
      tokens
        .list()
        .filter((t) => t.scopes.includes(BROWSER))
        .map((t) => t.id),
    everyMs: Math.max(2_000, opts.switchWatch?.everyMs ?? 2_000),
    log,
    onChange: () => {
      log.info({}, 'browser link changed: core restarts to apply it')
      opts.onRestart?.('browser link changed')
    },
  })
  const unwatchScene = watchScene({
    store: layout,
    bus,
    portals: () => [...scenePortals(registry.plugins, opts.widgets ?? WIDGET_IDS), ...standInIds],
    everyMs: opts.switchWatch?.everyMs ?? 1_000,
    now: () => new Date(),
    log,
  })

  // Portal services (ADR-0034), once core is up: only for a running portal the home's own switch
  // turned on. Not awaited: a slow or failing start never holds core up, and one that throws
  // leaves its portal failing.
  const servicesStarted = plugins.startServices(switchedOn)

  let stopping: Promise<void> | undefined
  const stop = (reason: string): Promise<void> => {
    stopping ??= (async () => {
      log.info({ reason }, 'core stopping')
      unwatch()
      unwatchLink()
      unwatchScene()
      automations.stop()
      // A clean stop ends no nudge and no lock: the rows stay and the next start picks them up.
      nudgeEngine.stop()
      delivery.stop()
      backStop.abort()
      // The services stop alongside Telegram and the jobs, two seconds at most, and are awaited
      // before the database closes, so their last state write lands (ADR-0034).
      const servicesStopped = plugins.stopServices()
      // Telegram's stop lets a running answer finish (3 s at most, #202), and the jobs wind down,
      // while the back line gets its time: together well inside the shell's 5 seconds.
      const telegramStopped = telegram.stop()
      const jobsStopped = scheduler.stop(3_000)
      // A send stuck inside Telegram must not hold the quit up: two seconds at most.
      let backTimer: NodeJS.Timeout | undefined
      await Promise.race([
        Promise.all([back, menu]),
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
      plugins.stop()
      await closeSockets(wss)
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
      await servicesStopped
      db.close()
      await removeCoreFile(paths.coreFile, process.pid)
      homeLock.release()
      await flushLogger(log)
    })()
    return stopping
  }
  return {
    port,
    paths,
    log,
    db,
    secrets,
    tokens,
    plugins,
    bus,
    scheduler,
    ai,
    profile,
    assistant,
    telegram,
    alerts,
    proposals,
    switches,
    build,
    back,
    menu,
    servicesStarted,
    stop,
  }
}

function listen(
  fetch: Parameters<typeof serve>[0]['fetch'],
  port: number,
  wss: WebSocketServer,
): Promise<ServerType> {
  // ws types `options.noServer` as `boolean | undefined`, which exactOptionalPropertyTypes treats
  // as different from node-server's `noServer?: boolean`; at runtime they are the same thing.
  const websocket = { server: wss as WebSocketServerLike }
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, hostname: '127.0.0.1', port, websocket }, () => {
      server.off('error', reject)
      resolve(server)
    })
    server.once('error', reject)
  })
}

/** Asks every event socket to close, then cuts off any still open after a second. */
async function closeSockets(wss: WebSocketServer): Promise<void> {
  const open = [...wss.clients]
  for (const ws of open) ws.close(1001, 'core stopping')
  let timer: NodeJS.Timeout | undefined
  await Promise.race([
    Promise.all(open.map((ws) => new Promise((resolve) => ws.once('close', resolve)))),
    new Promise((resolve) => {
      timer = setTimeout(resolve, 1_000)
    }),
  ])
  clearTimeout(timer)
  for (const ws of wss.clients) ws.terminate()
}
