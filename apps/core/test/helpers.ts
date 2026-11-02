import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pino } from 'pino'
import { APP_ORIGINS, type Config } from '../src/config.ts'
import type { Logger } from '../src/log.ts'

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
    ...overrides,
  }
}

export const silentLogger = (): Logger => pino({ level: 'silent' })
