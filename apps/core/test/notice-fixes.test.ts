// The two fixes of what Silas noticed (#305): the `goal` and `reminder` kinds in the inbox. They
// change one value on the owner's Approve and nothing before it, and only core can file one. An
// invented portal on a fixed clock.
import {
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ProposeInput } from '../src/proposals/service.ts'
import { testApp, type TestApp } from './helpers.ts'

const nudge = (id: string) => ({
  name: `zorb.${id}`,
  title: `${id} the orb`,
  description: 'Asks once.',
  text: 'Time for it.',
  resolveOn: { topic: 'zorb.done' },
  ladder: [{ kind: 'message' as const, afterMinutes: 0 }],
})
const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Zorb Lab',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        polishBy: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Polish the orb by'),
      }),
      nudges: [nudge('feed'), nudge('dust')],
    }),
  }),
  events: [defineEvent({ topic: 'zorb.done', description: 'It was done.', payload: z.object({}) })],
})

const goal = (over: object = {}): ProposeInput => ({
  kind: 'goal',
  portal: 'zorb',
  from: 'silas',
  title: 'Move “Polish the orb” from 10:00 to 14:30',
  why: 'You usually do it around 14:30.',
  payload: {
    portal: 'zorb',
    want: 'polishBy',
    value: '14:30',
    was: '10:00',
    goal: 'Polish',
    ...over,
  },
})
const off = (name = 'zorb.feed'): ProposeInput => ({
  kind: 'reminder',
  portal: 'zorb',
  from: 'silas',
  title: 'Switch the “feed the orb” reminder off',
  why: 'You nearly always skip it.',
  payload: { nudge: name, reminder: 'feed the orb' },
})

async function app(): Promise<TestApp> {
  const t = await testApp({ plugins: [zorb], now: () => new Date('2030-01-06T18:00:00Z') })
  await t.masters.update(zorb, {
    wants: { polishBy: '10:00' },
    nudges: { 'zorb.feed': { on: true }, 'zorb.dust': { on: true } },
  })
  return t
}
const values = (t: TestApp) => {
  const v = t.masters.values('zorb')
  return [v.wants.polishBy, v.nudges['zorb.feed']?.on, v.nudges['zorb.dust']?.on]
}

describe('the fixes of what Silas noticed (#305)', () => {
  it('change nothing until Approve, then that one value, each with its events kept', async () => {
    const t = await app()
    const [a, b] = [
      await t.proposals.propose(goal(), 'core'),
      await t.proposals.propose(off(), 'core'),
    ]
    expect(values(t)).toEqual(['10:00', true, true])
    expect((await t.proposals.approve(a.id, 'hub')).state).toBe('approved')
    expect(values(t)).toEqual(['14:30', true, true])
    expect((await t.proposals.approve(b.id, 'hub')).state).toBe('approved')
    expect(values(t)).toEqual(['14:30', false, true])
    for (const { id } of [a, b]) {
      const events = (await t.proposals.events(id)).map((e) => e.event)
      expect(events[0]).toBe('created')
      expect(events).toContain('approved')
    }
  })

  it('refuse a value the goal can’t take, and a goal or reminder that is gone or off', async () => {
    const t = await app()
    await t.masters.update(zorb, { nudges: { 'zorb.dust': { on: false } } })
    for (const input of [
      goal({ value: 'noon' }),
      goal({ want: 'hums' }),
      goal({ portal: 'blip' }),
      goal({ was: '09:00' }),
      off('zorb.spin'),
      off('zorb.dust'),
    ]) {
      await expect(t.proposals.propose(input, 'core')).rejects.toMatchObject({
        code: 'invalid_proposal',
      })
    }
    expect(await t.proposals.pending()).toEqual([])
  })

  it('fail with a plain reason and write nothing when the owner changed it meanwhile', async () => {
    const t = await app()
    const [a, b] = [
      await t.proposals.propose(goal(), 'core'),
      await t.proposals.propose(off(), 'core'),
    ]
    await t.masters.update(zorb, {
      wants: { polishBy: '09:00' },
      nudges: { 'zorb.feed': { on: false } },
    })
    expect(await t.proposals.approve(a.id, 'hub')).toMatchObject({
      state: 'failed',
      reason: 'you changed that goal since',
    })
    expect(await t.proposals.approve(b.id, 'hub')).toMatchObject({
      state: 'failed',
      reason: 'that reminder is off already',
    })
    expect(values(t)).toEqual(['09:00', false, true])
  })

  it('are core’s alone to file: neither Silas’s tool nor a portal can', async () => {
    const t = await app()
    for (const input of [goal(), off()]) {
      const asked = await t.host.call('assistant.propose', {
        kind: input.kind,
        title: input.title,
        why: input.why,
        payload: JSON.stringify(input.payload),
      })
      expect(asked).toMatchObject({ ok: false })
      await expect(t.proposals.propose(input, 'silas')).rejects.toThrow()
      const portal = t.host.context('zorb', AbortSignal.timeout(1000)).proposals
      await expect(
        portal.propose({
          kind: input.kind as never,
          title: input.title,
          why: input.why,
          payload: input.payload,
        }),
      ).rejects.toThrow()
    }
    expect(await t.proposals.pending()).toEqual([])
  })
})
