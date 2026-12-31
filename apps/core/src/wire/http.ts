// The HTTP server's wiring (#1154): the app with every route, the event socket, and the loopback
// port they listen on. It is wired last, on every other part. A new route gets what
// it needs here: add it to createApp()'s deps (http/app.ts) and pass it below.
import { serve, type ServerType, type WebSocketServerLike } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { CapsStore } from '../ai/caps.ts'
import { readScreensSettings, writeHomeSettings, type ScreensConfig } from '../config.ts'
import { PairingCodes, screensThrottle } from '../auth/pairing.ts'
import type { AiService } from '../ai/service.ts'
import type { AlertService } from '../alerts/service.ts'
import { QuietSwitch } from '../coach/quiet.ts'
import type { CoreBase } from '../core.ts'
import type { DailySummary } from '../daily/summary.ts'
import { createApp, glanceService } from '../http/app.ts'
import { EVENTS_PROTOCOL } from '../http/routes/events.ts'
import type { Scheduler } from '../jobs/scheduler.ts'
import { execRunCommand } from '../ops/doctor.ts'
import { PrivateNetwork } from '../ops/private-network.ts'
import { scenePortals, watchScene } from '../layout/scene.ts'
import type { PluginHost } from '../plugins/host.ts'
import { standIns } from '../plugins/stand-ins.ts'
import { BUILD } from '../version.ts'
import type { AssistantWiring, Silas } from './assistant.ts'
import type { AutomationsWiring, Engines } from './automations.ts'
import type { TelegramWiring } from './doors.ts'
import type { PluginsWiring } from './plugins.ts'
import type { Stores } from './storage.ts'

/** Incoming event-socket messages are small subscribe/unsubscribe requests. */
const MAX_SOCKET_MESSAGE_BYTES = 64 * 1024

/** How long a closing screens listener waits for the requests it still has. */
const SCREENS_CLOSE_MS = 1_500

/** Every part the routes serve. */
export interface HttpDeps {
  portals: Pick<
    PluginsWiring,
    'compiled' | 'registry' | 'pluginIds' | 'widgets' | 'switches' | 'audit'
  >
  stores: Pick<Stores, 'tokens' | 'profile' | 'layout' | 'masters' | 'consent'>
  ai: AiService
  auto: Pick<AutomationsWiring, 'nudgeSettings'>
  doors: { alerts: AlertService }
  brain: Pick<AssistantWiring, 'proposals' | 'confirms' | 'findings' | 'memory' | 'briefMark'>
  host: PluginHost
  daily: DailySummary
  engines: Pick<Engines, 'automations'>
  silas: Pick<Silas, 'assistant' | 'plans' | 'brief' | 'notices'>
  tg: Pick<TelegramWiring, 'commands' | 'telegram'>
  scheduler: Scheduler
}

export interface HttpWiring {
  /** The loopback port core listens on. */
  port: number
  /** The open screens listener's port (#75), also on loopback; null while there is none. */
  readonly screensPort: number | null
  /** When this start began to serve (ms), as /v1/health and core.json say it. */
  startedAt: number
  /**
   * Once core listens: the desktop scene (#387, ADR-0030) goes out as retained state, and again
   * when it changes. No change to it restarts core: the scene is the only mode (ADR-0039).
   * Returns the stop.
   */
  watchScene: () => () => void
  /** At the stop: asks every socket to close, then stops listening. */
  close: () => Promise<void>
}

