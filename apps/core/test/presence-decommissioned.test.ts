// A home from before the Presence portal was decommissioned (ADR-0093): its tables, its row in the
// migration ledger, its switch and master values stay, and core starts over them; core's migration
// clears only its own rows of Presence's that would still act, an older build's job names
// included. A temp home, the fake AI and a fake Telegram client; every value is made up.
import { afterEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { resolvePaths } from '../src/paths.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

/** Core's migration that clears the decommissioned portal's rows. */
const MIGRATION = '20261211224525_presence_decommissioned'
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

describe('a home the decommissioned Presence portal leaves behind (ADR-0093)', () => {
  it('starts with its data kept, and frees only the places and jobs it held', async () => {
    const { home, cleanup } = await tempHome()
    cleanups.push(cleanup)
    await (await start(home)).stop('made')
    // What it left, written under the migration so it runs over them at the next start.
    const db = openDatabase(resolvePaths(home).db)
    const sql = db.sqlite
    sql.prepare("DELETE FROM _migrations WHERE owner = 'core' AND id = ?").run(MIGRATION)
    sql.exec('CREATE TABLE presence_changes (at TEXT NOT NULL, day TEXT NOT NULL, home INTEGER)')
    sql.prepare('INSERT INTO presence_changes VALUES (?, ?, ?)').run(AT, '2030-03-01', 1)
    sql.prepare('INSERT INTO _migrations VALUES (?, ?, ?, ?)').run('presence', '0000_x', 'x', AT)
    const put = sql.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?, ?, ?)')
    const json = (v: unknown) => JSON.stringify(v)
    put.run('portals', 'presence', json({ on: true }), AT)
    const master = { wants: { awayMinutes: 12 }, may: { 'presence.forget': 'never' } }
    put.run('masters', 'presence', json(master), AT)
    put.run('layout', 'scene.kept', json({ ids: ['presence', 'example'] }), AT)
    put.run(
      'layout',
      'scene.slots',
      json([
        { portal: 'presence', view: 'line' },
        { portal: 'example', view: 'line' },
      ]),
      AT,
    )
    put.run('layout', 'scene.keptPlaces', json({ presence: { x: 1 }, example: { x: 2 } }), AT)
    const job = sql.prepare('INSERT OR REPLACE INTO jobs (name, covered_until) VALUES (?, ?)')
    // Two of today's, and two only older builds declared.
    const theirs = [
      'presence.prune',
      'presence.appleTouch',
      'presence.phonePull',
      'presence.itemsPoll',
    ]
    for (const name of [...theirs, 'example.tidy']) job.run(name, AT)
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
    expect(all('SELECT day, home FROM presence_changes')).toEqual([{ day: '2030-03-01', home: 1 }])
    expect(all("SELECT id FROM _migrations WHERE owner = 'presence'")).toHaveLength(1)
    expect(setting('portals', 'presence')).toEqual({ on: true })
    expect(setting('masters', 'presence')).toEqual(master)
    expect((await core.switches.list()).map((s) => s.id)).toEqual(['example'])
    // Core's rows that would still act are cleared: its jobs, its kept body, place and tile.
    expect(all("SELECT name FROM jobs WHERE name LIKE 'presence.%'")).toEqual([])
    expect(all("SELECT name FROM jobs WHERE name = 'example.tidy'")).toHaveLength(1)
    expect(setting('layout', 'scene.kept')).toEqual({ ids: ['example'] })
    expect(setting('layout', 'scene.slots')).toEqual([{ portal: 'example', view: 'line' }])
    expect(setting('layout', 'scene.keptPlaces')).toEqual({ example: { x: 2 } })
  })
})
