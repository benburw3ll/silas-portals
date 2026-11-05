// Starts and stops one core instance. main.ts wires it to the process; tests drive it directly.
import { serve, type ServerType, type WebSocketServerLike } from '@hono/node-server'
import type { PluginDef } from '@widgetbutler/sdk'
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import type { AiService } from './ai/service.ts'
import { createAiService } from './ai/setup.ts'
import { AlertService } from './alerts/service.ts'
import { AssistantActions } from './assistant/actions.ts'
import { Assistant } from './assistant/assistant.ts'
import { importAssistantSettings } from './assistant/import-legacy.ts'
import { ChatMemory } from './assistant/memory.ts'
import { AssistantStore } from './assistant/store.ts'
import type { TelegramClient } from './telegram/client.ts'
import type { TelegramService } from './telegram/service.ts'
import { createTelegram, createTelegramClient } from './telegram/setup.ts'
import { TelegramStore } from './telegram/store.ts'
import { ADMIN } from './auth/scopes.ts'
import { TokenRegistry } from './auth/tokens.ts'
import type { Config } from './config.ts'
import { removeCoreFile, writeCoreFile } from './core-file.ts'
import { backupDatabase, pruneBackups } from './db/backup.ts'
import { openDatabase, type Db } from './db/client.ts'
import { migrate } from './db/migrate.ts'
import { CORE_MIGRATIONS } from './db/sources.ts'
import { EventBus } from './events/bus.ts'
import { createApp } from './http/app.ts'
import { EVENTS_PROTOCOL } from './http/routes/events.ts'
import { coreJobs } from './jobs/core-jobs.ts'
import { Scheduler } from './jobs/scheduler.ts'
import { LayoutStore } from './layout/store.ts'
import { LegacyBridge } from './legacy/bridge.ts'
import { createLogger, flushLogger, rotateLog, type Logger } from './log.ts'
import { ensureDirs, resolvePaths, type Paths } from './paths.ts'
import { BlobService } from './plugins/blobs.ts'
import { ExportService } from './plugins/exports.ts'
import { PluginHost } from './plugins/host.ts'
import { LoopbackService, openInBrowser, type UrlOpener } from './plugins/loopback.ts'
import { PluginModes } from './plugins/modes.ts'
import { importProfile } from './profile/import.ts'
import { ProfileStore } from './profile/store.ts'
import { PLUGINS, WIDGET_IDS } from './plugins/plugins.gen.ts'
import { PluginRegistry } from './plugins/registry.ts'
import { fileProvider, keyringProvider } from './secrets/key-provider.ts'
import { Scrubber } from './secrets/scrubber.ts'
import { SecretStore } from './secrets/store.ts'
import { dayKey } from './time.ts'
import { API_VERSION, APP_VERSION } from './version.ts'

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
  /** The v0.1 bridge, when a legacy root is set. */
  bridge: LegacyBridge | null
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
  /** A Telegram client a test drives, instead of the one the config picks. */
  telegramClient?: TelegramClient
  /** Opens plugins' sign-in pages; the default browser unless a test stands in. */
  openUrl?: UrlOpener
}

