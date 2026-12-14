// Silas's light-rule tools (#671, ADR-0037 condition 17): `assistant.lightRules` reads the goals and
// bulbs; `assistant.lightRule` checks a rule as the apply step does and files ONE `nudge`
// proposal with a title built by code, writing no master until the owner's Approve. Synthetic
// portals and lamps only.
import type { ActionContext, PluginDef } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { AssistantActions, proposeAction, type ListedLight } from '../src/assistant/actions.ts'
import type { AssistantStore } from '../src/assistant/store.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { nudgeViews } from '../src/http/routes/nudges.ts'
import { MasterStore } from '../src/masters/masters.ts'
import type { LockWhy } from '../src/nudges/settings.ts'
import { nudgeKind, ruleKind } from '../src/proposals/appliers.ts'
import { ProposalService } from '../src/proposals/service.ts'
import { ProposalStore } from '../src/proposals/store.ts'
import {
  CODE_NUDGE,
  goal,
  goalsPortal,
  LOCK_NUDGE,
  OTHER_NUDGE,
  otherGoal,
} from './lock-fixture.ts'
import { silentLogger } from './helpers.ts'

const NOW = new Date('2030-01-02T08:00:00.000Z')
const EMPTY = { wants: {}, may: {}, nudges: {}, memory: null }

async function setup() {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const masters = await MasterStore.open(db)
  const world = {
    plugins: [goal, otherGoal] as PluginDef[],
    lights: [
      { id: '11', kind: 'color', label: 'Example Lamp', room: 'Example Room' },
      { id: '12', kind: 'ambiance', label: 'Example White', room: null },
      { id: '13', kind: 'color', label: 'Example Desk', room: 'Example Room' },
    ] as ListedLight[] | null,
    lockWhy: null as LockWhy | null,
  }
  const lock = () => Promise.resolve({ action: 'zorblights.lock', why: world.lockWhy })
  const lights = () => Promise.resolve(world.lights)
  const proposals = new ProposalService({
    store: new ProposalStore(db),
    log: silentLogger(),
    timeZone: () => 'UTC',
    now: () => NOW,
  })
  proposals.register('rule', ruleKind({ addRule: () => Promise.reject(new Error('not used')) }))
  proposals.register(
    'nudge',
    nudgeKind({
      plugins: () => world.plugins,
      masters,
      rooms: () => Promise.resolve([]),
      lights,
      lock,
      lockMay: () => Promise.resolve({ action: 'zorblights.lock', portal: 'Zorb', may: 'auto' }),
    }),
  )
  const actions = new AssistantActions({
    store: {} as AssistantStore,
    assistant: () => {
      throw new Error('not used')
    },
    proposals,
    lightRules: {
      plugins: () => world.plugins,
      lights,
      lock,
      // As core wires it: one view per owner goal (ADR-0094).
      nudges: () =>
        nudgeViews(
          { db, plugins: () => world.plugins, masters, timeZone: () => 'UTC', now: () => NOW },
          { goals: true },
        ),
      pending: () => proposals.pending(),
    },
  })
  const run = async (name: string, input: object) => {
    const a = actions.action(name)
    if (a === undefined) throw new Error(`no ${name}`)
    return a.contract.output.parse(
      await a.run(a.contract.input.parse(input), {} as ActionContext),
    ) as Record<string, unknown>
  }
  // "Example Other" already holds the desk lamp.
  await masters.update(otherGoal, {
    wants: { by: '09:00' },
    nudges: { [OTHER_NUDGE]: { on: true, lock: { on: true, addLight: '13' } } },
  })
  return { db, masters, world, proposals, run }
}

