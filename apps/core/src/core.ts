// Starts and stops one core instance. main.ts wires it to the process; tests drive it directly.
import { serve, type ServerType } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import type { Config } from './config.ts'
import { removeCoreFile, writeCoreFile } from './core-file.ts'
import { backupDatabase, pruneBackups } from './db/backup.ts'
import { openDatabase, type Db } from './db/client.ts'
import { migrate } from './db/migrate.ts'
import { CORE_MIGRATIONS } from './db/sources.ts'
import { createApp } from './http/app.ts'
import { createLogger, flushLogger, rotateLog, type Logger } from './log.ts'
import { ensureDirs, resolvePaths, type Paths } from './paths.ts'
import { fileProvider, keyringProvider } from './secrets/key-provider.ts'
import { ADMIN } from './auth/scopes.ts'
import { TokenRegistry } from './auth/tokens.ts'
import { Scrubber } from './secrets/scrubber.ts'
import { SecretStore } from './secrets/store.ts'
import { API_VERSION, APP_VERSION } from './version.ts'

export interface RunningCore {
  port: number
  paths: Paths
  log: Logger
  db: Db
  secrets: SecretStore
  tokens: TokenRegistry
  /** Stops listening, closes the database and removes core.json. Safe to call more than once. */
  stop: (reason: string) => Promise<void>
}

export interface StartOptions {
  /** Also log to stdout (default true). */
  stdout?: boolean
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

  const db = openDatabase(paths.db)
  let secrets: SecretStore
  let tokens: TokenRegistry
  try {
    const { applied } = await migrate(db.sqlite, [CORE_MIGRATIONS], {
      beforeApply: async () => {
        const file = await backupDatabase(db.sqlite, paths.backups, 'premigrate')
        await pruneBackups(paths.backups)
        log.info({ file }, 'backed up the database before migrating')
      },
    })
    if (applied.length > 0) log.info({ applied }, 'database migrated')

    const keys =
      config.keyProvider === 'file'
        ? fileProvider(paths.devMasterKey)
        : keyringProvider(config.home)
    secrets = await SecretStore.open(db, await keys.loadOrCreateKey(), scrubber)
    log.info({ keyProvider: keys.kind, secrets: scrubber.size }, 'secrets unlocked')

    tokens = await TokenRegistry.open(db, scrubber)
    if (config.bootstrapToken !== null) tokens.addEphemeral(config.bootstrapToken, 'shell', [ADMIN])
  } catch (err) {
    db.close()
    throw err
  }

  let port = 0
  const startedAt = Date.now()
  const app = createApp({
    log,
    tokens,
    allowedOrigins: config.allowedOrigins,
    port: () => port,
    startedAt,
  })
  const server = await listen(app.fetch, config.port).catch((err: unknown) => {
    db.close()
    throw err
  })
  port = (server.address() as AddressInfo).port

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
  return { port, paths, log, db, secrets, tokens, stop }
}

function listen(fetch: Parameters<typeof serve>[0]['fetch'], port: number): Promise<ServerType> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch, hostname: '127.0.0.1', port }, () => {
      server.off('error', reject)
      resolve(server)
    })
    server.once('error', reject)
  })
}
