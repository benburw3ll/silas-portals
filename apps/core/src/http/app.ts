import { Hono, type Context } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import type { AlertService } from '../alerts/service.ts'
import type { Assistant } from '../assistant/assistant.ts'
import type { Budget } from '../ai/budget.ts'
import type { CapsStore } from '../ai/caps.ts'
import type { TokenRegistry } from '../auth/tokens.ts'
import type { DailySummary } from '../daily/summary.ts'
import type { EventBus } from '../events/bus.ts'
import type { Scheduler } from '../jobs/scheduler.ts'
import type { PluginCommands } from '../telegram/commands.ts'
import type { TelegramService } from '../telegram/service.ts'
import type { LayoutStore } from '../layout/store.ts'
import { errFields, type Logger } from '../log.ts'
import { GlanceService } from '../plugins/glance.ts'
import type { PluginHost } from '../plugins/host.ts'
import type { PortalSwitches } from '../plugins/switches.ts'
import type { ProfileStore } from '../profile/store.ts'
import { API_VERSION, APP_VERSION, BUILD, type BuildInfo } from '../version.ts'
import { requireToken, type AuthVariables } from './middleware/auth.ts'
import { hostOriginGuard } from './middleware/host-origin.ts'
import { noStore, screensGuard, screensToken } from './middleware/screens.ts'
import type { PairingCodes, ScreensThrottles } from '../auth/pairing.ts'
import { deviceRoutes, type ScreensSetting } from './routes/devices.ts'
import { pairRoutes } from './routes/pair.ts'
import { actionRoutes } from './routes/actions.ts'
import { aiRoutes } from './routes/ai.ts'
import { alertRoutes } from './routes/alerts.ts'
import { masterRoutes } from './routes/masters.ts'
import { nudgeRoutes } from './routes/nudges.ts'
import type { NudgeSettingsStore } from '../nudges/settings.ts'
import type { Db } from '../db/client.ts'
import type { MasterStore } from '../masters/masters.ts'
import type { CallAudit } from '../plugins/audit.ts'
import { assistantRoutes } from './routes/assistant.ts'
import { auditRoutes } from './routes/audit.ts'
import { automationRoutes } from './routes/automations.ts'
import { catalogRoutes } from './routes/catalog.ts'
import { commandRoutes } from './routes/commands.ts'
import { CatalogService } from '../catalog/service.ts'
import { proposalRoutes } from './routes/proposals.ts'
import { coachRoutes } from './routes/coach.ts'
import type { QuietSwitch } from '../coach/quiet.ts'
import type { BriefMark } from '../coach/brief.ts'
import { confirmRoutes } from './routes/confirms.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { Plans } from '../confirm/plan.ts'
import type { ProposalService } from '../proposals/service.ts'
import type { AutomationEngine } from '../automations/engine.ts'
import { authRoutes } from './routes/auth.ts'
import { dailyRoutes } from './routes/daily.ts'
import { eventRoutes } from './routes/events.ts'
import { findingRoutes } from './routes/findings.ts'
import type { FindingsStore } from '../findings/store.ts'
import { memoryRoutes } from './routes/memory.ts'
import type { MemoryStore } from '../memory/store.ts'
import { consentRoutes } from './routes/consent.ts'
import type { ConsentStore } from '../consent/store.ts'
import { jobRoutes } from './routes/jobs.ts'
import { layoutRoutes } from './routes/layout.ts'
import { scenePortals } from '../layout/scene.ts'
import type { StandIn } from '../plugins/stand-ins.ts'
import { pluginRoutes } from './routes/plugins.ts'
import { portalRoutes } from './routes/portals.ts'
import { profileRoutes } from './routes/profile.ts'
import { telegramRoutes } from './routes/telegram.ts'
import { serveUi, UI_DIR } from './ui.ts'