describe("Silas's light-rule tools", () => {
  it('reads the goals and the bulbs, each bulb with its rule, and says when lights can’t be listed', async () => {
    const t = await setup()
    const out = await t.run('assistant.lightRules', {})
    expect(out.goals).toEqual([
      {
        nudge: LOCK_NUDGE,
        portal: 'Example Goal',
        goal: 'Example Goal',
        time: null,
        on: false,
        lights: [],
        key: null,
      },
      {
        nudge: CODE_NUDGE,
        portal: 'Example Goal',
        goal: 'Example From Code',
        time: null,
        on: false,
        lights: [],
        key: null,
      },
      {
        nudge: OTHER_NUDGE,
        portal: 'zorbother',
        goal: 'Example Other',
        time: '09:00',
        on: true,
        lights: ['13'],
        key: null,
      },
    ])
    expect(out.bulbs).toEqual([
      { id: '11', name: 'Example Lamp', room: 'Example Room', kind: 'color', rule: null },
      { id: '12', name: 'Example White', room: null, kind: 'ambiance', rule: null },
      { id: '13', name: 'Example Desk', room: 'Example Room', kind: 'color', rule: OTHER_NUDGE },
    ])
    expect(out.note).toBeNull()
    t.world.lights = null
    const none = await t.run('assistant.lightRules', {})
    expect(none.bulbs).toEqual([])
    expect(none.note).toMatch(/can't list its lights/)
    t.db.close()
  })

  it('files one proposal with a code-built title, writes no master, and Approve sets the rule', async () => {
    const t = await setup()
    const out = await t.run('assistant.lightRule', {
      nudge: LOCK_NUDGE,
      time: '10:00',
      light: '11',
    })
    expect(out).toMatchObject({
      state: 'pending',
      line: 'Example Goal by 10:00, or Example Lamp turns red',
    })
    const [row] = await t.proposals.pending()
    expect(row).toMatchObject({
      kind: 'nudge',
      from: 'silas',
      portal: 'zorbgoal',
      title: 'Example Goal by 10:00, or Example Lamp turns red',
      payload: JSON.stringify({ light: '11', nudge: LOCK_NUDGE, time: '10:00' }),
    })
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal')).toEqual(EMPTY)
    expect((await t.proposals.approve(out.id as number, 'telegram')).state).toBe('approved')
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal')).toMatchObject({
      wants: { doneBy: '10:00' },
      nudges: { [LOCK_NUDGE]: { on: true, lock: { on: true, lights: ['11'] } } },
    })
    t.db.close()
  })

  it('refuses an unknown nudge, a missing, white or ruled light, filing nothing', async () => {
    const t = await setup()
    const ok = { nudge: LOCK_NUDGE, time: '10:00', light: '11' }
    // A nudge that holds the owner's goals (ADR-0094): set on the item in its portal, never here.
    t.world.plugins = [
      goal,
      otherGoal,
      goalsPortal('zorbulon', { known: new Set(), done: new Set() }),
    ]
    const cases: [object, string, number][] = [
      [{ ...ok, nudge: 'zorbulon.daily' }, 'bad_goal', 409],
      [{ ...ok, nudge: 'zorbgoal.nope' }, 'not_a_lock_nudge', 409],
      [{ ...ok, nudge: CODE_NUDGE }, 'bad_time', 422],
      [{ ...ok, light: '99' }, 'bad_light', 409],
      [{ ...ok, light: '12' }, 'bad_light', 409],
      [{ ...ok, light: '13' }, 'refused', 409],
    ]
    for (const [input, code, status] of cases) {
      const err = await t.run('assistant.lightRule', input).catch((e: unknown) => e)
      expect(err, code).toMatchObject({ name: 'ActionError', code, status })
      expect((err as Error).message, code).toMatch(/\w/)
    }
    // A lock set to Never, or none to run, refuses before anything is filed (#673).
    for (const why of ['never', 'missing'] as const) {
      t.world.lockWhy = why
      const err = await t.run('assistant.lightRule', ok).catch((e: unknown) => e)
      expect(err, why).toMatchObject({ name: 'ActionError', code: 'lock_not_allowed' })
    }
    expect(await t.proposals.pending()).toEqual([])
    await t.masters.refresh()
    expect(t.masters.values('zorbgoal')).toEqual(EMPTY)
    // A lock that asks first: the proposal says in code's words that approving allows it.
    t.world.lockWhy = 'ask'
    await t.run('assistant.lightRule', ok)
    const [row] = await t.proposals.pending()
    expect(row?.why).toBe(
      'The owner asked Silas for this rule. Approving also lets the lights portal lock a light without asking.',
    )
    t.db.close()
  })

  it('keeps nudge out of assistant.propose, and still refuses a portal off the allow-list', async () => {
    const t = await setup()
    expect(
      proposeAction.input.safeParse({ kind: 'nudge', title: 'x', why: 'y', payload: '{}' }).success,
    ).toBe(false)
    const input = {
      kind: 'nudge',
      title: 'Example Goal by 10:00, or Example Lamp turns red',
      why: 'An example.',
      payload: { nudge: LOCK_NUDGE, time: '10:00', light: '11' },
    }
    await expect(
      t.proposals.propose({ ...input, from: 'portal:zorbulon', portal: 'zorbulon' }, 'portal'),
    ).rejects.toMatchObject({ code: 'invalid_proposal' })
    t.db.close()
  })

  it("lets 3 wait at once, outside Silas's 3 a day of its own ideas", async () => {
    const t = await setup()
    const file = (time: string) =>
      t.run('assistant.lightRule', { nudge: LOCK_NUDGE, time, light: '11' })
    const first = await file('10:00')
    await file('10:01')
    await file('10:02')
    await expect(file('10:03')).rejects.toMatchObject({ code: 'too_many_pending' })
    await t.proposals.reject(first.id as number, 'telegram')
    await file('10:03')
    // Four filed today, and Silas's own idea is still taken.
    const own = { kind: 'rule', from: 'silas', title: 'An example rule', why: 'An example.' }
    await t.proposals.propose({ ...own, payload: { text: 'Be brief.' } }, 'silas')
    t.db.close()
  })
})