export async function startCore(config: Config, opts: StartOptions = {}): Promise<RunningCore> {
  const paths = resolvePaths(config.home)
  await ensureDirs(paths)
  await rotateLog(paths.logFile)
  const scrubber = new Scrubber()
  const log = createLogger({
    level: config.logLevel,
    file: paths.logFile,
    stdout: opts.stdout ?? true,
    scrubber,
  })

  // Checked before anything opens: a broken plugin stops startup with a clear error.
  const registry = new PluginRegistry(
    (opts.plugins ?? PLUGINS).filter((p) => config.devPlugins || p.manifest.devOnly !== true),
  )
  const bus = new EventBus(log)

  const db = openDatabase(paths.db)
  let profile: ProfileStore
  let scheduler: Scheduler
  let secrets: SecretStore
  let tokens: TokenRegistry
  let ai: AiService
  let bridge: LegacyBridge | null
  let plugins: PluginHost
  let assistant: Assistant
  let telegram: TelegramService
  let alerts: AlertService
  try {
    const { applied } = await migrate(
      db.sqlite,
      [CORE_MIGRATIONS, ...registry.migrationSources()],
      {
        beforeApply: async () => {
          const file = await backupDatabase(db.sqlite, paths.backups, 'premigrate')
          await pruneBackups(paths.backups)
          log.info({ file }, 'backed up the database before migrating')
        },
      },
    )
    if (applied.length > 0) log.info({ applied }, 'database migrated')
    const modes = await PluginModes.open(db, registry.plugins)
    for (const { plugin, mode } of modes.replacing()) {
      log.info({ plugin: plugin.manifest.id, mode }, 'plugin mode')
    }

    profile = await ProfileStore.open(db, log)
    if (config.legacyRoot !== null) await importProfile(profile, config.legacyRoot, log)
    log.info({ timeZone: profile.timeZone(), saved: profile.updatedAt !== null }, 'owner profile')
    const timeZone = () => profile.timeZone()
    const assistantStore = await AssistantStore.open(db, log, () =>
      dayKey(new Date(), profile.timeZone()),
    )
    if (config.legacyRoot !== null) {
      const imported = await importAssistantSettings(assistantStore, config.legacyRoot, log)
      log.info({ imported }, 'assistant settings')
    }
    scheduler = new Scheduler({ db, log, scrubber, timeZone })

    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    secrets = await SecretStore.open(db, await keys.loadOrCreateKey(), scrubber)
    log.info({ keyProvider: keys.kind, secrets: scrubber.size }, 'secrets unlocked')

    tokens = await TokenRegistry.open(db, scrubber)
    if (config.bootstrapToken !== null) tokens.addEphemeral(config.bootstrapToken, 'shell', [ADMIN])

    ai = createAiService({ config, db, secrets, profile, log })
    log.info(
      { client: config.aiClient, key: config.aiKey, ledger: ai.budget.ledgerKind },
      'AI ready',
    )
    bridge =
      config.legacyRoot === null
        ? null
        : new LegacyBridge({
            legacyRoot: config.legacyRoot,
            hubUrl: config.legacyHubUrl,
            log,
            scrubber,
            hidden: modes.hiddenLegacyActions(),
          })
    const telegramClient = opts.telegramClient ?? createTelegramClient(config, secrets, scrubber)
    const telegramStore = new TelegramStore(db)
    alerts = new AlertService({
      defs: registry.alerts,
      db,
      telegram: telegramStore,
      client: telegramClient,
      host: () => plugins,
      log,
    })
    plugins = new PluginHost(registry, {
      bus,
      log,
      ai,
      profile: () => profile.get(),
      home: config.home,
      legacyRoot: config.legacyRoot,
      db: db.orm,
      modes,
      exports: new ExportService({ folders: () => profile.exportFolders(), log }),
      secrets,
      blobs: new BlobService({ dir: paths.blobs, log }),
      loopback: new LoopbackService({ log, open: opts.openUrl ?? openInBrowser }),
      alerts,
      extraActions: [
        ...(bridge === null ? [] : [bridge]),
        new AssistantActions({ store: assistantStore, assistant: () => assistant }),
      ],
    })
    assistant = new Assistant({
      store: assistantStore,
      memory: new ChatMemory(db),
      host: plugins,
      ai,
      log,
      legacyGroups: () => bridge?.groups() ?? null,
      profile: () => profile.get(),
    })
    telegram = createTelegram({
      config,
      db,
      secrets,
      scrubber,
      assistant,
      log,
      host: plugins,
      bridge,
      client: telegramClient,
      store: telegramStore,
      alerts,
    })

    const own = coreJobs({ db, backups: paths.backups, log, bridge })
    for (const job of [...own, ...plugins.jobs()]) await scheduler.add(job)
  } catch (err) {
    db.close()
    throw err
  }
  log.info(
    {
      plugins: registry.plugins.map((p) => p.manifest.id),
      actions: registry.actions.length,
      jobs: registry.jobs.length,
    },
    'plugins loaded',
  )

  let port = 0
  const startedAt = Date.now()
  const app = createApp({
    log,
    tokens,
    host: plugins,
    widgets: opts.widgets ?? WIDGET_IDS,
    bus,
    scheduler,
    budget: ai.budget,
    profile,
    layout: new LayoutStore(db),
    assistant,
    telegram,
    alerts,
    allowedOrigins: config.allowedOrigins,
    port: () => port,
    startedAt,
  })
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_SOCKET_MESSAGE_BYTES,
    // Echo only our protocol back, never the "bearer.<token>" one.
    handleProtocols: (offered) => (offered.has(EVENTS_PROTOCOL) ? EVENTS_PROTOCOL : false),
  })
  const server = await listen(app.fetch, config.port, wss).catch((err: unknown) => {
    db.close()
    throw err
  })
  port = (server.address() as AddressInfo).port
  scheduler.start()
  await telegram.start()
  // In the background: v0.1's hub may be down, and the bridge job retries every 5 minutes.
  void bridge?.refresh()

  await writeCoreFile(paths.coreFile, {
    port,
    pid: process.pid,
    apiVersion: API_VERSION,
    version: APP_VERSION,
    startedAt: new Date(startedAt).toISOString(),
  })
  log.info({ port, version: APP_VERSION, apiVersion: API_VERSION }, 'core listening')

  let stopping: Promise<void> | undefined
  const stop = (reason: string): Promise<void> => {
    stopping ??= (async () => {
      log.info({ reason }, 'core stopping')
      await telegram.stop()
      await scheduler.stop()
      plugins.stop()
      await closeSockets(wss)
      await new Promise<void>((resolve) => {
        server.close(() => {
          resolve()
        })
      })
      db.close()
      await removeCoreFile(paths.coreFile, process.pid)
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
    bridge,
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
