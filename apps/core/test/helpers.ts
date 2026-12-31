import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { ownerOf, type May, type OwnerProfile, type PluginDef } from '@silas/sdk'
import type { Hono } from 'hono'
import { pino } from 'pino'
import examplePlugin from '../../../plugins/example/server/index.ts'
import { Budget, type Caps } from '../src/ai/budget.ts'
import { CapsStore } from '../src/ai/caps.ts'
import { FakeAiClient, type FakeResponder } from '../src/ai/fake-client.ts'
import { SqliteLedger, type Ledger, type Spend, type UsageEntry } from '../src/ai/ledger.ts'
import { AiService } from '../src/ai/service.ts'
import { FakeTranscriber } from '../src/ai/fake-transcribe.ts'
import { VoiceStore } from '../src/ai/transcribe.ts'
import { AlertService } from '../src/alerts/service.ts'
import { NudgeEngine, nudgeAlerts } from '../src/nudges/engine.ts'
import { LockPauseSwitch } from '../src/nudges/pause.ts'
import { NudgeSettingsStore } from '../src/nudges/settings.ts'
import { AssistantActions } from '../src/assistant/actions.ts'
import { desktopPlanHooks, desktopTools } from '../src/assistant/desktop.ts'
import {
  automationPlanHooks,
  isChoicesAction,
  readChoices,
  registerAutomationChange,
  type AutomationChanges,
} from '../src/assistant/automation-change.ts'
import { listKept, portalLists, type PortalLists } from '../src/assistant/catalog-read.ts'
import { ASSISTANT_PLUGIN, AUTOMATIONS_ACTION, RULES_ACTION } from '../src/assistant/prompt.ts'
import { CatalogService, type Catalog } from '../src/catalog/service.ts'
import { ownOf, Plans } from '../src/confirm/plan.ts'
import { Assistant, type Channel } from '../src/assistant/assistant.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { Consent } from '../src/consent/consent.ts'
import { ConsentStore } from '../src/consent/store.ts'
import { DailySummary } from '../src/daily/summary.ts'
import { memoryClassDefault } from '../src/data-catalog/read.ts'
import { AssistantStore } from '../src/assistant/store.ts'
import { MasterStore, wantsOf } from '../src/masters/masters.ts'
import { ProfileStore } from '../src/profile/store.ts'
import { clockTime, dayKey } from '../src/time.ts'
import { publishScene } from '../src/layout/scene.ts'
import { LayoutStore } from '../src/layout/store.ts'
import { ADMIN } from '../src/auth/scopes.ts'
import { TokenRegistry } from '../src/auth/tokens.ts'
import { APP_ORIGINS, type Config } from '../src/config.ts'
import { readCoreFile, type CoreFile } from '../src/core-file.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { Delivery } from '../src/events/delivery.ts'
import {
  AUTOMATION_ALERT,
  AUTOMATION_STOPPED,
  AutomationEngine,
} from '../src/automations/engine.ts'
import { createApp, type AppDeps } from '../src/http/app.ts'
import { PairingCodes, screensThrottle, type ScreensThrottles } from '../src/auth/pairing.ts'
import { QuietSwitch } from '../src/coach/quiet.ts'
import { BriefMark, WeeklyBrief } from '../src/coach/brief.ts'
import { DESKTOP_CHAT } from '../src/assistant/actions.ts'
import { Notices } from '../src/notices/service.ts'
import { memoryOn } from '../src/masters/masters.ts'
import { portalMemory } from '../src/memory/portal.ts'
import { MemoryStore } from '../src/memory/store.ts'
import {
  automationKind,
  checkinKind,
  goalKind,
  memoryKind,
  reminderKind,
  ruleKind,
} from '../src/proposals/appliers.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { registerRuleChange, rulePlanHooks } from '../src/assistant/rule-change.ts'
import { registerMemoryForget } from '../src/assistant/memory-forget.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { ProposalStore } from '../src/proposals/store.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import type { Logger } from '../src/log.ts'
import { CallAudit } from '../src/plugins/audit.ts'
import { BlobService } from '../src/plugins/blobs.ts'
import { FindingsStore } from '../src/findings/store.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { PortalSwitches } from '../src/plugins/switches.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { Timeline } from '../src/timeline/timeline.ts'
import { SecretStore } from '../src/secrets/store.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import type { TelegramService } from '../src/telegram/service.ts'
import { createTelegram } from '../src/telegram/setup.ts'
import type { StandIn } from '../src/plugins/stand-ins.ts'
import { TelegramStore } from '../src/telegram/store.ts'

