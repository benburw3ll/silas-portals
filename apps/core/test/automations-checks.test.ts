// A rule asks a portal about now (ADR-0088, #1414): the `check` condition, against a synthetic
// portal and a fake clock. Each test is one of the issue's "Done when" items; every name and
// value is invented.
import {
  ActionError,
  AutomationSpec,
  defineAction,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  CHECK_AS_OF_NOW,
  MAX_CHECK_ROUNDS_PER_MINUTE,
  type AutomationEngine,
} from '../src/automations/engine.ts'
import { summarize } from '../src/automations/summary.ts'
import { CHECK_NOT_ASKED } from '../src/automations/when.ts'
import { testApp, type TestApp } from './helpers.ts'

const rang = defineEvent({
  topic: 'zorbulon.rang',
  description: 'Sent when a synthetic bell rings.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const fed = defineEvent({
  topic: 'zorbulon.fed',
  description: 'Sent when the synthetic pet is fed.',
  payload: z.object({ pet: EventId }),
  retain: false,
})
const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Sets a synthetic lamp.',
  input: z.object({ lamp: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const wipe = defineAction({
  name: 'zorbulon.wipe',
  description: 'Wipes the synthetic lamp list.',
  input: z.object({}),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const pets = defineAction({
  name: 'zorbulon.pets',
  description: 'The synthetic pets.',
  input: z.object({}),
  output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
  mutates: false,
})
/** The check: whether a synthetic pet is still hungry today. `meals` is left out when unknown. */
const hungry = defineAction({
  name: 'zorbulon.hungry',
  label: 'The pet',
  description: 'Whether a synthetic pet still waits for its meal today.',
  input: z.object({ pet: z.string() }),
  output: z.object({ hungry: z.boolean(), meals: z.number().optional() }),
  check: true,
})
/** A check that never answers inside its own 40 ms. */
const stuck = defineAction({
  name: 'zorbulon.stuck',
  label: 'The stuck pet',
  description: 'A synthetic check that never answers.',
  input: z.object({}),
  output: z.object({ hungry: z.boolean() }),
  check: true,
  timeoutMs: 40,
})

let clock = new Date('2026-03-20T07:00:00.000Z')
const now = () => clock
const later = (minutes: number) => {
  clock = new Date(clock.getTime() + minutes * 60_000)
}

/** What the synthetic portal answers and what it was asked. */
const pet = { hungry: false, meals: 2 as number | undefined, fails: false }
const asked: string[] = []
const glows: string[] = []
/** While set, the check answers only once it settles, so an event can come during the asking. */
let held: Promise<undefined> | null = null

const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      may: { 'zorbulon.hungry': 'auto' },
      // What the check reads is health data, so the owner's consent can keep it from the AI.
      knows: {
        data: [
          {
            name: 'zorbulon_meals',
            kind: 'table',
            about: 'Invented meals of a synthetic pet',
            granularity: 'moment',
            class: 'health',
            readBy: ['zorbulon.hungry'],
          },
        ],
      },
    }),
  }),
  events: [rang, fed],
  actions: [
    implement(glow, ({ lamp }) => {
      glows.push(lamp)
      return { ok: true }
    }),
    implement(wipe, () => ({ ok: true })),
    implement(pets, () => ({ choices: [{ id: 'p1', label: 'Example Pet' }] })),
    implement(hungry, async (input) => {
      asked.push(input.pet)
      if (held !== null) await held
      if (pet.fails) throw new ActionError('pet_away', 'The synthetic pet is away.')
      return { hungry: pet.hungry, ...(pet.meals === undefined ? {} : { meals: pet.meals }) }
    }),
    implement(stuck, () => new Promise<never>(() => undefined)),
  ],
})

async function app(): Promise<TestApp & { engine: AutomationEngine }> {
  asked.length = 0
  glows.length = 0
  held = null
  Object.assign(pet, { hungry: false, meals: 2, fails: false })
  clock = new Date('2026-03-20T07:00:00.000Z')
  const t = await testApp({ plugins: [zorbulon], now, automations: true })
  if (t.automations === undefined) throw new Error('no engine')
  return { ...t, engine: t.automations }
}

const settle = async (t: TestApp) => {
  for (let i = 0; i < 20; i++) {
    await t.delivery?.idle()
    await t.automations?.idle()
  }
}

const tick = async (t: TestApp & { engine: AutomationEngine }) => {
  await t.engine.tick(clock)
  await settle(t)
}

const ring = async (t: TestApp) => {
  t.bus.publish('zorbulon.rang', { bell: 'front' }, { retain: false })
  await settle(t)
}

