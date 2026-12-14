// A lock nudge's lights in the masters (ADR-0037 decision 6, condition 11): one light, one rule,
// kept by the store inside the write's transaction across every master. Synthetic portals only.
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { MasterPatch, MasterSettingError, MasterStore } from '../src/masters/masters.ts'
import { parseMasterArgs } from '../src/ops/masters.ts'
import { goal, LOCK_NUDGE, otherGoal as other } from './lock-fixture.ts'

async function store() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  return { db, masters: await MasterStore.open(db) }
}

const lightsOf = (m: MasterStore, portal: string, nudge: string) =>
  m.values(portal).nudges[nudge]?.lock.lights

describe('a lock nudge’s lights', () => {
  it('refuses a light another nudge holds, in any master, and keeps one rule per light', async () => {
    const { masters } = await store()
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-1' } } } })
    // The same light again on the same nudge changes nothing.
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-1' } } } })
    expect(lightsOf(masters, 'zorbgoal', LOCK_NUDGE)).toEqual(['bulb-1'])
    // Another portal's nudge: refused, and nothing is written.
    const add = masters.update(other, {
      nudges: { 'zorbother.lockMe': { on: true, lock: { addLight: 'bulb-1' } } },
    })
    await expect(add).rejects.toThrow(new MasterSettingError('that light already has a rule'))
    await masters.refresh()
    expect(masters.values('zorbother').nudges['zorbother.lockMe']).toBeUndefined()
    // Two writes queued together for one free light: one rule, one refusal (cross-process, the
    // 'immediate' transaction and busy_timeout serialise them the same way).
    const both = await Promise.allSettled([
      masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-3' } } } }),
      masters.update(other, { nudges: { 'zorbother.lockMe': { lock: { addLight: 'bulb-3' } } } }),
    ])
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected'])
    await masters.refresh()
    expect(lightsOf(masters, 'zorbgoal', LOCK_NUDGE)).toEqual(['bulb-1', 'bulb-3'])
    // No path writes a whole list, and an id that isn't id-shaped never reaches the store.
    const whole = { nudges: { [LOCK_NUDGE]: { lock: { lights: ['bulb-4'] } } } }
    expect(MasterPatch.safeParse(whole).success).toBe(false)
    const cli = parseMasterArgs([`nudge.${LOCK_NUDGE}.lights=bulb-4`])
    expect(MasterPatch.safeParse(cli).success).toBe(false)
    const odd = parseMasterArgs([`nudge.${LOCK_NUDGE}.addLight=a bulb!`])
    expect(MasterPatch.safeParse(odd).success).toBe(false)
  })

  it('takes the last target off and switches the nudge off in the same write', async () => {
    const { masters } = await store()
    // A light added to a nudge that is off clears a leftover room (decision 1).
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { room: '7' } } } })
    await masters.update(goal, {
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, addLight: 'bulb-1' } } },
    })
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.room).toBeNull()
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-2' } } } })
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { removeLight: 'bulb-1' } } } })
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]).toMatchObject({
      on: true,
      lock: { lights: ['bulb-2'] },
    })
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { removeLight: 'bulb-2' } } } })
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]).toMatchObject({
      on: false,
      lock: { on: true, room: null, lights: [], backAfter: {} },
    })
  })

  it('gives a light added to a rule 5 minutes, and reads an old home’s listed lights as 5 (#674)', async () => {
    const { db, masters } = await store()
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-1' } } } })
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.backAfter).toEqual({ 'bulb-1': 5 })
    // Saved before the minutes, and with an entry out of range or for a light not listed.
    await db.orm.insert(settings).values({
      owner: 'masters',
      key: 'zorbother',
      value: {
        nudges: {
          'zorbother.lockMe': {
            on: true,
            lock: { on: true, lights: ['bulb-7', 'bulb-8'], backAfter: { 'bulb-8': 999, x: 1 } },
          },
        },
      },
      updatedAt: '2030-01-01T00:00:00.000Z',
    })
    await masters.refresh()
    expect(masters.values('zorbother').nudges['zorbother.lockMe']?.lock.backAfter).toEqual({
      'bulb-7': 5,
      'bulb-8': 5,
    })
  })

  it('sets one bulb’s minutes, refuses a light with no rule, and takes the entry off with the rule (#674)', async () => {
    const { masters } = await store()
    const nudge = { [LOCK_NUDGE]: { lock: { addLight: 'bulb-1' } } }
    await masters.update(goal, { nudges: nudge })
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { addLight: 'bulb-2' } } } })
    expect(await masters.setBack('bulb-2', null)).toEqual({ portal: 'zorbgoal', nudge: LOCK_NUDGE })
    expect(await masters.setBack('bulb-9', 15)).toBeNull()
    const back = { [LOCK_NUDGE]: { lock: { setBack: { light: 'bulb-9', minutes: 15 } } } }
    await expect(masters.update(goal, { nudges: back })).rejects.toThrow(/no rule for that light/)
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.backAfter).toEqual({
      'bulb-1': 5,
      'bulb-2': null,
    })
    // Off by removeLight, and off by clearLight: the entry goes with the light.
    await masters.update(goal, { nudges: { [LOCK_NUDGE]: { lock: { removeLight: 'bulb-1' } } } })
    await masters.clearLight('bulb-2')
    await masters.refresh()
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]?.lock.backAfter).toEqual({})
  })

  it('reads an old home’s values, saved before lights, as no lights', async () => {
    const { db, masters } = await store()
    await db.orm.insert(settings).values({
      owner: 'masters',
      key: 'zorbgoal',
      value: { nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, room: '7' } } } },
      updatedAt: '2030-01-01T00:00:00.000Z',
    })
    await masters.refresh()
    expect(masters.values('zorbgoal').nudges[LOCK_NUDGE]).toEqual({
      on: true,
      share: null,
      lock: { on: true, room: '7', lights: [], backAfter: {} },
      saying: null,
      // No owner goals in a home saved before them (ADR-0094).
      goals: {},
    })
  })
})
