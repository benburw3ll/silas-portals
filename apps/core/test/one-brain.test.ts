// One brain (#138): Silas does the thinking, and its tools return data. Three turns in which the
// fake model calls the data tools that replaced meal.ask, meal.edit_plan and hue.mood: an
// adherence question, a one-item plan swap and a warm, dim room. Every AI call in them is
// Silas's own, so the ledger holds only core:assistant. Synthetic plan and lights only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { huePlugin } from '../../../plugins/hue/server/index.ts'
import { fakeBridge, KEY } from '../../../plugins/hue/test/fake-bridge.ts'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { seed } from '../../../plugins/meal/test/fixtures.ts'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { testApp } from './helpers.ts'

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})

/** Answers each request with the next scripted reply. */
const script =
  (replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

/** The tool results the model was sent in a request, parsed. */
const resultsOf = (req: Anthropic.MessageCreateParamsNonStreaming | undefined): unknown[] =>
  ((req?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]).map((r): unknown =>
    JSON.parse(typeof r.content === 'string' ? r.content : ''),
  )

describe('one brain: Silas thinks, its tools return data (#138)', () => {
  it('answers adherence, swaps a plan item and sets a warm, dim room with only core:assistant AI', async () => {
    const bridge = fakeBridge()
    const t = await testApp({
      plugins: [mealPlugin(), huePlugin({ fetch: bridge.fetch, sleep: () => Promise.resolve() })],
      respond: script([
        { content: [use('meal_history')] },
        { text: 'One perfect day of one, and Greens get skipped.' },
        {
          content: [
            use('meal_change_plan', {
              changes: [{ op: 'rename_item', item: 'rice', text: 'Quinoa (1 cup)' }],
            }),
          ],
        },
        { text: 'Rice is now quinoa.' },
        { content: [use('hue_status')] },
        {
          content: [
            use('hue_paint', {
              lights: [
                { light: 'Floor light', kelvin: 2200, brightness: 20 },
                { light: 'Porch bulb', brightness: 20 },
              ],
            }),
          ],
        },
        { text: 'The studio is warm and dim.' },
      ]),
    })
    await seed(t.db.plugins)
    await t.secrets.set('hue.bridge', JSON.stringify({ bridge: '192.0.2.10', username: KEY }))
    const ask = (text: string) => t.assistant.ask('hub', 'hub', text, new AbortController().signal)

    // The AI tools are gone from Silas's list; the data tools are there.
    expect(await ask('How have I done on my meal plan?')).toMatchObject({
      text: 'One perfect day of one, and Greens get skipped.',
      tools: ['meal_history'],
    })
    const [first, second] = t.fakeAi.requests
    const offered = (r: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
      (r?.tools ?? []).map((x) => (x as Anthropic.Tool).name)
    // A message about meals carries the meal portal's tools (#140).
    expect(offered(first)).toEqual(expect.arrayContaining(['meal_history', 'meal_change_plan']))
    for (const gone of ['meal_ask', 'meal_edit_plan']) expect(offered(first)).not.toContain(gone)
    // The fixture's week is in the past, so the meal day has caught up with the calendar: the
    // ticked day in progress was logged, and the streak ended with it.
    expect(resultsOf(second)).toEqual([
      expect.objectContaining({ ok: true, days: 2, perfectDays: 1, streak: 0 }),
    ])

    expect(await ask('Swap the rice for quinoa.')).toMatchObject({
      text: 'Rice is now quinoa.',
      tools: ['meal_change_plan'],
    })
    // The plan is a list of foods with folders (ADR-0043): the swap kept its folder and place.
    const planned = (await t.host.call('meal.plan', {})) as {
      ok: boolean
      output: { plan: { folders: string[]; foods: { text: string; folder: string | null }[] } }
    }
    expect(planned.ok).toBe(true)
    expect(planned.output.plan.folders).toEqual(['Meal 1', 'Meal 2'])
    expect(
      planned.output.plan.foods.filter((f) => f.folder === 'Meal 2').map((f) => f.text),
    ).toEqual(['Chicken (6 oz)', 'Quinoa (1 cup)', 'Greens (optional)'])

    expect(await ask('Make the studio warm and dim.')).toMatchObject({
      text: 'The studio is warm and dim.',
      tools: ['hue_status', 'hue_paint'],
    })
    expect(offered(t.fakeAi.requests.at(-1))).toEqual(
      expect.arrayContaining(['hue_paint', 'hue_status']),
    )
    expect(offered(t.fakeAi.requests.at(-1))).not.toContain('hue_mood')
    expect(resultsOf(t.fakeAi.requests.at(-1))).toEqual([
      expect.objectContaining({ ok: true, skipped_unreachable: ['Porch bulb'] }),
    ])
    expect(bridge.light('3').state).toMatchObject({ on: true, bri: 51, ct: 455 })

    // Seven rounds of Silas's own, and not one call charged to a plugin.
    const { spend } = await t.ai.budget.status()
    expect(spend.todayCalls).toBe(7)
    expect(Object.keys(spend.todayBySource)).toEqual(['core:assistant'])
  })

  it('refuses ctx.ai inside a tool the assistant calls, while the same action keeps AI over HTTP', async () => {
    const thinker = definePlugin({
      manifest: defineManifest({
        id: 'thinker',
        name: 'Thinker',
        version: '0.1.0',
        description: 'A tool that wrongly asks Claude itself.',
        apiVersion: 1,
      }),
      actions: [
        implement(
          defineAction({
            name: 'thinker.muse',
            description: 'Muses.',
            input: z.object({}),
            output: z.object({ text: z.string() }),
          }),
          async (_input, ctx) => ({
            text: (await ctx.ai.ask({ maxTokens: 50, messages: [{ role: 'user', content: 'hm' }] }))
              .text,
          }),
        ),
      ],
    })
    const t = await testApp({
      plugins: [thinker],
      respond: script([
        { content: [use('thinker_muse')] },
        { text: 'It failed.' },
        { text: 'Hm.' },
      ]),
    })
    expect(
      await t.assistant.ask('hub', 'hub', 'Muse.', new AbortController().signal),
    ).toMatchObject({ text: 'It failed.', tools: ['thinker_muse'] })
    // The tool's error went back to Silas; the tool's own AI call never happened.
    const [, second] = t.fakeAi.requests
    const [result] = (second?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]
    expect(result?.is_error).toBe(true)
    expect(t.fakeAi.requests).toHaveLength(2)
    expect(Object.keys((await t.ai.budget.status()).spend.todayBySource)).toEqual([
      'core:assistant',
    ])
    // The same action over HTTP (a widget button) still gets its AI.
    expect(await t.host.call('thinker.muse', {})).toEqual({ ok: true, output: { text: 'Hm.' } })
  })
})