export interface AppDeps {
  log: Logger
  tokens: TokenRegistry
  host: PluginHost
  /** Ids of the plugins with a widget UI (WIDGET_IDS in plugins.gen.ts). */
  widgets: ReadonlySet<string>
  /** Synthetic stand-ins of the example (#395, dev homes only); listings, never plugins. */
  standIns?: readonly StandIn[]
  bus: EventBus
  scheduler: Scheduler
  budget: Budget
  /** The home's AI caps, which only admins change. */
  caps: CapsStore
  profile: ProfileStore
  layout: LayoutStore
  /** The owner's values for the portal masters (ADR-0025); without it, no /v1/masters. */
  masters?: MasterStore
  /** The nudge settings and what the view reads (#145); with `masters`, /v1/nudges. */
  nudges?: { settings: NudgeSettingsStore; db: Db; timeZone: () => string; now?: () => Date }
  /** The daily summary (#108); without it, no /v1/daily. */
  daily?: DailySummary
  /** The call audit (#157); without it, no /v1/audit. */
  audit?: CallAudit
  /** The automations engine (#109); without it, no /v1/automations. */
  automations?: AutomationEngine
  /** The proposals inbox (#148); without it, no /v1/proposals. */
  proposals?: ProposalService
  /** The quiet check's switch (#513); no route without it. */
  quiet?: Pick<QuietSwitch, 'get' | 'set'>
  /** The weekly brief's mark (#147): the desktop chat's unread brief, for the row and the strip. */
  brief?: Pick<BriefMark, 'get' | 'read'>
  /** Core's questions (#290); without them, no /v1/confirms. */
  confirms?: ConfirmService
  /** The owner's findings about the app (#505); without them, no /v1/findings. */
  findings?: FindingsStore
  /** Silas's memory facts (#151); without them, no /v1/memory. */
  memory?: MemoryStore
  /** The owner's consent grid (#112), which only admins change; without it, no /v1/consent. */
  consent?: ConsentStore
  assistant: Assistant
  /** The portals' commands, shared with the bot: the command bar runs them (#504). */
  commands: PluginCommands
  /** The desktop prompt's plans (#975): what a plan turn held, until the owner's Save. */
  plans: Plans
  telegram: TelegramService
  alerts: AlertService
  /** Which portals are on in this home (#201). */
  switches: PortalSwitches
  allowedOrigins: readonly string[]
  /** The bound port (0 until listening). */
  port: () => number
  startedAt: number
  /** The build core runs: the one beside its own code unless the caller says. */
  build?: BuildInfo
  /** The built UI core serves (#204); UI_DIR unless a test says otherwise. */
  uiDir?: string
  /** The shell's bootstrap token, which signs the UI's answers for it (ui.ts); null without one. */
  uiKey?: string | null
  /** The hub's Settings → Devices (#75): pairing codes, and the screens setting for the link. */
  devices?: { pairing: PairingCodes; screens: ScreensSetting }
  /**
   * Set for the screens listener's app only (#75, ADR-0019): the hub's private name, the codes a
   * screen trades, and the throttles on pairing and failed credentials. Its clock is the tokens'.
   */
  screens?: { host: string; pairing: PairingCodes; throttles: ScreensThrottles; now: () => Date }
  /**
   * The glance views, shared when core has two listeners (#75): one service subscribes to the
   * portals' updates and publishes core.glanceChanged once. Made here when not given.
   */
  glance?: GlanceService
}

/** The glance views' service for an app's dependencies (plugins/glance.ts). */
export function glanceService(deps: AppDeps): GlanceService {
  return new GlanceService({
    host: deps.host,
    statuses: deps.assistant.portals,
    widgets: deps.widgets,
    bus: deps.bus,
    log: deps.log,
    ...(deps.standIns === undefined ? {} : { standIns: deps.standIns }),
  })
}

/**
 * The most a /v1 request's body may be: every route but the two below takes a little JSON (a
 * setting, a rule, an automation's spec), all far under this.
 */
export const MAX_BODY_BYTES = 1024 * 1024

/**
 * The most an action's body may be. A portal's files ride in its input as base64: `photos.add`
 * takes a photo of up to 20 MB, and `physique.addCheckin` up to 12 whole photos, each up to core's
 * 25 MB blob cap (about 430 MB as base64). A longer body than this could never be parsed anyway:
 * it is near the longest string V8 makes. /v1/findings keeps its own 8 MB limit (findings.ts).
 */
export const MAX_ACTION_BODY_BYTES = 512 * 1024 * 1024