const create = (t: TestApp, body: unknown) =>
  t.call('POST', '/v1/automations', { token: t.admin, body })

const isHungry = { check: 'zorbulon.hungry', input: { pet: { param: 'pet' } }, path: 'hungry' }
const petParam = { pet: { type: 'choice', label: 'Pet', from: 'zorbulon.pets' } }
const lamp = (name: string) => ({ call: 'zorbulon.glow', input: { lamp: name } })

/** "At 07:30, if the chosen pet is still hungry: glow." */
const atHalfPast = {
  trigger: { at: '07:30' },
  conditions: [{ ...isHungry, op: 'eq', value: true }],
  actions: [lamp('bowl')],
  params: petParam,
}
/** "When the bell rings, if …: glow", with no cooldown so each ring is its own trigger. */
const onRing = (conditions: unknown[], more: object = {}) => ({
  trigger: { event: 'zorbulon.rang' },
  conditions,
  actions: [lamp('bowl')],
  cooldownSeconds: 0,
  maxRunsPerHour: 120,
  ...more,
})

const skips = async (t: TestApp & { engine: AutomationEngine }, id: string) => {
  await t.engine.flushSkips()
  const view = await t.engine.get(id)
  return { condition: view?.skips.condition, last: view?.lastSkipReason }
}

