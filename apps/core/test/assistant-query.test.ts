// #107: Silas's query tools over the shared timeline (ADR-0086). A question across two portals is
// answered from their results; a year of days stays under the size cap; a metric no portal
// declares is refused; the four tools go deferred on a plain message and load on a pattern
// question; consent by class, the switch-off and the fixed minimums hold. Invented portals and
// synthetic numbers only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type DataClass,
  type DataEntry,
  type DataUnit,
  type PluginContext,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { looksLikePattern } from '../src/assistant/query-load.ts'
import { RESULT_CHARS, shown } from '../src/assistant/query.ts'
import {
  COMPARE_ACTION,
  CORRELATE_ACTION,
  QUERY_ACTIONS,
  QUERY_RULE,
  TIMELINE_ACTION,
  TREND_ACTION,
} from '../src/assistant/prompt.ts'
import { toolName } from '../src/plugins/tools.ts'
import { addDays, dayKey } from '../src/time.ts'
import { testApp, type TestApp } from './helpers.ts'

const entry = (
  name: string,
  kind: 'metric' | 'event',
  unit: DataUnit,
  cls: DataClass = 'general',
): DataEntry => ({
  name,
  kind,
  about: 'Synthetic numbers for the test',
  unit,
  granularity: kind === 'metric' ? 'day' : 'moment',
  class: cls,
  readBy: [],
})

const portal = (id: string, name: string, data: DataEntry[]) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({ knows: { data } }),
    }),
  })
// Glow is an hours-long nightly number in ms; mass a daily kg; blink a moment.
const zorb = portal('zorb', 'Example Portal', [
  entry('zorb.glow', 'metric', 'ms'),
  entry('zorb.blink', 'event', 'count'),
  entry('zorb.hum', 'metric', 'count'),
])
const lab = portal('lab', 'Example Lab', [entry('lab.mass', 'metric', 'kg', 'health')])

/** A portal with one read tool: past MAX_PORTALS of them, a turn defers those it doesn't name. */
const withTool = (id: string, name: string) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({}),
    }),
    actions: [
      implement(
        defineAction({
          name: `${id}.status`,
          description: 'Whether it is on.',
          input: z.object({}),
          output: z.object({ on: z.boolean() }),
        }),
        () => ({ on: true }),
      ),
    ],
  })
const TOOLED = [
  withTool('lights', 'Lights'),
  withTool('den', 'Example Den'),
  withTool('yard', 'Example Yard'),
  withTool('barn', 'Example Barn'),
  withTool('loft', 'Example Loft'),
]

const ctxOf = (t: TestApp, id: string): PluginContext =>
  t.host.context(id, new AbortController().signal)
const today = () => dayKey(new Date(), 'UTC')

/** `days` nights of glow, and the next day's mass falling as glow rises: a clear opposite link. */
async function linked(t: TestApp, days: number) {
  const now = today()
  for (let k = 0; k < days; k++) {
    const day = addDays(now, -k - 1)
    const s = Math.sin((2 * Math.PI * k) / 14) + k / 1000
    await ctxOf(t, 'zorb').timeline.metric('glow', day, 25_200_000 + 3_600_000 * s)
    await ctxOf(t, 'lab').timeline.metric('mass', addDays(day, 1), 80 - 0.5 * s)
  }
}

async function call(t: TestApp, action: string, input: unknown): Promise<Record<string, unknown>> {
  const res = await t.host.call(action, input)
  if (!res.ok) throw new Error(`${res.error}: ${res.message ?? ''}`)
  return res.output as Record<string, unknown>
}

