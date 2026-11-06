// "Silas is back" (#195): one line on the first start of a new build or after a long gap, and
// none after a quick restart. Fake Telegram client and temp homes only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Config } from '../src/config.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { resolvePaths } from '../src/paths.ts'
import { backLine, readAlive, writeAlive } from '../src/telegram/back.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import type { BuildInfo } from '../src/version.ts'
import { examplePlugin, tempHome, testConfig } from './helpers.ts'

const STAGED: BuildInfo = {
  id: 'a1b2c3d4e5',
  commit: 'a1b2c3d4e5',
  commitTime: '2026-01-01T00:00:00Z',
  dirty: false,
  builtAt: '2026-01-01T00:05:00Z',
}

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  await cleanup()
})

/** Starts core on `build` with a fake bot, waits until it decided, and returns what it sent. */
async function start(config: Config, build?: BuildInfo) {
  const client = new FakeTelegramClient()
  core = await startCore(config, {
    stdout: false,
    plugins: [examplePlugin],
    telegramClient: client,
    backSettleMs: 0,
    ...(build === undefined ? {} : { build }),
  })
  const status = await core.back
  await core.stop('restart')
  core = undefined
  // News, not a call to act: it never makes a sound (#194).
  expect(client.sent.every((m) => m.disable_notification === true)).toBe(true)
  return { status, sent: client.sent.map((m) => m.text) }
}

/** A home that ran a dev core once, with Telegram on and the owner's chat set. */
async function telegramHome(): Promise<Config> {
  const config = testConfig(home)
  expect((await start(config)).status).toBe('silent')
  const db = openDatabase(resolvePaths(home).db)
  await new TelegramStore(db).update({ mode: 'on', chatId: 4242 })
  db.close()
  return config
}

describe('Silas is back', () => {
  it('names a new build once, and stays silent on a quick restart', async () => {
    const config = await telegramHome()

    const first = await start(config, STAGED)
    expect(first.status).toBe('sent')
    expect(first.sent).toHaveLength(1)
    expect(first.sent[0]).toMatch(/is back through the portal, on build a1b2c3d4e5\./)

    const again = await start(config, STAGED)
    expect(again).toEqual({ status: 'silent', sent: [] })
  })

  it('says so after a long gap, and a run from source never does', async () => {
    const config = await telegramHome()
    await start(config, STAGED)

    const db = openDatabase(resolvePaths(home).db)
    expect(await readAlive(db)).not.toBeNull()
    const hourAgo = new Date(Date.now() - 60 * 60_000).toISOString()
    await writeAlive(db, { at: hourAgo, plugins: ['example'] })
    db.close()

    const late = await start(config, STAGED)
    expect(late.sent).toHaveLength(1)
    expect(late.sent[0]).toMatch(
      /is back through the portal after 60 minutes away \(build a1b2c3d4e5\)/,
    )

    const db2 = openDatabase(resolvePaths(home).db)
    await writeAlive(db2, { at: hourAgo, plugins: ['example'] })
    db2.close()
    expect(await start(config)).toEqual({ status: 'silent', sent: [] })
  })

  it('says a new build and a long gap in one line, with the new portals', () => {
    const line = backLine({
      name: 'Silas',
      build: { id: STAGED.id, firstStartOnThisBuild: true, previousBuild: 'old' },
      previous: { at: '2026-01-01T00:00:00Z', plugins: ['example'] },
      plugins: ['example', 'lights', 'meals'],
      now: new Date('2026-01-01T03:00:00Z'),
      thresholdMs: 5 * 60_000,
    })
    expect(line).toBe(
      'Silas is back through the portal, on build a1b2c3d4e5 after 3 hours away. New portals: lights, meals.',
    )
  })
})
