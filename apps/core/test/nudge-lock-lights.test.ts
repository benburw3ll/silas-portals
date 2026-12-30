// A lock nudge's lights in the engine (ADR-0037 decision 7, condition 12): the lock step sends the
// lights under one key, recorded on the run's row before the call; a pending lock goes again to
// the recorded lights, never today's; deleting a light's rule while it is red ends the run and
// releases it. The pause (ADR-0097) lets every held light go and starts no lock until the owner
// resumes. A synthetic lights portal on a fake clock; invented ids only.
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { PAUSE_LIGHTS_ACTION } from '../src/assistant/prompt.ts'
import { nudges } from '../src/db/schema/core.ts'
import { stepActionFits } from '../src/nudges/settings.ts'
import { toolName } from '../src/plugins/tools.ts'
import { fakeLights } from '../../../plugins/example/server/lights.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'
import { script, use } from './outside-door.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T10:00:00.000Z`)
const KEY = `example.noteDue:${DAY}`

/** What each lock call saw: its input, and the run's row as it was when the call came. */
const calls: { input: unknown; row: unknown }[] = []
const unlocks: unknown[] = []
let probe: () => Promise<unknown> = () => Promise.resolve(null)

/**
 * "Zorblamp": a lights portal whose lock takes single lights beside a room; "Zorbback" takes
 * each light's come-back minutes too (#674).
 */
const lampOf = (id: string, back: boolean) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: id,
      version: '0.0.0',
      description: 'A synthetic lights portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({}),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.lock`,
          description: 'test',
          input: z.object({
            room: EventId.optional(),
            lights: z.array(EventId).min(1).max(50).optional(),
            key: z.string().min(1),
            fadeMinutes: z.int(),
            colour: z.string(),
            ...(back
              ? { backAfter: z.record(EventId, z.int().min(0).max(120).nullable()).optional() }
              : {}),
          }),
          output: z.object({ locked: z.boolean() }),
          mutates: true,
          tool: false,
        }),
        async (input) => {
          calls.push({ input, row: await probe() })
          return { locked: true }
        },
      ),
      implement(
        defineAction({
          name: `${id}.unlock`,
          description: 'test',
          input: z.object({ key: z.string().min(1) }),
          output: z.object({ released: z.boolean() }),
          mutates: true,
          tool: false,
        }),
        (input) => {
          unlocks.push(input)
          return { released: true }
        },
      ),
    ],
  })
const lamp = lampOf('zorblamp', false)
const backLamp = lampOf('zorbback', true)

const row = async (t: TestApp) =>
  (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'example.noteDue')))[0]
const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))

async function setup(lockAction = 'zorblamp.lock', respond?: FakeResponder): Promise<TestApp> {
  const t = await testApp({
    plugins: [examplePlugin, lamp, backLamp],
    nudges: true,
    now: () => clock,
    // Silas's pause tool, only where a test scripts him.
    ...(respond === undefined ? {} : { respond, lockPause: true }),
  })
  const unlockAction = lockAction.startsWith('example.')
    ? 'example.fakeUnlock'
    : lockAction.replace(/\.lock$/, '.unlock')
  await t.nudgeSettings?.update({ lockAction, unlockAction }, stepActionFits(t.host), clock)
  await t.masters.update(lamp, { may: { 'zorblamp.lock': 'auto' } })
  await t.masters.update(backLamp, { may: { 'zorbback.lock': 'auto' } })
  await t.masters.update(examplePlugin, {
    wants: { noteBy: '10:00' },
    may: { 'example.fakeLock': 'auto' },
    nudges: { 'example.noteDue': { on: true, lock: { on: true, addLight: 'bulb-1' } } },
  })
  await t.masters.update(examplePlugin, {
    nudges: { 'example.noteDue': { lock: { addLight: 'bulb-2' } } },
  })
  probe = () => row(t)
  return t
}

beforeEach(() => {
  calls.length = 0
  unlocks.length = 0
  fakeLights.reset()
  clock = new Date(`${DAY}T10:00:00.000Z`)
})

