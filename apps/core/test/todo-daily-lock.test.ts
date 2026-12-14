// A Daily item that holds a bulb red until it is ticked, end to end (O48, #1475, ADR-0094): the
// real To-do server and its declared `todo.daily` nudge, a stand-in lights portal, the nudge
// engine and a fake clock in UTC. The goal is set as the owner's click would leave it; at its time
// To-do's `goalMet` says not yet, so its bulb locks; a tick after midnight counts for the night
// before and ends the run as acted, letting the bulb go. Synthetic items and ids only.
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
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import { nudges } from '../src/db/schema/core.ts'
import { stepActionFits } from '../src/nudges/settings.ts'
import { testApp } from './helpers.ts'

let clock = new Date('2030-01-02T12:00:00.000Z')
const locks: { lights: readonly string[]; key: string }[] = []
const unlocks: string[] = []

/** A lights portal whose lock takes single lights under a key. */
const lamp = definePlugin({
  manifest: defineManifest({
    id: 'zorblamp',
    name: 'Zorblamp',
    version: '0.0.0',
    description: 'A synthetic lights portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({}),
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorblamp.lock',
        description: 'test',
        input: z.object({
          room: EventId.optional(),
          lights: z.array(EventId).min(1).max(50).optional(),
          key: z.string().min(1),
          fadeMinutes: z.int(),
          colour: z.string(),
        }),
        output: z.object({ locked: z.boolean() }),
        mutates: true,
        tool: false,
      }),
      (input) => {
        locks.push({ lights: input.lights ?? [], key: input.key })
        return { locked: true }
      },
    ),
    implement(
      defineAction({
        name: 'zorblamp.unlock',
        description: 'test',
        input: z.object({ key: z.string().min(1) }),
        output: z.object({ released: z.boolean() }),
        mutates: true,
        tool: false,
      }),
      (input) => {
        unlocks.push(input.key)
        return { released: true }
      },
    ),
  ],
})

describe("a Daily item's red light, with To-do's real manifest (#1475)", () => {
  it('locks its bulb at its time while open, and a tick at 00:30 releases it as acted', async () => {
    const t = await testApp({ plugins: [todoPlugin, lamp], nudges: true, now: () => clock })
    await t.profile.update({ timeZone: 'Etc/UTC' })
    await t.nudgeSettings?.update(
      { lockAction: 'zorblamp.lock', unlockAction: 'zorblamp.unlock' },
      stepActionFits(t.host),
      clock,
    )
    await t.masters.update(lamp, { may: { 'zorblamp.lock': 'auto' } })
    const settle = async () => {
      for (let i = 0; i < 10; i++) await t.delivery?.idle()
    }
    const call = async <T>(name: string, input: unknown): Promise<T> => {
      const res = await t.host.call(name, input)
      if (!res.ok) throw new Error(`${name}: ${res.error}`)
      await settle()
      return res.output as T
    }
    const tick = async (iso: string) => {
      clock = new Date(iso)
      await t.nudges?.tick()
      await settle()
    }
    const runs = async () =>
      (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'todo.daily'))).map((r) => ({
        key: r.key,
        day: r.day,
        state: r.state,
        outcome: r.outcome,
      }))

    const item = await call<{ id: string }>('todo.dailySet', { title: 'Item A' })
    // As Set on the row leaves it: one goal keyed by the item, at 23:00, holding one bulb.
    await t.masters.update(todoPlugin, {
      nudges: {
        'todo.daily': {
          on: true,
          lock: { on: true },
          goals: { [item.id]: { title: 'Item A', time: '23:00', addLight: 'bulb-a' } },
        },
      },
    })

    await tick('2030-01-02T22:59:00.000Z')
    expect(locks).toEqual([])
    await tick('2030-01-02T23:00:00.000Z')
    expect(locks.map((l) => l.lights)).toEqual([['bulb-a']])
    expect(await runs()).toEqual([
      { key: item.id, day: '2030-01-02', state: 'open', outcome: null },
    ])

    // After midnight, still the night before's Daily day: the tick resolves that run.
    clock = new Date('2030-01-03T00:30:00.000Z')
    const ticked = await call<{ day: string; done: boolean }>('todo.dailyTick', { item: item.id })
    expect(ticked).toMatchObject({ day: '2030-01-02', done: true })
    expect(await runs()).toEqual([
      { key: item.id, day: '2030-01-02', state: 'ended', outcome: 'acted' },
    ])
    expect(unlocks).toEqual([locks[0]?.key])
  })
})