export { examplePlugin }

/** A fresh data home under the OS temp folder; never the real one. */
export async function tempHome(): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'wb-core-test-'))
  return { home, cleanup: () => rm(home, { recursive: true, force: true }) }
}

/** How much longer a core may take to start on CI's busy runners (docs/ci-runners.md). */
const CI_SLOWER = process.env.CI === undefined ? 1 : 3

/**
 * Polls for core.json, which a started core writes; `detail` adds to the timeout error. On CI the
 * wait is three times `timeoutMs`.
 */
export async function waitForCoreFile(
  path: string,
  timeoutMs: number,
  detail: () => string = () => '',
): Promise<CoreFile> {
  const deadline = Date.now() + timeoutMs * CI_SLOWER
  for (;;) {
    const info = await readCoreFile(path)
    if (info) return info
    if (Date.now() > deadline) throw new Error(`core.json never appeared${detail()}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

export function testConfig(home: string, overrides: Partial<Config> = {}): Config {
  return {
    home,
    localAppData: null,
    port: 0,
    logLevel: 'warn',
    logRetentionDays: 14,
    lifeline: 'none',
    allowedOrigins: APP_ORIGINS,
    keyProvider: 'file',
    bootstrapToken: null,
    devPlugins: false,
    aiClient: 'fake',
    aiKey: 'dev',
    // Tests never reach Telegram, and never with the real bot.
    telegramClient: 'fake',
    devOverrides: [],
    realHome: false,
    telegramKey: 'dev',
    switchSettleMs: 3_000,
    syntheticPortals: 0,
    screens: null,
    ...overrides,
  }
}

export const silentLogger = (): Logger => pino({ level: 'silent' })

/** A ledger in memory, with spend summed in UTC like the others. */
export class MemoryLedger implements Ledger {
  readonly kind = 'core'
  readonly entries: UsageEntry[] = []

  spend(now: Date, timeZone: string): Promise<Spend> {
    const today = dayKey(now, timeZone)
    const s: Spend = { today: 0, month: 0, total: 0, calls: 0, todayCalls: 0, todayBySource: {} }
    for (const e of this.entries) {
      const day = dayKey(e.at, timeZone)
      s.total += e.usd
      s.calls++
      if (day.slice(0, 7) === today.slice(0, 7)) s.month += e.usd
      if (day === today) {
        s.today += e.usd
        s.todayCalls++
        s.todayBySource[e.source] = (s.todayBySource[e.source] ?? 0) + e.usd
      }
    }
    return Promise.resolve(s)
  }

  record(entry: UsageEntry): Promise<void> {
    this.entries.push(entry)
    return Promise.resolve()
  }
}

/** A synthetic owner in UTC, for tests. */
export const testProfile = (overrides: Partial<OwnerProfile> = {}): OwnerProfile => ({
  name: 'Sam',
  timeZone: 'UTC',
  units: { weight: 'kg', length: 'cm', temperature: 'c' },
  aboutMe: 'Likes short answers.',
  exportFolders: null,
  location: null,
  ...overrides,
})

/** The AI service over the fake client and a memory ledger, in UTC. */
export function fakeAi(
  opts: {
    respond?: FakeResponder
    ledger?: Ledger
    caps?: Caps
    now?: () => Date
    owner?: () => OwnerProfile
  } = {},
) {
  const log = silentLogger()
  const ledger = opts.ledger ?? new MemoryLedger()
  const fake = new FakeAiClient(opts.respond)
  const budget = new Budget({
    ledger,
    log,
    timeZone: () => 'UTC',
    ...(opts.caps === undefined ? {} : { caps: opts.caps }),
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const ai = new AiService({
    client: fake,
    budget,
    log,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    ...(opts.owner === undefined ? {} : { owner: opts.owner }),
  })
  return { ai, fake, budget, ledger }
}

/** A random token of the shell's bootstrap kind. */
export const randomToken = (): string => randomBytes(32).toString('base64url')

export const TEST_PORT = 45678
export const TEST_HOST = `127.0.0.1:${String(TEST_PORT)}`

export interface TestApp {
  app: Hono
  db: Db
  tokens: TokenRegistry
  host: PluginHost
  /** Core's secret store, which plugins see through ctx.secrets. */
  secrets: SecretStore
  bus: EventBus
  scheduler: Scheduler
  ai: AiService
  fakeAi: FakeAiClient
  /** The transcriber voice notes reach once a test turns them on with `voice` (#212). */
  fakeVoice: FakeTranscriber
  voice: VoiceStore
  /** Saved with the time zone set to UTC. */
  profile: ProfileStore
  layout: LayoutStore
  assistant: Assistant
  /** The daily summary (#108), in the profile's time zone (UTC). */
  daily: DailySummary
  /** The shared timeline (#105): what each portal's ctx.timeline writes, and core's reads. */
  timeline: Timeline
  telegram: TelegramService
  telegramStore: TelegramStore
  alerts: AlertService
  /** The automations engine and its delivery, when the test asked for them (#109). */
  automations?: AutomationEngine
  /** The nudge engine (#145), when the test asked for it: no job ticks it, the test does. */
  nudges?: NudgeEngine
  nudgeSettings?: NudgeSettingsStore
  masters: MasterStore
  delivery?: Delivery
  /** Core's questions (#86, #290), on the test's clock. */
  confirms: ConfirmService
  /** The desktop prompt's plans (#975), on the test's clock. */
  plans: Plans
  /** What an automation asked for in a chat reads and is checked with (#293, #1351). */
  automationChanges: AutomationChanges
  /** The owner's findings (#505), their captures under `blobsDir` (a fresh temp path otherwise). */
  findings: FindingsStore
  /** The proposals inbox (#148) on the test's clock: rules always, automations with the engine. */
  proposals: ProposalService
  /** What Silas notices (ADR-0095) and his weekly report (#147), on the test's clock. */
  notices: Notices
  brief: WeeklyBrief
  /** Silas's memory (#151) on the test's clock, scrubbing with the secret store's scrubber. */
  memory: MemoryStore
  /** The owner's consent by class (#112), at its defaults until a test changes a cell. */
  consent: Consent
  /** The Telegram fake every test app talks to; its mode is off until a test switches it on. */
  fakeTelegram: FakeTelegramClient
  /** An admin token, like the shell's bootstrap token. */
  admin: string
  /** Pairing codes (#75), on the test's clock. */
  pairing: PairingCodes
  /** The screens listener's app (#75), when the test asked for it, with its own request helper. */
  screens?: { app: Hono; call: TestApp['call']; throttles: ScreensThrottles }
  /** Request helper: JSON body, Host set, optional bearer token. */
  call: (
    method: string,
    path: string,
    opts?: { token?: string; body?: unknown; headers?: Record<string, string>; host?: string },
  ) => Promise<Response>
}

/**
 * The real HTTP app over an in-memory database, without a server (so no WebSockets). Plugins
 * default to the example plugin; the scheduler is not started.
 */
export async function testApp(
  opts: {
    extraOrigins?: readonly string[]
    plugins?: readonly PluginDef[]
    /** Compiled in but switched off in this home (#201): known, never run. */
    off?: readonly PluginDef[]
    /** How the fake Claude answers. */
    respond?: FakeResponder
    /** The alerts' clock; the real one by default. */
    now?: () => Date
    /** Starts the automations engine (#109), whose clock is `now` too. */
    automations?: boolean
    /** Wires the nudge engine (#145) and its hidden alerts; its clock and the plugins' are `now`. */
    nudges?: boolean
    /** Offers Silas the lock rules' pause (ADR-0097), as core wires it; with `nudges`. */
    lockPause?: boolean
    /** Where core logs; silent by default. */
    log?: Logger
    /** The plugins with a widget; the example plugin's alone by default. */
    widgets?: ReadonlySet<string>
    /** Synthetic stand-ins of the example (#395). */
    standIns?: readonly StandIn[]
    /** Where plugins keep their blobs (ctx.blobs); without it, a plugin that asks gets an error. */
    blobsDir?: string
    /** Also the screens listener's app (#75), for this private name; its clock is `now`. */
    screens?: { host: string }
  } = {},
): Promise<TestApp> {
  const log = opts.log ?? silentLogger()
  const scrubber = new Scrubber()
  const db = openDatabase(':memory:')
  const registry = new PluginRegistry(opts.plugins ?? [examplePlugin], opts.off)
  await migrate(db.sqlite, [CORE_MIGRATIONS, ...registry.migrationSources()])
  const tokens = await TokenRegistry.open(db, scrubber, opts.now)
  const admin = randomToken()
  tokens.addEphemeral(admin, 'shell', [ADMIN])
  // An automations test's events carry its clock, so a latest value's age follows it.
  const bus = new EventBus(log, opts.automations === true ? opts.now : undefined)
  const profile = await ProfileStore.open(db, log)
  await profile.update({ timeZone: 'UTC' })
  const timeZone = () => profile.timeZone()
  // The owner's consent by class (#112), as core reads it when it starts: the defaults here.
  const consent = new Consent({
    store: await ConsentStore.open(db),
    plugins: () => registry.plugins,
    log,
  })
  const fakeAi = new FakeAiClient(opts.respond)
  const caps = new CapsStore(db)
  const budget = new Budget({ ledger: new SqliteLedger(db), log, timeZone, caps: () => caps.get() })
  // Voice notes (#212): off until a test turns them on; the fake transcriber answers.
  const fakeVoice = new FakeTranscriber()
  const voice = new VoiceStore(db)
  const ai = new AiService({
    client: fakeAi,
    budget,
    log,
    owner: () => profile.get(),
    voice: { settings: () => voice.get(), transcriber: () => fakeVoice },
    consent,
  })
  const assistantStore = await AssistantStore.open(db, log, () => dayKey(new Date(), 'UTC'))
  const fakeTelegram = new FakeTelegramClient()
  const telegramStore = new TelegramStore(db)
  // Core's questions, shared by Telegram, the hub and Silas's rule changes (#290).
  const confirms = new ConfirmService({
    db,
    client: fakeTelegram,
    log,
    owner: async () => (await telegramStore.get()).chatId,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  registerRuleChange(confirms, assistantStore, log)
  // An automation asked for in a chat (#293), wired as core wires it.
  const automationChanges: AutomationChanges = {
    engine: () => automations,
    mayFor: (name): Promise<May> => host.mayFor(name),
    clock: (at) => clockTime(at, timeZone(), (opts.now ?? (() => new Date()))()),
    log,
    choices: (action) => readChoices(host, action),
    portalName: (id) => registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id,
  }
  registerAutomationChange(confirms, automationChanges)
  let nudges: NudgeEngine | undefined
  let lockPause: LockPauseSwitch | undefined
  const nudgeDefs =
    opts.nudges === true
      ? nudgeAlerts(
          registry.plugins,
          new Set(registry.alerts.map((a) => a.name)),
          log,
          () => nudges,
        )
      : []
  const alerts: AlertService = new AlertService({
    defs: [
      ...registry.alerts,
      ...nudgeDefs,
      ...(opts.automations === true ? [AUTOMATION_ALERT, AUTOMATION_STOPPED] : []),
    ],
    hidden: nudgeDefs.map((d) => d.name),
    ...(opts.automations === true
      ? { closeOnSend: [AUTOMATION_ALERT.name, AUTOMATION_STOPPED.name] }
      : {}),
    db,
    telegram: telegramStore,
    client: fakeTelegram,
    host: () => host,
    log,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    noteSent: (chat, note) => assistant.noteSent('telegram', String(chat), note),
    bus,
    consent,
  })
  const secrets = await SecretStore.open(db, randomBytes(32), scrubber)
  const masters = await MasterStore.open(db)
  const proposals = new ProposalService({
    store: new ProposalStore(db),
    log,
    timeZone,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    actionLabel: (name) => registry.action(name)?.contract.label,
  })
  // Silas's memory (#151), as core builds it.
  const memory = new MemoryStore({
    db,
    log,
    secrets: scrubber,
    portals: () => registry.plugins.map((p) => p.manifest.id),
    classOf: (portal) => memoryClassDefault(registry.plugins, portal),
    policy: consent.memoryPolicy,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  // Forgetting a fact through Silas waits for the owner's Confirm (#152), as core wires it.
  registerMemoryForget(confirms, memory, log)
  // Silas's desktop tools (#977), as core builds them; the layout store is made below.
  const desktop = desktopTools({
    store: () => layout,
    plugins: () => registry.plugins,
    widgets: opts.widgets ?? new Set(['example']),
    publish: (scene) => {
      publishScene(bus, scene, new Date())
    },
    log,
  })
  // Portals' and automations' calls audited as in core (#157), and the owner's OK (ADR-0082).
  const audit = new CallAudit(db)
  // The shared timeline (#105), as core wires it: each portal's ctx.timeline, core's reads across.
  const timeline = new Timeline({
    db,
    log,
    plugins: () => registry.plugins,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  // What Silas notices (ADR-0095), as core wires it: its parts are read at call time.
  const notices: Notices = new Notices({
    db,
    timeline: () => timeline,
    host: (): PluginHost => host,
    masters,
    plugins: () => registry.plugins,
    daily: (): DailySummary => daily,
    timeZone,
    log,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const host = new PluginHost(registry, {
    bus,
    log,
    ai,
    profile: () => profile.get(),
    db: db.plugins,
    secrets,
    alerts,
    proposals,
    audit,
    timeline,
    // An automation's OK (ADR-0082), read from the engine at each call, as core wires it.
    automationOk: async (id, run) =>
      automations === undefined ? false : await automations.okHolds(id, run),
    // ctx.memory (#151): a portal's own facts while its memory is on, read afresh as core does.
    memory: (portal) =>
      portalMemory(
        {
          store: memory,
          learns: async (id) => {
            await masters.refresh()
            const master = registry.plugins.find((p) => p.manifest.id === id)?.manifest.master
            return memoryOn(master, masters.values(id))
          },
        },
        portal,
      ),
    ...(opts.nudges === true ? { nudges: () => nudges } : {}),
    ...(opts.blobsDir === undefined ? {} : { blobs: new BlobService({ dir: opts.blobsDir, log }) }),
    extraActions: [
      new AssistantActions({
        store: assistantStore,
        assistant: () => assistant,
        proposals,
        desktop,
        // Silas reads back the days (#1000), as core wires it; `off` names what is switched off.
        days: {
          daily: (): DailySummary => daily,
          off: () => new Map((opts.off ?? []).map((p) => [p.manifest.id, p.manifest.name])),
          log,
        },
        noticed: { notices, log },
        // The pause of the lock rules (ADR-0097): the switch is made below, with the engine.
        ...(opts.lockPause === true
          ? {
              lightRules: {
                plugins: () => registry.plugins,
                lights: () => Promise.resolve(null),
                lock: () => Promise.resolve({ action: 'example.fakeLock', why: null }),
                nudges: () => Promise.resolve([]),
                pending: () => proposals.pending(),
                pause: {
                  get: () => lockPause?.get() ?? Promise.reject(new Error('no pause')),
                  set: (paused: boolean) =>
                    lockPause?.set(paused) ?? Promise.reject(new Error('no pause')),
                },
              },
            }
          : {}),
        ruleChanges: { confirms, log },
        // Silas's memory tool (#152), as core wires it.
        memory: { store: memory, confirms, log },
        // Silas's query tools over the shared timeline (#107), as core wires them.
        timeline: {
          timeline: () => timeline,
          today: () => dayKey((opts.now ?? (() => new Date()))(), timeZone()),
          consent,
          log,
        },
        // Read at call time: the engine is made below, when the test asks for it (#292).
        automations: {
          engine: () => automations,
          mayFor: (name): Promise<May> => host.mayFor(name),
          catalog: (): Promise<Catalog> => {
            if (automations === undefined) throw new Error('no automations in this test app')
            return new CatalogService({
              registry,
              statuses: () => assistant.portals.all(),
              mayFor: (name): Promise<May> => host.mayFor(name),
              engine: automations,
            }).catalog()
          },
          // A portal's lists (#1352), as core wires them.
          lists: (catalog: Catalog, portal: string): Promise<PortalLists> =>
            portalLists(catalog, portal, {
              isList: (name) =>
                automations !== undefined && isChoicesAction(automations.targets, name),
              choices: (name): Promise<{ id: string; label: string }[]> => readChoices(host, name),
              kept: (name, id) => {
                const refusal = consent.forList(name, id, consent.model())
                return refusal === null ? null : listKept(refusal.to)
              },
              log,
            }),
          // A rule's runs, kept with its check's answers (ADR-0088), as core wires them.
          keptCheck: (check: string): string | null => {
            const name = registry.resolveAction(check)
            const refusal = consent.forList(name, ownerOf(name), consent.model())
            return refusal === null ? null : listKept(refusal.to)
          },
          changes: { confirms, deps: automationChanges },
        },
      }),
    ],
    // The owner's `may`, read afresh as core does (#160: an automation's write needs `auto`).
    ownerMay: async (action) => {
      await masters.refresh()
      return masters.values(ownerOf(action)).may[action]
    },
    // A portal's own wants (ctx.wants(), #683), read afresh as core does.
    ownerWants: async (portal) => {
      await masters.refresh()
      const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
      return wantsOf(master, masters.values(portal))
    },
    // A portal's memory switch (#150), read afresh as core does: it suggests facts only while on.
    memoryOn: async (portal) => {
      await masters.refresh()
      const master = registry.plugins.find((p) => p.manifest.id === portal)?.manifest.master
      return memoryOn(master, masters.values(portal))
    },
    // An automations test's plugins read its clock too (ctx.now()).
    ...((opts.automations === true || opts.nudges === true) && opts.now !== undefined
      ? { now: opts.now }
      : {}),
  })
  const daily: DailySummary = new DailySummary({ db, host, log, timeZone, bus, consent })
  const nudgeSettings = opts.nudges === true ? new NudgeSettingsStore(db) : undefined
  if (nudgeSettings !== undefined) {
    nudges = new NudgeEngine({
      db,
      plugins: () => registry.plugins,
      host,
      alerts,
      defs: nudgeDefs,
      bus,
      masters,
      settings: nudgeSettings,
      timeZone,
      log,
      ...(opts.now === undefined ? {} : { now: opts.now }),
    })
    nudges.start()
    lockPause = new LockPauseSwitch({
      settings: nudgeSettings,
      engine: () => nudges,
      bus,
      log,
      ...(opts.now === undefined ? {} : { now: opts.now }),
    })
  }
  const layout = new LayoutStore(db)
  // The chats' open plans (#975, #999), on the test's clock, as core builds them.
  const plans: Plans = new Plans({
    db,
    host,
    may: (action) => assistant.may(action),
    portalName: (id) =>
      id === ASSISTANT_PLUGIN
        ? assistantStore.get().name
        : (registry.plugins.find((p) => p.manifest.id === id)?.manifest.name ?? id),
    log,
    noted: (chat, what, lines) =>
      assistant.notePlan(chat.channel as Channel, chat.chat, what, lines),
    ...desktopPlanHooks(desktop),
    describe: (action, input) => host.describe(action, input),
    own: ownOf(
      rulePlanHooks(RULES_ACTION, assistantStore, log),
      automationPlanHooks(AUTOMATIONS_ACTION, automationChanges),
    ),
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const assistant: Assistant = new Assistant({
    store: assistantStore,
    masters,
    daily,
    memory: new ChatMemory(db),
    plans,
    bus,
    host,
    ai,
    log,
    profile: () => profile.get(),
    consent,
  })
  const scheduler = new Scheduler({ db, log, scrubber, timeZone })
  for (const job of host.jobs()) await scheduler.add(job)
  // Automations (#109), when a test asks: defaults upserted, events delivered, no job ticking.
  let automations: AutomationEngine | undefined
  let delivery: Delivery | undefined
  if (opts.automations === true) {
    delivery = new Delivery({
      bus,
      log,
      retained: (topic) => registry.event(topic)?.retain ?? false,
    })
    automations = new AutomationEngine({
      db,
      registry,
      host,
      nudges: () => nudges,
      alerts,
      bus,
      profile: () => profile.get(),
      log,
      ...(opts.now === undefined ? {} : { now: opts.now }),
      mayFor: (name) => host.mayFor(name),
      audit,
    })
    await automations.start(delivery)
  }
  proposals.register('rule', ruleKind(assistantStore))
  proposals.register('checkin', checkinKind({ plugins: () => registry.plugins, masters }))
  proposals.register('memory', memoryKind(memory))
  proposals.register('goal', goalKind({ plugins: () => registry.plugins, masters }))
  proposals.register('reminder', reminderKind({ plugins: () => registry.plugins, masters }))
  if (automations !== undefined) {
    proposals.register(
      'automation',
      automationKind({ engine: automations, mayFor: (a) => host.mayFor(a) }),
    )
  }
  // One for the bot and the command bar, as core builds it (#504).
  const commands = new PluginCommands(host, log, consent)
  // Its folder is made only when a capture is kept: a test that keeps one passes blobsDir.
  const findingBlobs = opts.blobsDir ?? join(tmpdir(), `silas-findings-${randomUUID()}`)
  const findings = new FindingsStore({
    db,
    blobs: new BlobService({ dir: findingBlobs, log }).forCore(),
    log,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const telegram = createTelegram({
    config: testConfig('/nowhere'),
    db,
    secrets,
    scrubber,
    assistant,
    log,
    host,
    commands,
    client: fakeTelegram,
    store: telegramStore,
    alerts,
    daily,
    proposals,
    confirms,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    ...(automations === undefined ? {} : { automations: { door: automations, timeZone } }),
    findings,
    // /memory and "forget …" (#152).
    memory,
    // A proposal kept off Telegram goes as a neutral line (#112), as core builds it.
    consent,
  })
  const brief = new WeeklyBrief({
    db,
    mark: new BriefMark(db),
    ai,
    settings: assistantStore,
    ownerName: () => profile.get().name,
    timeZone,
    notices,
    proposals,
    confirms,
    memory: new ChatMemory(db),
    telegram: { client: fakeTelegram, state: () => telegramStore.get() },
    desktopChat: DESKTOP_CHAT,
    log,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const pairing = new PairingCodes(db, {
    scrubber,
    ...(opts.now === undefined ? {} : { now: opts.now }),
  })
  const deps: AppDeps = {
    log,
    tokens,
    host,
    // The example plugin has a widget.
    widgets: opts.widgets ?? new Set(['example']),
    ...(opts.standIns === undefined ? {} : { standIns: opts.standIns }),
    bus,
    scheduler,
    budget,
    caps,
    profile,
    layout,
    assistant,
    commands,
    plans,
    telegram,
    alerts,
    masters,
    ...(nudgeSettings === undefined
      ? {}
      : {
          nudges: {
            settings: nudgeSettings,
            db,
            timeZone,
            ...(opts.now === undefined ? {} : { now: opts.now }),
          },
        }),
    daily,
    // Mounted as in core, so the route walk reaches /v1/audit too (#312).
    audit,
    ...(automations === undefined ? {} : { automations }),
    proposals,
    quiet: new QuietSwitch(db),
    noticed: { notices, report: brief },
    // The weekly report's mark (#147), over the same rows a test's own BriefMark reads.
    brief: new BriefMark(db),
    confirms,
    findings,
    memory,
    consent: consent.store,
    // Every test plugin is on, as if the owner had switched each one on.
    switches: new PortalSwitches(db, opts.plugins ?? [examplePlugin], true),
    allowedOrigins: [...APP_ORIGINS, ...(opts.extraOrigins ?? [])],
    port: () => TEST_PORT,
    startedAt: Date.now(),
    devices: {
      pairing,
      screens: () =>
        opts.screens === undefined ? null : { host: opts.screens.host, port: TEST_PORT + 1 },
      // No Tailscale here: the set-up itself is private-network.test.ts's.
      setup: {
        view: () => Promise.resolve({ step: 'install', host: null, link: null }),
        setUp: () => Promise.resolve({ step: 'install', host: null, link: null }),
      },
    },
  }
  const app = createApp(deps)
  const request =
    (on: Hono, host: string): TestApp['call'] =>
    async (method, path, o = {}) =>
      await on.request(`http://${o.host ?? host}${path}`, {
        method,
        headers: {
          ...(o.token === undefined ? {} : { authorization: `Bearer ${o.token}` }),
          ...(o.body === undefined ? {} : { 'content-type': 'application/json' }),
          ...o.headers,
        },
        ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      })
  let screens: TestApp['screens']
  if (opts.screens !== undefined) {
    const throttles = screensThrottle(opts.now)
    const screensApp = createApp({
      ...deps,
      screens: { host: opts.screens.host, pairing, throttles, now: opts.now ?? (() => new Date()) },
    })
    screens = { app: screensApp, call: request(screensApp, opts.screens.host), throttles }
  }
  const call: TestApp['call'] = async (method, path, opts = {}) =>
    await app.request(`http://${opts.host ?? TEST_HOST}${path}`, {
      method,
      headers: {
        ...(opts.token === undefined ? {} : { authorization: `Bearer ${opts.token}` }),
        ...(opts.body === undefined ? {} : { 'content-type': 'application/json' }),
        ...opts.headers,
      },
      ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
    })
  return {
    app,
    db,
    tokens,
    host,
    secrets,
    bus,
    scheduler,
    ai,
    fakeAi,
    fakeVoice,
    voice,
    profile,
    layout,
    assistant,
    daily,
    timeline,
    telegram,
    telegramStore,
    alerts,
    ...(automations === undefined ? {} : { automations }),
    ...(delivery === undefined ? {} : { delivery }),
    ...(nudges === undefined ? {} : { nudges }),
    ...(nudgeSettings === undefined ? {} : { nudgeSettings }),
    masters,
    proposals,
    notices,
    brief,
    memory,
    consent,
    confirms,
    plans,
    automationChanges,
    findings,
    fakeTelegram,
    admin,
    call,
    pairing,
    ...(screens === undefined ? {} : { screens }),
  }
}

const chunk = (type: string, data: Buffer): Buffer => {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

/** A generated RGBA PNG of `width` by `height`, its pixels a pattern from `seed`. */
export function pngOf(width: number, height: number, seed = 0): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const stride = width * 4 + 1
  const rows = Buffer.alloc(stride * height)
  for (let i = 0; i < rows.length; i++) if (i % stride !== 0) rows[i] = (i * 31 + seed) & 0xff
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