let ids = 0
const use = (action: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

const QUERY_TOOLS = QUERY_ACTIONS.map(toolName)
/** The query tools a request sends, each with whether it is deferred. */
const sent = (req: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
  Object.fromEntries(
    (req?.tools ?? []).flatMap((x) =>
      'name' in x && QUERY_TOOLS.includes(x.name)
        ? [[x.name, 'defer_loading' in x && x.defer_loading]]
        : [],
    ),
  )

/** Whether a request sends the tool search. */
const searched = (req: Anthropic.MessageCreateParamsNonStreaming | undefined) =>
  (req?.tools ?? []).some((x) => 'name' in x && x.name === 'tool_search_tool_bm25')

describe('the query tools (#107)', () => {
  it('answers a question across two portals from the tool results only', async () => {
    const t = await testApp({
      plugins: [zorb, lab],
      respond: script(
        {
          content: [use(CORRELATE_ACTION, { a: 'zorb.glow', b: 'lab.mass', lag: 1 })],
        },
        { text: 'Higher glow goes with lower mass the next day: a strong link (n = 41).' },
      ),
    })
    await linked(t, 41)
    const answer = await t.assistant.ask(
      'telegram',
      '4242',
      'Is my mass lower after a good night of glow?',
      AbortSignal.timeout(10_000),
    )
    expect(answer.tools).toEqual([toolName(CORRELATE_ACTION)])
    const [first, second] = t.fakeAi.requests
    // A pattern question loads the four; the rule that says how to answer them is in the prompt.
    expect(sent(first)).toEqual(Object.fromEntries(QUERY_TOOLS.map((n) => [n, false])))
    expect(QUERY_RULE).toContain(`work it out with ${toolName(TIMELINE_ACTION)}`)
    expect(JSON.stringify(first?.system)).toContain(`work it out with ${toolName(TIMELINE_ACTION)}`)
    const block = (second?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[])[0]
    const result = JSON.parse(block?.content as string) as Record<string, unknown>
    expect(result).toMatchObject({
      a: { metric: 'zorb.glow', unit: 'ms' },
      b: { metric: 'lab.mass', unit: 'kg' },
      lag: 1,
      n: 41,
      strength: 'strong',
      direction: 'opposite',
      tooLittleData: false,
      line: 'Higher glow goes with lower mass the next day: a strong link (n = 41 paired days).',
    })
    // Numbers, labels and the line: no day's values, and no word of cause.
    expect(JSON.stringify(result)).not.toMatch(/caus/i)
    expect(result).not.toHaveProperty('values')
  })

  it('keeps a synthetic year under the size cap, thinned and never cut mid-number', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const now = today()
    for (let k = 0; k < 365; k++) {
      await ctxOf(t, 'zorb').timeline.metric('glow', addDays(now, -k), 25_000_000 + 7919 * k)
      if (k % 3 === 0) {
        await ctxOf(t, 'zorb').timeline.event('blink', { at: `${addDays(now, -k)}T12:00:00.000Z` })
      }
    }
    const year = await call(t, TIMELINE_ACTION, { metric: 'zorb.glow', last: 365 })
    const text = JSON.stringify(year)
    expect(text.length).toBeLessThanOrEqual(RESULT_CHARS)
    expect(year).toMatchObject({ n: 365, tooLittleData: false })
    // Means over spans of days, every span there: none of the year is dropped.
    const per = year.per as number
    expect(per).toBeGreaterThan(1)
    const values = year.values as { day: string; value: number }[]
    expect(values).toHaveLength(Math.ceil(365 / per))
    expect(values.every((v) => Number.isFinite(v.value))).toBe(true)
    // An ms duration reads in hours and minutes beside the raw number.
    expect(year.shown).toMatchObject({ min: '6 h 57 min' })
    for (const [action, input] of [
      [TREND_ACTION, { metric: 'zorb.glow', last: 365 }],
      [COMPARE_ACTION, { metric: 'zorb.glow', by: 'weekdays', last: 365 }],
      [COMPARE_ACTION, { metric: 'zorb.glow', by: 'windows', last: 182 }],
      [COMPARE_ACTION, { metric: 'zorb.glow', by: 'event', event: 'zorb.blink', lag: 1 }],
      [CORRELATE_ACTION, { a: 'zorb.blink', b: 'zorb.glow', last: 365 }],
    ] as const) {
      const out = await call(t, action, input)
      expect(JSON.stringify(out).length).toBeLessThanOrEqual(RESULT_CHARS)
      expect(out.tooLittleData).toBe(false)
    }
    // The list names what the timeline holds: the kinds, their days, never a value.
    const list = await call(t, TIMELINE_ACTION, {})
    expect(list.kinds).toContainEqual(
      expect.objectContaining({ metric: 'zorb.glow', type: 'metric', days: 365 }),
    )
    expect(list.kinds).toContainEqual(
      expect.objectContaining({ metric: 'zorb.hum', days: 0, first: null }),
    )
    // A short name goes with the portal it came from.
    expect(await call(t, TIMELINE_ACTION, { portal: 'zorb', metric: 'glow' })).toMatchObject({
      series: { metric: 'zorb.glow' },
      n: 30,
    })
  })

  it('counts the day after an event that fell just before the stretch', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const from = addDays(today(), -10)
    for (let k = 0; k < 10; k++) {
      await ctxOf(t, 'zorb').timeline.metric('glow', addDays(from, k), 25_000_000 + 1000 * k)
    }
    // One blink the day before the stretch: with a lag of a day, the stretch's first day is its.
    await ctxOf(t, 'zorb').timeline.event('blink', { at: `${addDays(from, -1)}T12:00:00.000Z` })
    const out = await call(t, COMPARE_ACTION, {
      metric: 'zorb.glow',
      by: 'event',
      event: 'zorb.blink',
      lag: 1,
      from,
      to: addDays(from, 9),
    })
    expect(out).toMatchObject({ from, a: { n: 1 }, b: { n: 9 } })
  })

  it('refuses a metric no portal declares, and says so without listing anything', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    for (const [action, input] of [
      [TREND_ACTION, { metric: 'zorb.sparkle' }],
      [TREND_ACTION, { metric: 'glow' }],
      [TIMELINE_ACTION, { portal: 'nowhere', metric: 'glow' }],
      [CORRELATE_ACTION, { a: 'zorb.glow', b: 'lab.glow' }],
    ] as const) {
      const res = await t.host.call(action, input)
      expect(res).toMatchObject({ ok: false, error: 'unknown_metric' })
      const message = res.ok ? '' : (res.message ?? '')
      expect(message).toContain(toolName(TIMELINE_ACTION))
      expect(message).not.toContain('mass')
      expect(message).not.toContain('blink')
    }
  })

  it('sends the four deferred on a plain message and loads them on a pattern question', async () => {
    const t = await testApp({ plugins: [zorb, lab, ...TOOLED], respond: script() })
    const all = (on: boolean) => Object.fromEntries(QUERY_TOOLS.map((n) => [n, on]))
    // The message names one portal of five with tools: the others go deferred, beside the
    // search, and the four ride with them.
    await t.assistant.ask('telegram', '4242', 'turn the lights off', AbortSignal.timeout(10_000))
    expect(sent(t.fakeAi.requests[0])).toEqual(all(true))
    expect(searched(t.fakeAi.requests[0])).toBe(true)
    expect(JSON.stringify(t.fakeAi.requests[0]?.system)).toContain(
      `more found by search: ${QUERY_TOOLS.join(', ')}`,
    )
    await t.assistant.ask(
      'telegram',
      '4242',
      'Over the last few weeks, are the lights on more on days when I blink?',
      AbortSignal.timeout(10_000),
    )
    expect(sent(t.fakeAi.requests[1])).toEqual(all(false))
    // A turn with no search to join loads them whole, a plain message too.
    const few = await testApp({ plugins: [zorb, lab, ...TOOLED.slice(0, 1)], respond: script() })
    await few.assistant.ask('telegram', '4242', 'turn the lights off', AbortSignal.timeout(10_000))
    expect(sent(few.fakeAi.requests[0])).toEqual(all(false))
    expect(searched(few.fakeAi.requests[0])).toBe(false)
    for (const plain of ['turn the lights off', 'what did I eat today', 'send me the link']) {
      expect(looksLikePattern(plain)).toBe(false)
    }
    for (const question of [
      'compare my weekdays and weekends',
      'is my weight trending down',
      'does sleep correlate with mood',
      'after a good night do I lift more',
      'on days when I walk, do I sleep better',
      'do I eat less when I sleep well',
      "what's my average glow",
      'I usually hum at night, right?',
    ]) {
      expect(looksLikePattern(question)).toBe(true)
    }
  })

  it('says there is too little data with n and the fixed minimum, and asks for a subject', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    await linked(t, 9)
    const few = await call(t, CORRELATE_ACTION, { a: 'zorb.glow', b: 'lab.mass', lag: 1 })
    expect(few).toMatchObject({ n: 9, needed: 14, tooLittleData: true, rho: null })
    expect(few.line).toBe('Too little data to link glow and mass: 9 paired days, 14 needed.')
    // The last 5 days hold 4 nights of glow: today has none yet.
    const short = await call(t, TREND_ACTION, { metric: 'zorb.glow', last: 5 })
    expect(short).toMatchObject({ n: 4, needed: 7, tooLittleData: true, slopePerWeek: null })
    // A metric kept per subject, asked for with none: the ids, never a guess.
    for (const s of ['habit-a', 'habit-b']) {
      await ctxOf(t, 'zorb').timeline.metric('hum', addDays(today(), -1), 3, { subject: s })
    }
    const pick = await call(t, CORRELATE_ACTION, { a: 'zorb.glow', b: 'zorb.hum' })
    expect(pick).toMatchObject({
      needsSubject: { metric: 'zorb.hum', field: 'bSubject', subjects: ['habit-a', 'habit-b'] },
    })
    const one = await call(t, TREND_ACTION, { metric: 'zorb.hum', subject: 'habit-b' })
    expect(one).toMatchObject({ n: 1, series: { subject: 'habit-b' }, tooLittleData: true })
  })

  it('keeps a class the owner keeps from the AI, and is switched off with the others', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    await linked(t, 20)
    // The owner keeps health from the AI (#112): mass is refused, and the list counts it hidden.
    await t.consent.store.set('health', 'ai', false)
    const res = await t.host.call(CORRELATE_ACTION, { a: 'zorb.glow', b: 'lab.mass' })
    expect(res).toMatchObject({ ok: false, error: 'class_blocked' })
    expect(res.ok ? '' : res.message).toContain('Unavailable')
    const list = await call(t, TIMELINE_ACTION, {})
    expect(list.hidden).toBe(1)
    expect(JSON.stringify(list)).not.toContain('mass')
    // Switched off in the assistant settings, a tool is offered no more.
    await t.assistant.store.update({ tools: { [CORRELATE_ACTION]: false } })
    const names = t.assistant.prompt().tools.map((x) => x.name)
    expect(names).not.toContain(toolName(CORRELATE_ACTION))
    expect(names).toContain(toolName(TREND_ACTION))
  })

  it('reads a tiny kg in mg and an ms in hours and minutes, for display only', () => {
    expect(shown('kg', 0.0002)).toBe('200 mg')
    expect(shown('kg', 72.5)).toBeUndefined()
    expect(shown('ms', 27_000_000)).toBe('7 h 30 min')
    expect(shown('ms', -720_000)).toBe('-12 min')
    expect(shown('percent', 50)).toBeUndefined()
  })
})
