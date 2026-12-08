// A nudge started by a portal's code or an owner's automation (#525, ADR-0033) on a fake clock: it
// climbs its ladder as a timed run does, one run per key, only the portal's own nudges, only
// switched on, at any hour, and the budget holds it back. Synthetic portals, keys and times only.
import {
  defineEvent,
  EventId,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
  type MasterNudge,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { nudgeOutcomes, nudges } from '../src/db/schema/core.ts'
import { stepActionFits, type NudgeSettingsPatch } from '../src/nudges/settings.ts'
import { testApp, type TestApp } from './helpers.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T09:00:00.000Z`)
const at = (hhmm: string, day = DAY) => {
  clock = new Date(`${day}T${hhmm}:00.000Z`)
}

const nudge = (name: string, extra: Partial<MasterNudge> = {}): MasterNudge => ({
  name,
  title: 'Zorb',
  description: 'A synthetic nudge.',
  text: 'Time to **zorb**.',
  ...extra,
})
const ding = defineEvent({
  topic: 'zorbulon.ding',
  description: 'It dinged.',
  payload: z.object({}),
})
const pinged = defineEvent({
  topic: 'zorbulon.pinged',
  description: 'A subject was pinged.',
  payload: z.object({ subject: EventId }),
})
const portal = (id: string, nudges: MasterNudge[], extra: object = {}) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: 'Example Portal',
      version: '0.1.0',
      description: 'A test portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({ nudges, ...extra }),
    }),
    ...(id === 'zorbulon' ? { events: [ding, pinged] } : {}),
    knows: { dailyLine: () => null },
  })
const zorbulon = portal(
  'zorbulon',
  [
    nudge('zorbulon.water', { resolveOn: { topic: ding.topic } }),
    // A day-long window: only its day's end can end it unsent.
    nudge('zorbulon.stand', { window: 1440 }),
    // Resolved only for the subject its event names (#514).
    nudge('zorbulon.ping', { resolveOn: { topic: pinged.topic, key: 'subject' } }),
  ],
  { learns: { memory: false, outcomes: ['zorbulon.stand'] } },
)
const glim = portal('glim', [nudge('glim.blink')])

async function setup(
  settings: NudgeSettingsPatch = {},
  opts: { automations?: boolean } = {},
): Promise<TestApp> {
  const t = await testApp({ plugins: [zorbulon, glim], nudges: true, now: () => clock, ...opts })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  await t.nudgeSettings?.update(settings, stepActionFits(t.host), clock)
  await t.masters.update(zorbulon, {
    nudges: { 'zorbulon.water': { on: true }, 'zorbulon.stand': { on: true } },
  })
  return t
}
const ctxOf = (t: TestApp, id = 'zorbulon') => t.host.context(id, new AbortController().signal)
const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))
const runs = (t: TestApp) => t.db.orm.select().from(nudges).orderBy(nudges.id)
const sent = (t: TestApp) => t.fakeTelegram.delivered

beforeEach(() => {
  at('09:00')
})

