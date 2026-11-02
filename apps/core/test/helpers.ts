import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginDef } from '@widgetbutler/sdk'
import type { Hono } from 'hono'
import { pino } from 'pino'
import examplePlugin from '../../../plugins/example/server/index.ts'
import { ADMIN } from '../src/auth/scopes.ts'
import { TokenRegistry } from '../src/auth/tokens.ts'
import { APP_ORIGINS, type Config } from '../src/config.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { createApp } from '../src/http/app.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import type { Logger } from '../src/log.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'

export { examplePlugin }

/** A fresh data home under the OS temp folder; never the real one. */
export async function tempHome(): Promise<{ home: string; cleanup: () => Promise<void> }> {
  const home = await mkdtemp(join(tmpdir(), 'wb-core-test-'))
  return { home, cleanup: () => rm(home, { recursive: true, force: true }) }
}

export function testConfig(home: string, overrides: Partial<Config> = {}): Config {
  return {
    home,
    port: 0,
    logLevel: 'warn',
    lifeline: 'none',
    allowedOrigins: APP_ORIGINS,
    legacyRoot: null,
    keyProvider: 'file',
    bootstrapToken: null,
    devPlugins: false,
    ...overrides,
  }
}

export const silentLogger = (): Logger => pino({ level: 'silent' })

/** A random token of the shell's bootstrap kind. */
export const randomToken = (): string => randomBytes(32).toString('base64url')

export const TEST_PORT = 45678
export const TEST_HOST = `127.0.0.1:${String(TEST_PORT)}`

export interface TestApp {
  app: Hono
  db: Db
  tokens: TokenRegistry
  host: PluginHost
  bus: EventBus
  scheduler: Scheduler
  /** An admin token, like the shell's bootstrap token. */
  admin: string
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
  opts: { extraOrigins?: readonly string[]; plugins?: readonly PluginDef[] } = {},
): Promise<TestApp> {
  const log = silentLogger()
  const scrubber = new Scrubber()
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const tokens = await TokenRegistry.open(db, scrubber)
  const admin = randomToken()
  tokens.addEphemeral(admin, 'shell', [ADMIN])
  const bus = new EventBus(log)
  const host = new PluginHost(new PluginRegistry(opts.plugins ?? [examplePlugin]), { bus, log })
  const scheduler = new Scheduler({ db, log, scrubber })
  for (const job of host.jobs()) await scheduler.add(job)
  const app = createApp({
    log,
    tokens,
    host,
    bus,
    scheduler,
    allowedOrigins: [...APP_ORIGINS, ...(opts.extraOrigins ?? [])],
    port: () => TEST_PORT,
    startedAt: Date.now(),
  })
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
  return { app, db, tokens, host, bus, scheduler, admin, call }
}