describe('a lock step with lights', () => {
  it('sends the lights under one key, recorded first, and resends to the recorded ones', async () => {
    const t = await setup()
    await tick(t)
    const sent = { lights: ['bulb-1', 'bulb-2'], key: KEY, fadeMinutes: 10, colour: '#ff0000' }
    expect(calls).toEqual([
      {
        input: sent,
        row: expect.objectContaining({
          lockOpen: true,
          lockPending: true,
          lockRoom: null,
          lockLights: '["bulb-1","bulb-2"]',
        }) as unknown,
      },
    ])
    // A crash before the answer: the next tick sends again to the recorded lights, though a
    // light has been added since (which ends nothing).
    await t.masters.update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { addLight: 'bulb-3' } } },
    })
    await t.db.orm.update(nudges).set({ lockPending: true })
    clock = new Date(`${DAY}T10:01:00.000Z`)
    await tick(t)
    expect(calls.map((c) => c.input)).toEqual([sent, sent])
    expect(await row(t)).toMatchObject({ state: 'open', lockOpen: true, lockPending: false })
  })

  it('ends the run and unlocks when a light’s or the room’s rule is deleted while red', async () => {
    const t = await setup()
    await tick(t)
    await t.masters.update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { removeLight: 'bulb-1' } } },
    })
    clock = new Date(`${DAY}T10:05:00.000Z`)
    await tick(t)
    expect(await row(t)).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'off' })
    expect(unlocks).toEqual([{ key: KEY }])
    // A room rule deleted while red, the nudge kept on by its lights, ends its run too.
    unlocks.length = 0
    const r = await setup()
    await r.masters.update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { room: 'room-1' } } },
    })
    clock = new Date(`${DAY}T10:00:00.000Z`)
    await tick(r)
    await r.masters.update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { room: null } } },
    })
    clock = new Date(`${DAY}T10:05:00.000Z`)
    await tick(r)
    expect(await row(r)).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'off' })
    expect(unlocks).toEqual([{ key: KEY }])
  })

  it('runs a lock action that doesn’t declare backAfter without it (#674)', async () => {
    const t = await setup()
    await tick(t)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.input).not.toHaveProperty('backAfter')
    expect(await row(t)).toMatchObject({ lockOpen: true, lockPending: false })
  })

  it('sends each light’s minutes to a lock action that declares backAfter, the values’ as they are on a resend (#674)', async () => {
    const t = await setup('zorbback.lock')
    await t.masters.setBack('bulb-2', null)
    await tick(t)
    const sent = {
      lights: ['bulb-1', 'bulb-2'],
      backAfter: { 'bulb-1': 5, 'bulb-2': null },
      key: KEY,
      fadeMinutes: 10,
      colour: '#ff0000',
    }
    expect(calls.map((c) => c.input)).toEqual([sent])
    // A resend after a restart takes the minutes as they are then; the recorded lights only.
    await t.masters.setBack('bulb-1', 30)
    await t.db.orm.update(nudges).set({ lockPending: true })
    clock = new Date(`${DAY}T10:01:00.000Z`)
    await tick(t)
    expect(calls[1]?.input).toEqual({ ...sent, backAfter: { 'bulb-1': 30, 'bulb-2': null } })
  })

  it('gives a lock action that takes a room only the room, and skips one with no room', async () => {
    const t = await setup('example.fakeLock')
    await tick(t)
    expect(fakeLights.calls).toEqual([])
    expect(await row(t)).toMatchObject({ state: 'open', lockOpen: false })
    const r = await setup('example.fakeLock')
    await r.masters.update(examplePlugin, {
      nudges: { 'example.noteDue': { lock: { room: 'room-1' } } },
    })
    await tick(r)
    expect(fakeLights.calls.map((c) => c.input)).toEqual([
      { room: 'room-1', key: KEY, fadeMinutes: 10, colour: '#ff0000' },
    ])
  })
})