describe('ctx.nudges.start', () => {
  it('starts a run that climbs its ladder like a timed one; the same key answers running', async () => {
    const t = await setup()
    const { nudges: own } = ctxOf(t)
    expect(await own.start('zorbulon.water', 'zorb-1')).toEqual({ started: true })
    expect(await own.start('zorbulon.water', 'zorb-1')).toEqual({
      started: false,
      reason: 'running',
    })
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(JSON.stringify(sent(t)[0])).toMatch(/Done.*Snooze.*Not today/)
    for (const hhmm of ['09:20', '09:45']) {
      at(hhmm)
      await tick(t)
    }
    expect(sent(t)).toHaveLength(2)
    await t.nudges?.resolveBy(ding.topic)
    expect(await runs(t)).toMatchObject([
      { key: 'zorb-1', day: DAY, state: 'ended', outcome: 'acted', endedBy: 'event' },
    ])
    // One run per key and day: a key that already ran today answers so and starts nothing.
    expect(await own.start('zorbulon.water', 'zorb-1')).toEqual({ started: false, reason: 'ended' })
    expect(await runs(t)).toHaveLength(1)
  })

  it("refuses another portal's nudge", async () => {
    const t = await setup()
    await t.masters.update(glim, { nudges: { 'glim.blink': { on: true } } })
    await expect(ctxOf(t).nudges.start('glim.blink', 'zorb-1')).rejects.toThrow(
      /can't start "glim.blink"/,
    )
    expect(await runs(t)).toEqual([])
  })

  it('answers off for a nudge the owner has off, and inserts and sends nothing', async () => {
    const t = await setup()
    expect(await ctxOf(t, 'glim').nudges.start('glim.blink', 'zorb-1')).toEqual({
      started: false,
      reason: 'off',
    })
    await tick(t)
    expect(await runs(t)).toEqual([])
    expect(sent(t)).toEqual([])
  })

  it('a run started at night goes at once; the budget holds one back; one held all day ends unsent', async () => {
    const night = await setup()
    at('02:00')
    expect(await ctxOf(night).nudges.start('zorbulon.water', 'zorb-1')).toEqual({ started: true })
    await tick(night)
    expect(sent(night)).toHaveLength(1)

    at('09:00')
    const budget = await setup({ daily: 1 })
    const { nudges: own } = ctxOf(budget)
    expect(await own.start('zorbulon.water', 'zorb-1')).toEqual({ started: true })
    await tick(budget)
    expect(await own.start('zorbulon.stand', 'zorb-2')).toEqual({ started: true, held: 'budget' })
    at('10:00')
    await tick(budget)
    expect(sent(budget)).toHaveLength(1)
    at('00:00', '2030-01-03')
    await tick(budget)
    const [, held] = await runs(budget)
    expect(held).toMatchObject({ state: 'ended', endedBy: 'window', counted: false })
    const [tracked] = await budget.db.orm
      .select()
      .from(nudgeOutcomes)
      .where(eq(nudgeOutcomes.name, 'zorbulon.stand'))
    expect(tracked).toMatchObject({ day: DAY, held: 'budget', outcome: null, steps: 0 })
    expect(sent(budget)).toHaveLength(1)
  })

  it('an event with resolveOn.key ends only the runs its field names', async () => {
    const t = await setup()
    await t.masters.update(zorbulon, { nudges: { 'zorbulon.ping': { on: true } } })
    const { nudges: own } = ctxOf(t)
    for (const key of ['zorb-a/09', 'zorb-a/14', 'zorb-ab/09', 'zorb-b']) {
      expect(await own.start('zorbulon.ping', key)).toMatchObject({ started: true })
    }
    await t.nudges?.resolveBy(pinged.topic, { subject: 'zorb-a' })
    await t.nudges?.resolveBy(pinged.topic, {})
    const state = Object.fromEntries((await runs(t)).map((r) => [r.key, r.state]))
    expect(state).toEqual({
      'zorb-a/09': 'ended',
      'zorb-a/14': 'ended',
      'zorb-ab/09': 'open',
      'zorb-b': 'open',
    })
    // Published on the bus, as the portal's code sends it.
    t.bus.publish(pinged.topic, { subject: 'zorb-b' }, { retain: false })
    await vi.waitFor(async () => {
      expect((await runs(t)).find((r) => r.key === 'zorb-b')?.state).toBe('ended')
    })
  })
})

describe('ctx.nudges.end', () => {
  it('ends its own open run as dismissed, at once; no open run answers false', async () => {
    const t = await setup()
    const { nudges: own } = ctxOf(t)
    expect(await own.start('zorbulon.stand', 'zorb-1')).toEqual({ started: true })
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(await own.end('zorbulon.stand', 'zorb-2')).toBe(false)
    expect(await own.end('zorbulon.stand', 'zorb-1')).toBe(true)
    expect(await runs(t)).toMatchObject([
      { key: 'zorb-1', state: 'ended', outcome: 'dismissed', endedBy: 'portal' },
    ])
    const [tracked] = await t.db.orm.select().from(nudgeOutcomes)
    expect(tracked).toMatchObject({ name: 'zorbulon.stand', outcome: 'dismissed' })
    expect(await own.end('zorbulon.stand', 'zorb-1')).toBe(false)
  })

  it("refuses another portal's nudge", async () => {
    const t = await setup()
    await expect(ctxOf(t).nudges.end('glim.blink', 'zorb-1')).rejects.toThrow(/its own nudges/)
  })
})

describe("an automation's nudge action", () => {
  it('starts a switched-on nudge once a day, and fails the run for one that is off', async () => {
    const t = await setup({}, { automations: true })
    const make = async (slug: string, name: string) =>
      (
        await t.automations?.create({
          slug,
          title: 'Zorb start',
          on: true,
          spec: {
            trigger: { event: ding.topic },
            actions: [{ nudge: { name } }],
            cooldownSeconds: 0,
          },
        })
      )?.id ?? ''
    const on = await make('zorbOn', 'zorbulon.stand')
    const off = await make('zorbOff', 'glim.blink')
    for (let i = 0; i < 2; i++) {
      t.bus.publish(ding.topic, {}, { retain: false })
      await t.delivery?.idle()
      await t.automations?.idle()
    }
    // One run for the day, keyed by the automation's id and the day; the second answered running.
    expect(await runs(t)).toMatchObject([
      { name: 'zorbulon.stand', key: `${on}:${DAY}`, state: 'open' },
    ])
    const log = async (id: string) =>
      (await t.automations?.runs(id))?.map((r) => [
        r.outcome,
        r.actions.map((a) => `${a.name} ${a.outcome}`),
      ])
    expect(await log(on)).toEqual([
      ['done', ['zorbulon.stand running']],
      ['done', ['zorbulon.stand ok']],
    ])
    expect((await log(off))?.[0]).toEqual(['failed', ['glim.blink nudge_off']])
  })
})
