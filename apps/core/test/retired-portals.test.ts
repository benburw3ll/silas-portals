// A home from before PC activity and Gratitude were retired (ADR-0074): their table, their row in
// the migration ledger, their switch and master values stay, and core starts over them; core's
// migration clears only its own rows of theirs that would still act. A temp home, the fake AI
// and a fake Telegram client; every value is made up.
import { afterEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { MasterStore } from '../src/masters/masters.ts'
import { resolvePaths } from '../src/paths.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

/** Core's migration that clears the retired portals' rows. */
const MIGRATION = '20261127083403_retired_portals'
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

describe('a home the retired portals leave behind (ADR-0074)', () => {
  it('starts with their data kept, and frees the places and the bulb they held', async () => {
    const { home, cleanup } = await tempHome()
    cleanups.push(cleanup)
    await (await start(home)).stop('made')
    // What they left, written under the migration so it runs over them at the next start.
    const db = openDatabase(resolvePaths(home).db)
    const sql = db.sqlite
    sql.prepare("DELETE FROM _migrations WHERE owner = 'core' AND id = ?").run(MIGRATION)
    sql.exec('CREATE TABLE gratitude_entries (day TEXT NOT NULL, text TEXT NOT NULL)')
    sql.prepare('INSERT INTO gratitude_entries VALUES (?, ?)').run('2030-03-01', 'A made-up line.')
    sql.prepare('INSERT INTO _migrations VALUES (?, ?, ?, ?)').run('gratitude', '0000_x', 'x', AT)
    const put = sql.prepare('INSERT OR REPLACE INTO settings VALUES (?, ?, ?, ?)')
    const json = (v: unknown) => JSON.stringify(v)
    put.run('portals', 'activity', json({ on: true }), AT)
    const rule = { 'gratitude.entry': { on: true, lock: { on: true, lights: ['4'] } } }
    put.run('masters', 'gratitude', json({ wants: { entryBy: '21:30' }, nudges: rule }), AT)
    put.run('layout', 'scene.kept', json({ ids: ['gratitude', 'example', 'activity'] }), AT)
    put.run('layout', 'scene.slots', json([{ portal: 'activity', view: 'line' }]), AT)
    for (const name of ['activity.prune', 'gratitude.export', 'gratitude.prompts']) {
      sql.prepare('INSERT OR REPLACE INTO jobs (name, covered_until) VALUES (?, ?)').run(name, AT)
    }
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
    // Their data stays.
    expect(all('SELECT text FROM gratitude_entries')).toEqual([{ text: 'A made-up line.' }])
    expect(all("SELECT id FROM _migrations WHERE owner = 'gratitude'")).toHaveLength(1)
    expect(setting('portals', 'activity')).toEqual({ on: true })
    expect((await core.switches.list()).map((s) => s.id)).toEqual(['example'])
    expect(setting('masters', 'gratitude')).toEqual({
      wants: { entryBy: '21:30' },
      nudges: { 'gratitude.entry': { on: true, lock: { on: true, lights: [] } } },
    })
    // Core's rows that would still act are cleared: the jobs, the kept place and the tile.
    expect(
      all("SELECT name FROM jobs WHERE name LIKE 'activity.%' OR name LIKE 'gratitude.%'"),
    ).toEqual([])
    expect(setting('layout', 'scene.kept')).toEqual({ ids: ['example'] })
    expect(setting('layout', 'scene.slots')).toEqual([])
    // The bulb the gratitude entry's rule held can take another goal's rule.
    await (
      await MasterStore.open(core.db)
    ).update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { addLight: '4' } } },
    })
  })
})
