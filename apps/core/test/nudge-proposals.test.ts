// The `nudge` proposal (ADR-0037 decision 1, conditions 6 and 7): taken only from a portal on the
// allow-list; on Approve it writes the goal's time, the nudge's switch and its lock's switch and
// room in one masters write, or fails plainly and writes nothing. Synthetic portals only.
import type { May, PluginDef } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import type { QuietHours } from '../src/alerts/delivery.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { MasterStore } from '../src/masters/masters.ts'
import { nudgeKind } from '../src/proposals/appliers.ts'
import { ProposalService, type ProposeInput } from '../src/proposals/service.ts'
import { ProposalStore } from '../src/proposals/store.ts'
import { changeLine } from '../src/proposals/words.ts'
import { stateWord } from '../src/telegram/proposals.ts'
import { goal, LOCK_NUDGE, OTHER_NUDGE, otherGoal, PLAIN_NUDGE } from './lock-fixture.ts'
import { silentLogger } from './helpers.ts'

async function setup() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const masters = await MasterStore.open(db)
  const world = {
    plugins: [goal] as PluginDef[],
    rooms: ['7'] as string[] | null,
    lights: [
      { id: '11', kind: 'color' },
      { id: '12', kind: 'ambiance' },
    ] as { id: string; kind: string }[] | null,
    quiet: { start: '22:00', end: '07:00' } as QuietHours | null,
    may: 'auto' as May,
  }
  const proposals = new ProposalService({
    store: new ProposalStore(db),
    log: silentLogger(),
    timeZone: () => 'UTC',
  })
  proposals.register(
    'nudge',
    nudgeKind({
      plugins: () => world.plugins,
      masters,
      quietHours: () => Promise.resolve(world.quiet),
      rooms: () => Promise.resolve(world.rooms),
      lights: () => Promise.resolve(world.lights),
      // A bulb's rule reads the lock as ready here; the Ask step is in nudge-owner-actions.
      lock: () => Promise.resolve({ action: 'zorblights.lock', why: null }),
      lockMay: () =>
        Promise.resolve({ action: 'zorblights.lock', portal: 'Zorblights', may: world.may }),
    }),
  )
  const propose = (payload: object, from = 'portal:red-light') =>
    proposals.propose(
      {
        kind: 'nudge',
        portal: from.replace('portal:', ''),
        from,
        title: 'Example Goal by 10:00, or the Example Room turns red',
        why: 'The owner typed it.',
        payload,
      } satisfies ProposeInput,
      'portal',
    )
  return { db, masters, world, proposals, propose }
}

const rule = { nudge: LOCK_NUDGE, time: '10:00', room: '7' }

