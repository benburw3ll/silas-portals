// Silas's automations tool (#292): list, show and switch through the engine, with the hub's
// reasons; an action set to ask is named with its step; nothing made, edited or deleted; no AI.
// Synthetic data only.
import {
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { automationsAction } from '../src/assistant/actions.ts'
import { aiUsage } from '../src/db/schema/core.ts'
import { testApp } from './helpers.ts'

const ding = defineEvent({
  topic: 'zorbulon.ding',
  description: 'Sent when the synthetic bell rings, with its id.',
  payload: z.object({ bell: EventId }),
  retain: false,
})
const paint = defineAction({
  name: 'zorbulon.paint',
  label: 'Paint a wall',
  description: 'Paints a synthetic wall.',
  input: z.object({ coats: z.number() }),
  output: z.object({ ok: z.boolean() }),
  mutates: true,
})
const bellPaint = defineAutomation({
  id: 'zorbulon.bellPaint',
  title: 'Bell paints a wall',
  description: 'Synthetic.',
  spec: {
    trigger: { event: 'zorbulon.ding' },
    conditions: [],
    actions: [{ call: 'zorbulon.paint', input: { coats: { param: 'coats' } } }],
    params: { coats: { type: 'number', label: 'Coats', min: 1, max: 5, required: true } },
    cooldownSeconds: 0,
  },
})
const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [ding],
  actions: [implement(paint, () => ({ ok: true }))],
  automations: [bellPaint],
})

const clock = new Date('2026-03-20T12:00:00.000Z')

describe('assistant.automations (#292)', () => {
  it('lists, refuses what cannot run with the hub’s reason, switches, and names the may step', async () => {
    const t = await testApp({ plugins: [zorbulon], now: () => clock, automations: true })
    const run = (input: unknown) => t.host.call('assistant.automations', input)

    const listed = await run({ action: 'list' })
    expect(listed).toMatchObject({
      ok: true,
      output: {
        automations: [
          { id: 'zorbulon.bellPaint', title: 'Bell paints a wall', on: false, available: false },
        ],
      },
    })
    const n = (listed as { output: { automations: { n: number }[] } }).output.automations[0]?.n

    // The coats have no value: refused with the hub's words, and still off.
    expect(await run({ action: 'on', n })).toMatchObject({
      ok: false,
      error: 'refused',
      message: '"Coats" needs a value.',
    })

    // The owner sets the coats in the hub; then on works, and the write's `ask` is named.
    await t.automations?.edit('zorbulon.bellPaint', { params: { coats: 2 } })
    expect(await run({ action: 'on', n })).toMatchObject({
      ok: true,
      output: {
        automation: { on: true },
        needsOk: [
          {
            action: 'zorbulon.paint',
            may: 'ask',
            step: expect.stringContaining(
              'masters set zorbulon may.zorbulon.paint=auto',
            ) as unknown,
          },
        ],
      },
    })
    // It stays unable to write: the engine's call meets `ask` and is refused.
    expect(await t.host.mayFor('zorbulon.paint')).toBe('ask')

    expect(await run({ action: 'show', n })).toMatchObject({
      ok: true,
      output: { automation: { values: { coats: 2 }, runs: [] } },
    })
    expect(await run({ action: 'off', n })).toMatchObject({
      ok: true,
      output: { automation: { on: false } },
    })
    expect(await run({ action: 'show', n: 99 })).toMatchObject({ ok: false, error: 'not_found' })

    // No AI anywhere in it.
    expect(await t.db.orm.select().from(aiUsage)).toEqual([])
  })

  it('cannot create, edit or delete an automation', () => {
    for (const action of ['create', 'edit', 'remove', 'delete']) {
      expect(automationsAction.input.safeParse({ action, n: 1 }).success).toBe(false)
    }
  })
})