describe('a check condition (ADR-0088)', () => {
  it('runs an `at` rule when its check holds and skips it as `condition` when it does not, with no run row', async () => {
    const t = await app()
    const made = await create(t, {
      slug: 'bowl',
      title: 'Bowl',
      on: true,
      params: { pet: 'p1' },
      spec: atHalfPast,
    })
    expect(made.status).toBe(201)
    later(30)
    await tick(t)
    // Asked with the param filled in; the pet was fed, so nothing ran and nothing was logged.
    expect(asked).toEqual(['p1'])
    expect(glows).toEqual([])
    expect(await t.engine.runs('core.bowl')).toEqual([])
    expect(await skips(t, 'core.bowl')).toEqual({ condition: 1, last: 'condition' })

    pet.hungry = true
    later(24 * 60)
    await tick(t)
    expect(asked).toEqual(['p1', 'p1'])
    expect(glows).toEqual(['bowl'])
    expect((await t.engine.runs('core.bowl')).map((r) => r.outcome)).toEqual(['done'])
    // Its words come from the check's label, and never hold what the portal answered.
    expect(summarize(AutomationSpec.parse(atHalfPast), t.engine.targets)).toBe(
      'At 07:30, if the pet (Pet) says hungry: zorbulon glow',
    )
  })

  it('reads false a check that throws, times out, is set to Never or misses its path, and refuses a write named as a check', async () => {
    const t = await app()
    pet.hungry = true
    const rule = (slug: string, conditions: unknown[]) =>
      create(t, {
        slug,
        title: slug,
        on: true,
        params: { pet: 'p1' },
        spec: onRing(conditions, { params: petParam }),
      })
    expect((await rule('plain', [{ ...isHungry, op: 'eq', value: true }])).status).toBe(201)
    // `meals` is in the answer's shape, so it saves; an answer without it is no answer.
    expect(
      (await rule('meals', [{ ...isHungry, path: 'meals', op: 'gte', value: 0 }])).status,
    ).toBe(201)
    const slow = await create(t, {
      slug: 'slow',
      title: 'slow',
      on: true,
      spec: onRing([{ check: 'zorbulon.stuck', path: 'hungry', op: 'eq', value: true }]),
    })
    expect(slow.status).toBe(201)

    // All well: the two that can answer run, the stuck one times out.
    await ring(t)
    expect(glows).toEqual(['bowl', 'bowl'])
    expect(await skips(t, 'core.slow')).toEqual({ condition: 1, last: 'condition' })

    // It throws, then its field is missing, then the owner sets it to Never.
    pet.fails = true
    await ring(t)
    expect(glows).toHaveLength(2)
    pet.fails = false
    pet.meals = undefined
    await ring(t)
    expect(glows).toHaveLength(3)
    expect((await skips(t, 'core.meals')).condition).toBe(2)
    pet.meals = 2
    await t.masters.update(zorbulon, { may: { 'zorbulon.hungry': 'never' } })
    const before = asked.length
    await ring(t)
    expect(glows).toHaveLength(3)
    expect(asked).toHaveLength(before)

    // A write, a read that is no check, and a path its answer doesn't have: each names its field.
    const refused = async (condition: unknown) => {
      const res = await create(t, { slug: 'nope', title: 'Nope', spec: onRing([condition]) })
      expect(res.status).toBe(400)
      return ((await res.json()) as { problems: string[] }).problems
    }
    const says = { path: 'ok', op: 'eq', value: true }
    expect(await refused({ check: 'zorbulon.wipe', ...says })).toEqual([
      'conditions.0.check: "zorbulon.wipe" changes something',
    ])
    expect(await refused({ check: 'zorbulon.glow', input: { lamp: 'x' }, ...says })).toEqual([
      'conditions.0.check: "zorbulon.glow" isn\'t a check',
    ])
    expect(await refused({ check: 'zorbulon.stuck', path: 'mood', op: 'eq', value: 1 })).toEqual([
      'conditions.0.path: "mood" isn\'t in "zorbulon.stuck"\'s answer',
    ])
    expect(await refused({ check: 'zorbulon.hungry', ...says, path: 'hungry' })).toEqual([
      expect.stringMatching(/^conditions\.0\.input\.pet: /) as unknown,
    ])
  })

  it('leaves a parked run and the cooldown as they were when its check is false', async () => {
    const t = await app()
    pet.hungry = true
    const made = await create(t, {
      slug: 'hold',
      title: 'Hold',
      on: true,
      params: { pet: 'p1' },
      spec: {
        trigger: { event: 'zorbulon.rang' },
        conditions: [{ ...isHungry, op: 'eq', value: true }],
        actions: [
          lamp('red'),
          { wait: { minutes: 60, until: { event: 'zorbulon.fed' }, onEvent: 'continue' } },
          lamp('back'),
        ],
        params: petParam,
        cooldownSeconds: 600,
      },
    })
    expect(made.status).toBe(201)
    const parked = () => t.db.sqlite.prepare('SELECT step FROM automation_waits').all()
    await ring(t)
    expect(glows).toEqual(['red'])
    expect(parked()).toHaveLength(1)

    // Past the cooldown the pet is fed: the trigger is skipped, and the parked run still waits.
    pet.hungry = false
    later(11)
    await ring(t)
    expect(glows).toEqual(['red'])
    expect(parked()).toHaveLength(1)
    expect(await skips(t, 'core.hold')).toEqual({ condition: 1, last: 'condition' })
    // No cooldown was used by the skip: hungry again a minute on, it runs and replaces the run.
    pet.hungry = true
    later(1)
    await ring(t)
    expect(glows).toEqual(['red', 'red'])
    // What the first run waited for still ends the one that replaced it.
    t.bus.publish('zorbulon.fed', { pet: 'p1' }, { retain: false })
    await settle(t)
    expect(glows).toEqual(['red', 'red', 'back'])
    expect(parked()).toEqual([])
  })

  it('carries a parked run on when the event it waits for is also the one that asks its check', async () => {
    const t = await app()
    pet.hungry = true
    const made = await create(t, {
      slug: 'again',
      title: 'Again',
      on: true,
      params: { pet: 'p1' },
      spec: {
        trigger: { event: 'zorbulon.fed' },
        conditions: [{ ...isHungry, op: 'eq', value: true }],
        actions: [
          lamp('red'),
          { wait: { minutes: 60, until: { event: 'zorbulon.fed' }, onEvent: 'continue' } },
          lamp('back'),
        ],
        params: petParam,
        cooldownSeconds: 0,
      },
    })
    expect(made.status).toBe(201)
    const feed = async () => {
      t.bus.publish('zorbulon.fed', { pet: 'p1' }, { retain: false })
      await settle(t)
    }
    await feed()
    expect(glows).toEqual(['red'])
    // Fed for good: the same event asks the check (false now) and ends the wait, with no tick.
    pet.hungry = false
    later(1)
    await feed()
    expect(glows).toEqual(['red', 'back'])
    expect(t.db.sqlite.prepare('SELECT step FROM automation_waits').all()).toEqual([])
    expect((await t.engine.runs('core.again')).map((r) => r.outcome)).toEqual(['done'])
  })

  it('carries a parked run on when the asking ends, if the event it waits for came meanwhile', async () => {
    const t = await app()
    pet.hungry = true
    const made = await create(t, {
      slug: 'during',
      title: 'During',
      on: true,
      params: { pet: 'p1' },
      spec: {
        trigger: { event: 'zorbulon.rang' },
        conditions: [{ ...isHungry, op: 'eq', value: true }],
        actions: [
          lamp('red'),
          { wait: { minutes: 60, until: { event: 'zorbulon.fed' }, onEvent: 'continue' } },
          lamp('back'),
        ],
        params: petParam,
        cooldownSeconds: 0,
      },
    })
    expect(made.status).toBe(201)
    await ring(t)
    expect(glows).toEqual(['red'])

    // A new ring asks the check; the pet is fed a second in, before the portal answers.
    pet.hungry = false
    later(5)
    const answer = Promise.withResolvers<undefined>()
    held = answer.promise
    t.bus.publish('zorbulon.rang', { bell: 'front' }, { retain: false })
    await vi.waitFor(() => {
      expect(asked).toHaveLength(2)
    })
    clock = new Date(clock.getTime() + 1_000)
    t.bus.publish('zorbulon.fed', { pet: 'p1' }, { retain: false })
    await t.delivery?.idle()
    answer.resolve(undefined)
    await settle(t)
    // The check was false, and the parked run carried on with no tick.
    expect(glows).toEqual(['red', 'back'])
    expect(t.db.sqlite.prepare('SELECT step FROM automation_waits').all()).toEqual([])
  })

  it('skips the trigger past its asks of a minute without calling the portal', async () => {
    const t = await app()
    const made = await create(t, {
      slug: 'often',
      title: 'Often',
      on: true,
      params: { pet: 'p1' },
      spec: onRing([{ ...isHungry, op: 'eq', value: true }], { params: petParam }),
    })
    expect(made.status).toBe(201)
    for (let i = 0; i < MAX_CHECK_ROUNDS_PER_MINUTE + 1; i++) await ring(t)
    expect(asked).toHaveLength(MAX_CHECK_ROUNDS_PER_MINUTE)
    expect((await skips(t, 'core.often')).condition).toBe(MAX_CHECK_ROUNDS_PER_MINUTE + 1)
    // A minute on it asks again.
    later(1)
    await ring(t)
    expect(asked).toHaveLength(MAX_CHECK_ROUNDS_PER_MINUTE + 1)
  })

  it("shows the check's reading in the admin's dry run, and asks no portal for any other", async () => {
    const t = await app()
    pet.hungry = true
    const spec = atHalfPast
    const params = { pet: 'p1' }
    // The admin's dry run (the hub's and the CLI's) asks the check.
    expect(await t.engine.dryRun({ spec, params, ask: true })).toMatchObject({
      conditions: [{ at: 'conditions.0', holds: true, value: true }],
      verdict: { fires: true },
    })
    pet.hungry = false
    // A time trigger is looked at its next time, but the portal answers for now.
    expect(await t.engine.dryRun({ spec, params, ask: true })).toMatchObject({
      conditions: [{ holds: false, value: false, why: CHECK_AS_OF_NOW }],
      verdict: { fires: false, reason: `condition 1 is false (${CHECK_AS_OF_NOW})` },
    })
    // Silas's preview and a portal body's check: nobody is asked, and nothing of the answer shows.
    const before = asked.length
    const quiet = await t.engine.dryRun({ spec, params })
    expect(asked).toHaveLength(before)
    expect(quiet).toMatchObject({
      conditions: [{ holds: false, why: CHECK_NOT_ASKED }],
      verdict: { fires: true, checks: 'unasked' },
    })
    expect(quiet.conditions[0]).not.toHaveProperty('value')
  })

  it("keeps a rule's runs and skips from Silas when the owner keeps what its check reads from the AI", async () => {
    const t = await app()
    pet.hungry = true
    const made = await create(t, {
      slug: 'bowl',
      title: 'Bowl',
      on: true,
      params: { pet: 'p1' },
      spec: onRing([{ ...isHungry, op: 'eq', value: true }], { params: petParam }),
    })
    expect(made.status).toBe(201)
    await ring(t)
    expect(glows).toEqual(['bowl'])
    const silas = async (action: 'list' | 'show') => {
      const res = await t.host.call('assistant.automations', { action, n: 1 })
      return res.ok ? (res.output as Record<string, unknown>) : null
    }
    // While its class may reach the AI, Silas reads when it ran, as for any rule.
    expect(await silas('show')).toMatchObject({
      automation: { lastRun: { outcome: 'done' }, runs: [{ outcome: 'done' }] },
    })

    const off = await t.call('PATCH', '/v1/consent', {
      token: t.admin,
      body: { class: 'health', destination: 'ai', allowed: false },
    })
    expect(off.status).toBe(200)
    // When it ran says when the pet was hungry: the rule itself stays readable, its runs do not.
    const shown = (await silas('show'))?.automation as Record<string, unknown>
    expect(shown).toMatchObject({ title: 'Bowl', on: true, lastRun: null, values: { pet: 'p1' } })
    expect(shown.leftOut).toBe('its runs and skips: the owner keeps its kind of data from the AI')
    expect(shown).not.toHaveProperty('runs')
    expect(shown).not.toHaveProperty('skips')
    expect(await silas('list')).toMatchObject({
      automations: [{ lastRun: null, leftOut: shown.leftOut }],
    })
  })
})
