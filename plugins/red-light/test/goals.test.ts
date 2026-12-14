// Owner goals' runs (#1476, ADR-0094): each goal of one nudge is a run apart, kept and counted by
// its key, and the goal-key migration keeps every run stored before it. Synthetic nudges and days.
import { fakeContext, fakeEvent } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'
import { score, Score } from '../contract.ts'
import { redLightPlugin } from '../server/index.ts'
import { runs } from '../server/schema.ts'

const PORTAL = 'example-portal'
/** A nudge whose runs come from the owner's goals, one per key. */
const DAILY = 'example-portal.daily'
/** A nudge's own lock rule, with no key. */
const OWN = 'example-portal.goalA'
const THU = new Date('2026-11-19T12:00:00.000Z')
const DAY = '2026-11-19'
/** Sorts after the init migration and before the goal-key one, so it seeds the old table. */
const SEED = '20261116082137_seed'
const AT = '2026-11-17T09:00:00.000Z'

function setup(migrations?: URL) {
  const plugin = redLightPlugin()
  const db = testDb(migrations ?? plugin.migrations)
  const ctx = () => fakeContext({ now: THU, db, owner: { timeZone: 'UTC' } }).ctx
  const send = async (topic: string, payload: object) => {
    const listener = plugin.listeners.find((l) => l.topic === topic)
    if (listener === undefined) throw new Error(`no listener for ${topic}`)
    await listener.run(fakeEvent(topic, payload), ctx())
  }
  const scoreNow = async () => {
    const found = plugin.actions.find((a) => a.contract === score)
    if (found === undefined) throw new Error('no score')
    return Score.parse(await found.run({}, ctx()))
  }
  const run = (nudge: string, key: string | null | undefined) => ({
    nudge,
    portal: PORTAL,
    day: DAY,
    lock: true,
    ...(key === undefined ? {} : { key }),
  })
  const start = (nudge: string, key?: string | null) =>
    send('core.nudgeStarted', { ...run(nudge, key), at: `${DAY}T04:00:00.000Z` })
  const end = (nudge: string, key: string | null | undefined, seconds: number) =>
    send('core.nudgeEnded', {
      ...run(nudge, key),
      outcome: 'acted',
      by: 'event',
      seconds,
      lockedSeconds: seconds,
      at: `${DAY}T05:00:00.000Z`,
    })
  return { plugin, ctx, send, scoreNow, start, end }
}

describe('owner goals in Red Light (#1476)', () => {
  it('keeps two goals of one nudge apart on one day, and counts each', async () => {
    const t = setup()
    await t.start(DAILY, 'item-a')
    await t.start(DAILY, 'item-b')
    // A nudge's own run the same day, with no key or a null one, is a third run.
    await t.start(OWN, null)
    const open = await t.scoreNow()
    expect(open.red?.runs).toEqual([
      { nudge: DAILY, key: 'item-a' },
      { nudge: DAILY, key: 'item-b' },
      { nudge: OWN },
    ])
    expect(open.red?.nudges).toEqual([DAILY, OWN])
    await t.end(DAILY, 'item-a', 600)
    await t.end(DAILY, 'item-b', 1200)
    await t.end(OWN, undefined, 300)
    // A repeated end changes nothing.
    await t.end(DAILY, 'item-b', 9999)
    const s = await t.scoreNow()
    expect(s.red).toBeNull()
    expect(s.last7).toMatchObject({ late: 3, lateSeconds: { typical: 600, longest: 1200 } })
    expect(s.recent.map((r) => [r.nudge, r.key, r.redSeconds])).toEqual([
      [DAILY, 'item-a', 600],
      [DAILY, 'item-b', 1200],
      [OWN, undefined, 300],
    ])
    expect(await t.plugin.knows?.dailyLine(DAY, t.ctx())).toBe(
      'Red lights: 0 dodged, 3 late, 0 failed, red for 35 min.',
    )
  })

  it('keeps every run stored before the goal-key migration, each with no key', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'red-light-goal-key-'))
    cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, SEED))
    const cols =
      'day, nudge, portal, started_at, ended_at, outcome, seconds, created_at, updated_at'
    writeFileSync(
      join(dir, SEED, 'migration.sql'),
      [
        `INSERT INTO red_light_runs (${cols}) VALUES ('2026-11-17', '${OWN}', '${PORTAL}', '${AT}', '2026-11-17T09:05:00.000Z', 'fixed', 300, '${AT}', '${AT}');`,
        `INSERT INTO red_light_runs (${cols}) VALUES ('2026-11-18', '${OWN}', '${PORTAL}', NULL, '${AT}', 'dodged', NULL, '${AT}', '${AT}');`,
      ].join('\n'),
    )
    try {
      const t = setup(pathToFileURL(`${dir}/`))
      const kept = await t.ctx().db.select({ day: runs.day, key: runs.key }).from(runs)
      expect(kept).toEqual([
        { day: '2026-11-17', key: '' },
        { day: '2026-11-18', key: '' },
      ])
      expect((await t.scoreNow()).last7).toMatchObject({ dodged: 1, late: 1 })
      // The kept run's end still lands on it: an unkeyed event is the same run.
      await t.send('core.nudgeEnded', {
        nudge: OWN,
        portal: PORTAL,
        day: '2026-11-17',
        lock: true,
        outcome: 'expired',
        by: 'window',
        seconds: 60,
        at: AT,
      })
      expect(await t.ctx().db.select().from(runs)).toHaveLength(2)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