/** Whether `path` is `prefix` or a path under it. */
const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`)

/** A body over `max` bytes: refused from its Content-Length, or once it streams past `max`. */
const limitBody = (max: number) =>
  bodyLimit({
    maxSize: max,
    onError: (c: Context) =>
      c.json(
        { error: 'too_large', message: `The request is over ${String(max / 1024 / 1024)} MB.` },
        413,
      ),
  })

export function createApp(deps: AppDeps): Hono {
  const app = new Hono()

  app.use(async (c, next) => {
    const t0 = performance.now()
    await next()
    // Path only: query strings can carry user data.
    deps.log.debug(
      {
        method: c.req.method,
        path: c.req.path,
        status: c.res.status,
        ms: Math.round(performance.now() - t0),
      },
      'request',
    )
  })
  const screens = deps.screens
  if (screens === undefined) {
    app.use(hostOriginGuard({ port: deps.port, allowedOrigins: deps.allowedOrigins }))
  } else {
    // The screens listener (#75): its own Host and Origin, and no API answer kept anywhere.
    app.use(screensGuard(screens.host))
    app.use('/v1/*', noStore)
  }

  // The only API route without a token: the shell polls it while core starts, and `cli install`
  // reads it to see that a new build runs and its Telegram poller is up. Of the poller it shows
  // the state, core's own words for the cause and since when (`cli doctor`, the hub's notice).
  // On the screens listener, which any peer of the tailnet reaches (#75), only what a screen needs:
  // that core answers and the API it speaks. No build, uptime or Telegram state.
  app.get('/v1/health', (c) =>
    screens !== undefined
      ? c.json({ ok: true, apiVersion: API_VERSION })
      : c.json({
          ok: true,
          version: APP_VERSION,
          apiVersion: API_VERSION,
          build: deps.build ?? BUILD,
          telegram: deps.telegram.status().state,
          // The poller's cause and since when (#195), for `cli doctor` and the hub's notice. Core's
          // own words, never the token or the chat.
          telegramReason: deps.telegram.status().reason,
          telegramSince: deps.telegram.status().stateSince,
          uptimeMs: Date.now() - deps.startedAt,
        }),
  )

  // A screen trades its one-time code here, with no token (#75): on the screens listener only.
  if (screens !== undefined) {
    app.route(
      '/v1/pair',
      pairRoutes({
        pairing: screens.pairing,
        tokens: deps.tokens,
        throttle: screens.throttles.pair,
        log: deps.log,
        now: screens.now,
      }),
    )
  }

  const v1 = new Hono<{ Variables: AuthVariables }>()
  // Every /v1 route needs a known token; one that names a retired scope reaches none (ADR-0091).
  // On the screens listener, a device's or child's only, and never one with admin (#75).
  v1.use(
    screens === undefined
      ? requireToken(deps.tokens)
      : screensToken(deps.tokens, {
          host: screens.host,
          throttle: screens.throttles.credentials,
          log: deps.log,
        }),
  )
  // After the token, so a request without one is refused before any of its body is read; an
  // action's body and a finding's have their own, larger limits.
  const smallBody = limitBody(MAX_BODY_BYTES)
  const actionBody = limitBody(MAX_ACTION_BODY_BYTES)
  v1.use(async (c, next) => {
    if (under(c.req.path, '/v1/findings')) return next()
    return under(c.req.path, '/v1/actions') ? actionBody(c, next) : smallBody(c, next)
  })
  v1.route('/auth', authRoutes(deps.tokens))
  v1.route(
    '/plugins',
    pluginRoutes(deps.host.registry.plugins, deps.widgets, deps.switches, deps.standIns),
  )
  v1.route('/actions', actionRoutes(deps.host))
  v1.route('/events', eventRoutes(deps.bus, deps.log, deps.host.registry, deps.tokens))
  if (deps.devices !== undefined) {
    v1.route('/devices', deviceRoutes({ tokens: deps.tokens, ...deps.devices }))
  }
  v1.route('/jobs', jobRoutes(deps.scheduler))
  v1.route('/ai', aiRoutes(deps.budget, deps.caps))
  v1.route('/profile', profileRoutes(deps.profile))
  const glance = deps.glance ?? glanceService(deps)
  v1.route(
    '/layout',
    layoutRoutes(deps.layout, {
      bus: deps.bus,
      portals: () => [
        ...scenePortals(deps.host.registry.plugins, deps.widgets),
        ...(deps.standIns ?? []).map((s) => s.id),
      ],
      known: (id) => deps.widgets.has(id) || (deps.standIns ?? []).some((s) => s.id === id),
      views: (portal) => glance.views(portal)?.glance,
      keptSize: (portal) =>
        deps.host.registry.plugins.find((p) => p.manifest.id === portal)?.manifest.kept,
      portalSizes: (portal) =>
        deps.host.registry.plugins.find((p) => p.manifest.id === portal)?.manifest.sizes,
      ...(deps.brief === undefined ? {} : { brief: deps.brief }),
    }),
  )
  v1.route('/assistant', assistantRoutes(deps.assistant))
  v1.route(
    '/commands',
    commandRoutes({
      commands: deps.commands,
      host: deps.host,
      plans: deps.plans,
      assistant: deps.assistant,
      log: deps.log,
      ...(deps.brief === undefined ? {} : { brief: deps.brief }),
    }),
  )
  v1.route('/telegram', telegramRoutes(deps.telegram))
  v1.route('/alerts', alertRoutes(deps.alerts))
  v1.route('/portals', portalRoutes(deps.assistant.portals, glance))
  if (deps.daily !== undefined) v1.route('/daily', dailyRoutes(deps.daily))
  if (deps.audit !== undefined) v1.route('/audit', auditRoutes(deps.audit))
  if (deps.automations !== undefined) v1.route('/automations', automationRoutes(deps.automations))
  const engine = deps.automations
  if (engine !== undefined) {
    // The catalog (#291) reads what the routes above already have: no deps of its own.
    const catalog = new CatalogService({
      registry: deps.host.registry,
      statuses: () => deps.assistant.portals.all(),
      mayFor: (action) => deps.host.mayFor(action),
      engine,
    })
    v1.route('/catalog', catalogRoutes(catalog))
  }
  if (deps.proposals !== undefined) v1.route('/proposals', proposalRoutes(deps.proposals))
  if (deps.quiet !== undefined) v1.route('/coach', coachRoutes(deps.quiet))
  if (deps.confirms !== undefined) v1.route('/confirms', confirmRoutes(deps.confirms))
  if (deps.findings !== undefined) v1.route('/findings', findingRoutes(deps.findings))
  if (deps.memory !== undefined) v1.route('/memory', memoryRoutes(deps.memory))
  if (deps.consent !== undefined) v1.route('/consent', consentRoutes(deps.consent, deps.log))
  const masters = deps.masters
  if (masters !== undefined) {
    v1.route(
      '/masters',
      masterRoutes({
        plugins: deps.host.registry.plugins,
        masters,
        toolsOff: () => new Set(Object.keys(deps.assistant.store.get().tools)),
        clearToolsOff: async (actions) => {
          const tools = deps.assistant.store.get().tools
          if (!actions.some((name) => name in tools)) return
          await deps.assistant.store.update({
            tools: Object.fromEntries(Object.entries(tools).filter(([k]) => !actions.includes(k))),
          })
        },
      }),
    )
    if (deps.nudges !== undefined) {
      v1.route(
        '/nudges',
        nudgeRoutes({
          ...deps.nudges,
          plugins: () => deps.host.registry.plugins,
          masters,
          host: deps.host,
        }),
      )
    }
  }
  app.route('/v1', v1)
  // The UI's pages and files, for every GET outside /v1, without a token (ui.ts); on the screens
  // listener to paired browsers too, with the pair page for one that isn't yet (#99).
  serveUi(app, {
    dir: deps.uiDir ?? UI_DIR,
    port: deps.port,
    key: screens === undefined ? (deps.uiKey ?? null) : null,
    ...(screens === undefined ? {} : { screensHost: screens.host }),
  })

  app.notFound((c) => c.json({ error: 'not_found' }, 404))
  app.onError((err, c) => {
    // Its name, code and status only: an outside error's text can carry the owner's values.
    deps.log.error(
      { err: errFields(err), method: c.req.method, path: c.req.path },
      'request failed',
    )
    return c.json({ error: 'internal' }, 500)
  })
  return app
}