/** Builds the app and listens. A port that can't be bound closes the database and throws. */
export async function wireHttp(base: CoreBase, deps: HttpDeps): Promise<HttpWiring> {
  const { config, opts, db, log, bus } = base
  const { portals, stores } = deps
  let port = 0
  const startedAt = Date.now()
  // Dev homes only (config refuses the variable on the real one): listings, never plugins (#395).
  const stands = standIns(
    config.syntheticPortals,
    new Set(portals.pluginIds),
    new Set(portals.compiled.map((p) => p.manifest.id)),
  )
  const standInIds = stands.map((s) => s.id)
  if (stands.length > 0) log.info({ count: stands.length }, 'synthetic stand-in portals listed')
  else if (config.syntheticPortals > 0) {
    log.warn(
      {},
      'SILAS_SYNTHETIC_PORTALS needs the example portal on (SILAS_DEV_PLUGINS=1): none listed',
    )
  }
  const now = opts.now ?? (() => new Date())
  const pairing = new PairingCodes(db, { now, scrubber: base.scrubber })
  // The screens listener (#75, ADR-0019): a second server on loopback, on the port the private
  // network passes requests to. Open from the start when config.json sets both the port and the
  // private name; the hub's set-up opens it on a running core (#1515).
  let screens: { setting: ScreensConfig; server: ServerType; wss: WebSocketServer } | null = null
  // One app per private name, however many ports are tried: each listens for revoked tokens.
  const screensApps = new Map<string, ReturnType<typeof createApp>>()
  let stopping = false
  const isStopping = () => stopping
  const closeScreens = async () => {
    const was = screens
    screens = null
    if (was === null) return
    // A request that stalls half way would hold the close, and the set-up with it, for good.
    const cut = setTimeout(() => {
      if ('closeAllConnections' in was.server) was.server.closeAllConnections()
    }, SCREENS_CLOSE_MS)
    await closeServer(was.server, was.wss)
    clearTimeout(cut)
  }
  const openScreens = async (setting: ScreensConfig): Promise<boolean> => {
    if (screens?.setting.host === setting.host && screens.setting.port === setting.port) return true
    if (isStopping()) return false
    await closeScreens()
    const screensApp =
      screensApps.get(setting.host) ??
      createApp({
        ...appDeps,
        glance,
        uiKey: null,
        screens: { host: setting.host, pairing, throttles: screensThrottle(now), now },
      })
    screensApps.set(setting.host, screensApp)
    const screensWss = socketServer()
    // A screens port that is taken costs the screens only: the hub keeps its own listener, the
    // log says why, and RunningCore.screensPort is null.
    try {
      const screensServer = await listen(screensApp.fetch, setting.port, screensWss)
      screens = { setting, server: screensServer, wss: screensWss }
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code
      log.error(
        { port: setting.port, code: typeof code === 'string' ? code : 'unknown' },
        "the screens listener couldn't start; the hub runs without it",
      )
      screensWss.close()
      return false
    }
    log.info({ port: setting.port }, 'screens listening')
    // Core began to stop while the port was being bound.
    if (isStopping()) {
      await closeScreens()
      return false
    }
    return true
  }
  const setup = new PrivateNetwork({
    run: opts.runCommand ?? execRunCommand,
    door: { current: () => screens?.setting ?? null, open: openScreens },
    saved: () => readScreensSettings(config.home).port,
    save: ({ host, port: screensPort }) => {
      writeHomeSettings(config.home, { privateHost: host, screensPort })
    },
    mayServe: config.realHome || opts.runCommand !== undefined,
    log,
  })
  const appDeps = {
    log,
    tokens: stores.tokens,
    host: deps.host,
    widgets: portals.widgets,
    standIns: stands,
    bus,
    scheduler: deps.scheduler,
    budget: deps.ai.budget,
    caps: new CapsStore(db),
    profile: stores.profile,
    layout: stores.layout,
    assistant: deps.silas.assistant,
    commands: deps.tg.commands,
    plans: deps.silas.plans,
    telegram: deps.tg.telegram,
    alerts: deps.doors.alerts,
    masters: stores.masters,
    nudges: { settings: deps.auto.nudgeSettings, db, timeZone: () => stores.profile.timeZone() },
    daily: deps.daily,
    audit: portals.audit,
    automations: deps.engines.automations,
    proposals: deps.brain.proposals,
    quiet: new QuietSwitch(db),
    noticed: { notices: deps.silas.notices, report: deps.silas.brief },
    brief: deps.brain.briefMark,
    confirms: deps.brain.confirms,
    findings: deps.brain.findings,
    memory: deps.brain.memory,
    consent: stores.consent.store,
    switches: portals.switches,
    allowedOrigins: config.allowedOrigins,
    port: () => port,
    startedAt,
    build: opts.build ?? BUILD,
    uiKey: config.bootstrapToken,
    ...(opts.uiDir === undefined ? {} : { uiDir: opts.uiDir }),
    devices: { pairing, screens: () => screens?.setting ?? null, setup },
  }
  // One glance service for both listeners, so each portal update is published once.
  const glance = glanceService(appDeps)
  const app = createApp({ ...appDeps, glance })
  const wss = socketServer()
  const server = await listen(app.fetch, config.port, wss).catch((err: unknown) => {
    db.close()
    throw err
  })
  port = (server.address() as AddressInfo).port
  // A device `cli devices revoke` removed, or one that ran out, loses its sockets within seconds,
  // the screens listener on or off: the hub's own list and a device's tokens on loopback follow.
  const sync = setInterval(() => {
    stores.tokens.sync().catch((err: unknown) => {
      log.warn({ err: err instanceof Error ? err.name : 'unknown' }, "couldn't sync the devices")
    })
  }, opts.devicesSyncMs ?? 2_000)
  sync.unref()
  if (config.screens !== null) await openScreens(config.screens)
  return {
    port,
    get screensPort() {
      return screens?.setting.port ?? null
    },
    startedAt,
    watchScene: () =>
      watchScene({
        store: stores.layout,
        bus,
        portals: () => [...scenePortals(portals.registry.plugins, portals.widgets), ...standInIds],
        everyMs: opts.switchWatch?.everyMs ?? 1_000,
        now: () => new Date(),
        log,
      }),
    close: async () => {
      stopping = true
      clearInterval(sync)
      await closeScreens()
      await closeServer(server, wss)
    },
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

function socketServer(): WebSocketServer {
  return new WebSocketServer({
    noServer: true,
    maxPayload: MAX_SOCKET_MESSAGE_BYTES,
    // Echo only our protocol back, never the "bearer.<token>" one.
    handleProtocols: (offered) => (offered.has(EVENTS_PROTOCOL) ? EVENTS_PROTOCOL : false),
  })
}

async function closeServer(server: ServerType, wss: WebSocketServer): Promise<void> {
  await closeSockets(wss)
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve()
    })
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
