// A home from before the Amazon portal was decommissioned (ADR-0091): its tables, its row in the
// migration ledger, its switch and master values stay, and core starts over them; core's migration
// clears only its own rows of Amazon's that would still act. A temp home, the fake AI and a fake
// Telegram client; every value is made up.
import { afterEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { resolvePaths } from '../src/paths.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

/** Core's migration that clears the decommissioned portal's rows. */
const MIGRATION = '20261208060947_amazon_decommissioned'
const AT = '2030-03-01T00:00:00.000Z'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c()
})

async function start(home: string): Promise<RunningCore> {
  const core = await startCore(testConfig(home, { bootstrapToken: randomToken() }), {
    stdout: false,
    plugins: [examplePlugin],
    telegramClient: new FakeTelegramClient(),
  })
  cleanups.push(() => core.stop('test done'))
  return core
}

describe('a home the decommissioned Amazon portal leaves behind (ADR-0091)', () => {
  it('starts with its data kept, and frees only the places and jobs it held', async () => {
    const { home, cleanup } = await tempHome()
    cleanups.push(cleanup)
    await (await start(home)).stop('made')
    // What it left, written under the migration so it runs over them at the next start.
    const db = openDatabase(resolvePaths(home).db)
    const sql = db.sqlite
    sql.prepare("DELETE FROM _migrations WHERE owner = 'core' AND id = ?").run(MIGRATION)
    sql.exec('CREATE TABLE amazon_orders (order_id TEXT NOT NULL, total_minor INTEGER NOT NULL)')
    sql.prepare('INSERT INTO amazon_orders VALUES (?, ?)').run('000-0000000-0000000', 1299)
    sql.prepare('INSERT INTO _migrations VALUES (?, ?, ?, ?)').run('amazon', '0000_x', 'x', AT)
    const put = sql.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?, ?, ?)')
    const json = (v: unknown) => JSON.stringify(v)
    put.run('portals', 'amazon', json({ on: false }), AT)
    const master = { wants: { orderCeiling: 120 }, may: { 'amazon.basketAdd': 'ask' } }
    put.run('masters', 'amazon', json(master), AT)
    put.run('layout', 'scene.kept', json({ ids: ['amazon', 'example'] }), AT)
    put.run(
      'layout',
      'scene.slots',
      json([
        { portal: 'amazon', view: 'line' },
        { portal: 'example', view: 'line' },
      ]),
      AT,
    )
    put.run('layout', 'scene.keptPlaces', json({ amazon: { x: 1 }, example: { x: 2 } }), AT)
    const job = sql.prepare('INSERT OR REPLACE INTO jobs (name, covered_until) VALUES (?, ?)')
    for (const name of ['amazon.readOrders', 'amazon.readPrices', 'example.tidy']) job.run(name, AT)
    db.close()

    const core = await start(home)
    expect((await fetch(`http://127.0.0.1:${String(core.port)}/v1/health`)).status).toBe(200)
    const all = (query: string) => core.db.sqlite.prepare(query).all()
    const setting = (owner: string, key: string): unknown =>
      JSON.parse(
        (
          core.db.sqlite
            .prepare('SELECT value FROM settings WHERE owner = ? AND key = ?')
            .get(owner, key) as { value: string }
        ).value,
      )
    // Its data stays, and no portal of its runs.
    expect(all('SELECT order_id, total_minor FROM amazon_orders')).toEqual([
      { order_id: '000-0000000-0000000', total_minor: 1299 },
    ])
    expect(all("SELECT id FROM _migrations WHERE owner = 'amazon'")).toHaveLength(1)
    expect(setting('portals', 'amazon')).toEqual({ on: false })
    expect(setting('masters', 'amazon')).toEqual(master)
    expect((await core.switches.list()).map((s) => s.id)).toEqual(['example'])
    // Core's rows that would still act are cleared: its jobs, its kept body, place and tile.
    expect(all("SELECT name FROM jobs WHERE name LIKE 'amazon.%'")).toEqual([])
    expect(all("SELECT name FROM jobs WHERE name = 'example.tidy'")).toHaveLength(1)
    expect(setting('layout', 'scene.kept')).toEqual({ ids: ['example'] })
    expect(setting('layout', 'scene.slots')).toEqual([{ portal: 'example', view: 'line' }])
    expect(setting('layout', 'scene.keptPlaces')).toEqual({ example: { x: 2 } })
  })
})