describe('the pause of the lock rules (ADR-0097)', () => {
  const rows = (t: TestApp) =>
    t.db.orm.select().from(nudges).where(eq(nudges.name, 'example.noteDue')).orderBy(nudges.id)

  it('lets a red light go at once, and the rule applies again from its next deadline', async () => {
    const t = await setup()
    await tick(t)
    expect(await row(t)).toMatchObject({ state: 'open', locks: true, lockOpen: true })
    clock = new Date(`${DAY}T10:05:00.000Z`)
    await t.nudgeSettings?.setPaused(true, clock)
    expect(await t.nudges?.pauseLocks()).toBe(1)
    expect(await row(t)).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'off' })
    expect(unlocks).toEqual([{ key: KEY }])
    // Resumed the same day: that deadline has had its run, so no light turns red for it.
    await t.nudgeSettings?.setPaused(false, clock)
    clock = new Date(`${DAY}T11:00:00.000Z`)
    await tick(t)
    expect(calls).toHaveLength(1)
    // The next day's deadline holds the lights again.
    clock = new Date('2030-01-03T10:00:00.000Z')
    await tick(t)
    expect(calls).toHaveLength(2)
    expect((await rows(t)).at(-1)).toMatchObject({ state: 'open', locks: true, lockOpen: true })
  })

  it('starts a run with no lock while paused, and a resume turns no light red for it', async () => {
    const t = await setup()
    await t.nudgeSettings?.setPaused(true, clock)
    await tick(t)
    expect(calls).toEqual([])
    expect(await row(t)).toMatchObject({ state: 'open', locks: false, lockOpen: false })
    await t.nudgeSettings?.setPaused(false, clock)
    clock = new Date(`${DAY}T10:30:00.000Z`)
    await tick(t)
    expect(calls).toEqual([])
    expect(await rows(t)).toHaveLength(1)
  })

  it('turns no light red when the pause lands while a tick is under way', async () => {
    const t = await setup()
    const store = t.nudgeSettings
    if (store === undefined) throw new Error('no settings')
    const read = store.get.bind(store)
    let reads = 0
    // The pause is written right after the tick read its settings, before its lock step.
    vi.spyOn(store, 'get').mockImplementation(async () => {
      const s = await read()
      if (++reads === 1) await store.setPaused(true, clock)
      return s
    })
    await tick(t)
    expect(calls).toEqual([])
    expect(await row(t)).toMatchObject({ state: 'open', locks: true, lockOpen: false })
    // The next tick ends the run the pause missed; it held no light, so nothing is released.
    clock = new Date(`${DAY}T10:01:00.000Z`)
    await tick(t)
    expect(await row(t)).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'off' })
    expect(calls).toEqual([])
    expect(unlocks).toEqual([])
  })

  it('pauses and resumes on the owner’s Telegram message, with no button', async () => {
    const pause = toolName(PAUSE_LIGHTS_ACTION)
    const t = await setup(
      'zorblamp.lock',
      script(
        { content: [use(pause, { paused: true })] },
        { text: 'Paused.' },
        { content: [use(pause, { paused: false })] },
        { text: 'Resumed.' },
      ),
    )
    await tick(t)
    const ask = (text: string) => t.assistant.ask('telegram', '1', text, AbortSignal.timeout(5000))
    const paused = await ask('Pause the red light game.')
    expect(paused.held).toBeUndefined()
    expect(await t.nudgeSettings?.get()).toMatchObject({
      lockPaused: true,
      lockPausedSince: clock.toISOString(),
    })
    expect(await row(t)).toMatchObject({ state: 'ended', outcome: 'dismissed', endedBy: 'off' })
    expect(unlocks).toEqual([{ key: KEY }])
    // Silas is told how many red lights went back.
    expect(JSON.stringify(t.fakeAi.requests[1]?.messages)).toContain('released\\":1')
    const resumed = await ask('Unpause the red lights.')
    expect(resumed.held).toBeUndefined()
    expect(await t.nudgeSettings?.get()).toMatchObject({ lockPaused: false, lockPausedSince: null })
  })

  it('refuses the pause in a turn Silas started', async () => {
    const t = await setup(
      'zorblamp.lock',
      script({ content: [use(toolName(PAUSE_LIGHTS_ACTION), { paused: true })] }, { text: 'No.' }),
    )
    await tick(t)
    const result = await t.assistant.ask('telegram', '1', 'Brief.', AbortSignal.timeout(5000), {
      started: true,
    })
    expect(result.held).toBeUndefined()
    expect(await t.nudgeSettings?.get()).toMatchObject({ lockPaused: false })
    expect(await row(t)).toMatchObject({ state: 'open', lockOpen: true })
    expect(JSON.stringify(t.fakeAi.requests[1]?.messages)).toContain('never in a turn you started')
  })
})