describe('a nudge proposal', () => {
  it('applies the four values on Approve, in one write', async () => {
    const t = await setup()
    const row = await t.propose(rule)
    expect(changeLine('nudge', rule)).toBe(
      `Switch on ${LOCK_NUDGE} at 10:00, with its lock on the lights portal's room "7"`,
    )
    const after = await t.proposals.approve(row.id, 'hub')
    expect(after).toMatchObject({ state: 'approved', reason: null })
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal')).toMatchObject({
      wants: { doneBy: '10:00' },
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: '7' } } },
    })
    t.db.close()
  })

  it("says on Approve that a rule won't turn red while the lock action isn't Auto", async () => {
    const t = await setup()
    t.world.may = 'ask'
    const after = await t.proposals.approve((await t.propose(rule)).id, 'hub')
    // Applied all the same: approving a rule never raises a `may`.
    expect(after).toMatchObject({
      state: 'approved',
      reason:
        "the room won't turn red until zorblights.lock is Auto on Zorblights's page (it is Ask now)",
    })
    expect(stateWord(after)).toBe(
      "✅ Approved: the room won't turn red until zorblights.lock is Auto on Zorblights's page (it is Ask now)",
    )
    t.world.may = 'never'
    const bulb = await t.propose({ nudge: LOCK_NUDGE, time: '10:00', light: '11' })
    const never = await t.proposals.approve(bulb.id, 'hub')
    expect(never.reason).toMatch(/^the bulb won't turn red .*\(it is Never now\)$/)
    t.db.close()
  })

  it('is taken from a portal on the allow-list and Silas (its checked tool), never another portal', async () => {
    const t = await setup()
    expect((await t.propose(rule, 'silas')).state).toBe('pending')
    for (const from of ['portal:zorbulon', 'portal:red-lightx']) {
      await expect(t.propose(rule, from)).rejects.toMatchObject({ code: 'invalid_proposal' })
    }
    // A strict payload: nothing more than the three values.
    await expect(t.propose({ ...rule, on: false })).rejects.toMatchObject({
      code: 'invalid_proposal',
    })
    t.db.close()
  })

  it('fails plainly and writes nothing when the nudge, its lock, its portal or the room is gone', async () => {
    const t = await setup()
    const cases: [string, () => void, object][] = [
      ['room', () => (t.world.rooms = ['8']), rule],
      ['lights', () => (t.world.rooms = null), rule],
      ['portal', () => (t.world.plugins = []), rule],
      ['lock', () => undefined, { ...rule, nudge: PLAIN_NUDGE }],
      ['quiet', () => undefined, { ...rule, time: '23:30' }],
      ['quiet after midnight', () => undefined, { ...rule, time: '03:00' }],
      ['quiet till its end', () => undefined, { ...rule, time: '06:59' }],
      ['own quiet', () => undefined, { ...rule, time: '12:15' }],
    ]
    for (const [what, change, payload] of cases) {
      t.world.plugins = [goal]
      t.world.rooms = ['7']
      const row = await t.propose(payload)
      change()
      const after = await t.proposals.approve(row.id, 'hub')
      expect(after.state, what).toBe('failed')
      expect(after.reason, what).toMatch(/\w/)
      await t.masters.refresh()
      expect(t.masters.values('zorbgoal'), what).toEqual({
        wants: {},
        may: {},
        nudges: {},
        memory: null,
      })
    }
    t.db.close()
  })

  it('takes a time at the end of either quiet hours', async () => {
    const t = await setup()
    for (const time of ['07:00', '13:00']) {
      const row = await t.propose({ ...rule, time })
      expect((await t.proposals.approve(row.id, 'hub')).state, time).toBe('approved')
    }
    t.db.close()
  })

  it('adds one light on Approve, and fails writing nothing for a light that got a rule', async () => {
    const t = await setup()
    const bulb = { nudge: LOCK_NUDGE, time: '10:00', light: '11' }
    // Both targets, or a light payload with more, are refused by the schema.
    await expect(t.propose({ ...bulb, room: '7' })).rejects.toMatchObject({
      code: 'invalid_proposal',
    })
    expect(changeLine('nudge', bulb)).not.toContain('11')
    const first = await t.propose(bulb)
    // A light that can't show colour, or left the bridge, fails.
    const white = await t.propose({ ...bulb, light: '12' })
    expect((await t.proposals.approve(white.id, 'hub')).state).toBe('failed')
    expect((await t.proposals.approve(first.id, 'hub')).state).toBe('approved')
    await t.masters.refresh()
    const once = structuredClone(t.masters.values('zorbgoal'))
    expect(once).toEqual({
      wants: { doneBy: '10:00' },
      may: {},
      memory: null,
      nudges: {
        [LOCK_NUDGE]: {
          on: true,
          share: null,
          lock: { on: true, room: null, lights: ['11'], backAfter: { '11': 5 } },
          saying: null,
        },
      },
    })
    // Another goal's proposal for the same light, approved after the light got its rule: it
    // fails, and its time isn't written either (the one write is refused whole).
    t.world.plugins = [goal, otherGoal]
    const other = await t.propose({ nudge: OTHER_NUDGE, time: '10:30', light: '11' })
    const failed = await t.proposals.approve(other.id, 'hub')
    expect(failed).toMatchObject({ state: 'failed', reason: 'that light already has a rule' })
    await t.masters.refresh()
    expect(t.masters.values('zorbother')).toEqual({ wants: {}, may: {}, nudges: {}, memory: null })
    t.db.close()
  })

  it('keeps a value the owner set after it was proposed', async () => {
    const t = await setup()
    const row = await t.propose(rule)
    // The owner set a share after it was proposed: the apply keeps it.
    await t.masters.update(goal, { nudges: { [LOCK_NUDGE]: { share: 0.5 } } })
    await t.proposals.approve(row.id, 'hub')
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal').nudges[LOCK_NUDGE]).toEqual({
      on: true,
      share: 0.5,
      lock: { on: true, room: '7', lights: [], backAfter: {} },
      saying: null,
    })
    t.db.close()
  })
})
