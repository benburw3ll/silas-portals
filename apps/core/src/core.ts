// Starts and stops one core instance. main.ts wires it to the process; tests drive it directly.
import { serve, type ServerType } from '@hono/node-server'
import type { AddressInfo } from 'node:net'
import type { Config } from './config.ts'
import { removeCoreFile, writeCoreFile } from './core-file.ts'
import { createApp } from './http/app.ts'
import { createLogger, rotateLog, type Logger } from './log.ts'
import { ensureDirs, resolvePaths, type Paths } from './paths.ts'
import { API_VERSION, APP_VERSION } from './version.ts'

export interface RunningCore {
  port: number
  paths: Paths
  log: Logger
  /** Stops listening and removes core.json. Safe to call more than once. */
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
  const log = createLogger({
    level: config.logLevel,
    file: paths.logFile,
    stdout: opts.stdout ?? true,
  })

  let port = 0
  const startedAt = Date.now()
  const app = createApp({ log, allowedOrigins: config.allowedOrigins, port: () => port, startedAt })
  const server = await listen(app.fetch, config.port)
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
      await removeCoreFile(paths.coreFile, process.pid)
      log.flush()
    })()
    return stopping
  }
  return { port, paths, log, stop }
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
