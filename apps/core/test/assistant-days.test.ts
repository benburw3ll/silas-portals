// #1000 (ADR-0050): Silas reads back across every portal's days through `assistant.days`, over
// the stored daily summary and today's live lines. Synthetic portals and invented lines only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineManifest, defineMaster, definePlugin, SDK_API_VERSION } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { DAYS_LIMIT, DAYS_RESULT_CHARS } from '../src/assistant/days.ts'
import { DAYS_ACTION, REPORT_RULE } from '../src/assistant/prompt.ts'
import { dailySummary } from '../src/db/schema/core.ts'
import { toolName } from '../src/plugins/tools.ts'
import { addDays } from '../src/time.ts'
import { testApp, type TestApp } from './helpers.ts'

const portal = (id: string, name: string, today: string | null = null) =>
  definePlugin({
    manifest: defineManifest({
      id,
      name,
      version: '0.1.0',
      description: 'An invented portal.',
      apiVersion: SDK_API_VERSION,
      master: defineMaster({}),
    }),
    knows: { dailyLine: () => today },
  })
const zorb = portal('zorb', 'Example Portal', 'Glow at two so far.')
const lab = portal('lab', 'Example Lab')
const den = portal('den', 'Example Den')

type Lines = Record<string, { line: string; class: string | null }>

/** Stores past days' rows, `back` days before today each. */
async function days(t: TestApp, rows: readonly (readonly [number, Lines])[]) {
  const today = t.daily.todayKey()
  for (const [back, lines] of rows) {
    await t.db.orm
      .insert(dailySummary)
      .values({ day: addDays(today, -back), lines, builtAt: new Date().toISOString() })
  }
  return today
}
const line = (text: string, cls: string | null = null) => ({ line: text, class: cls })

interface Answer {
  from: string
  to: string
  days: number
  lines: { day: string; lines: Record<string, string> }[]
  counts: Record<string, number>
  leftOut: string[]
  cut?: string
  before?: { from: string; to: string; counts: Record<string, number> }
}
async function read(t: TestApp, input: unknown): Promise<Answer> {
  const res = await t.host.call(DAYS_ACTION, input)
  if (!res.ok) throw new Error(`${res.error}: ${res.message ?? ''}`)
  return res.output as Answer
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

describe('assistant.days (#1000)', () => {
  it('answers a week of every portal’s lines, oldest first, and `portals` narrows it', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const today = await days(t, [
      [1, { zorb: line('Glow at three.'), lab: line('Two blorps fed.') }],
      [3, { lab: line('One blorp fed.') }],
      // Before the week: never in it.
      [7, { zorb: line('Glow at nine.') }],
    ])
    const week = await read(t, { last: 7 })
    expect(week).toMatchObject({ from: addDays(today, -6), to: today, days: 7, leftOut: [] })
    expect(week.lines.map((d) => d.day)).toEqual(
      [6, 5, 4, 3, 2, 1, 0].map((back) => addDays(today, -back)),
    )
    expect(week.lines.at(-1)?.lines).toEqual({ 'Example Portal': 'Glow at two so far.' })
    expect(week.lines.at(-2)?.lines).toEqual({
      'Example Portal': 'Glow at three.',
      'Example Lab': 'Two blorps fed.',
    })
    expect(week.lines[0]?.lines).toEqual({})
    expect(week.counts).toEqual({ 'Example Portal': 2, 'Example Lab': 2 })
    expect(JSON.stringify(week)).not.toContain('Glow at nine.')
    // By name or id, whatever the case; a name nobody has is refused with the names there are.
    const one = await read(t, { last: 7, portals: ['example lab'] })
    expect(one.counts).toEqual({ 'Example Lab': 2 })
    expect(JSON.stringify(one.lines)).not.toContain('Glow')
    expect(await t.host.call(DAYS_ACTION, { portals: ['blorp'] })).toMatchObject({
      ok: false,
      error: 'unknown_portal',
    })
    // A stretch by its days works the same, and never reaches past today.
    const two = await read(t, { from: addDays(today, -1), to: addDays(today, 5) })
    expect(two).toMatchObject({ from: addDays(today, -1), to: today, days: 2 })
  })

  it('refuses a stretch past the limit, and cuts a long result from its oldest day', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const long = 'The zorbulon hummed. '.repeat(11).trim()
    const today = await days(
      t,
      Array.from({ length: 60 }, (_, i) => [i + 1, { zorb: line(long), lab: line(long) }] as const),
    )
    const over = await t.host.call(DAYS_ACTION, { last: DAYS_LIMIT + 1 })
    expect(over).toMatchObject({ ok: false, error: 'too_many_days' })
    expect(over.ok ? '' : over.message).toContain(`at most ${String(DAYS_LIMIT)} days`)
    expect(await t.host.call(DAYS_ACTION, { from: addDays(today, -200), to: today })).toMatchObject(
      { ok: false, error: 'too_many_days' },
    )
    const quarter = await read(t, { last: DAYS_LIMIT })
    // The newest days are kept; the oldest are gone, and the answer says which.
    expect(quarter.lines.at(-1)?.day).toBe(today)
    expect(quarter.lines.length).toBeLessThan(DAYS_LIMIT)
    expect(JSON.stringify(quarter.lines).length).toBeLessThanOrEqual(DAYS_RESULT_CHARS)
    const gone = DAYS_LIMIT - quarter.lines.length
    expect(quarter.cut).toContain(`The ${String(gone)} oldest days (${addDays(today, -91)} to `)
    // The counts still cover the whole stretch.
    expect(quarter.counts).toEqual({ 'Example Portal': 61, 'Example Lab': 60 })
    expect((await read(t, { last: 3 })).cut).toBeUndefined()
  })

  it('adds the stretch before as counts only with `compare`', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    const today = await days(t, [
      [1, { zorb: line('Glow at three.') }],
      [8, { zorb: line('Glow at eight.'), lab: line('Eight blorps fed.') }],
      [9, { lab: line('Nine blorps fed.') }],
      [14, { lab: line('Too far back.') }],
    ])
    const week = await read(t, { last: 7, compare: true })
    expect(week.before).toEqual({
      from: addDays(today, -13),
      to: addDays(today, -7),
      counts: { 'Example Portal': 1, 'Example Lab': 2 },
    })
    expect(JSON.stringify(week)).not.toContain('blorps fed')
    expect((await read(t, { last: 7 })).before).toBeUndefined()
  })

  it('leaves out a portal that is off or whose class is refused, and names it', async () => {
    const t = await testApp({ plugins: [zorb], off: [den] })
    await days(t, [
      [
        1,
        {
          zorb: line('Glow at three.'),
          den: line('The den was dim.'),
          // A switched-off portal's line stays out whatever its class.
          lab: line('A blorp was weighed.', 'health'),
        },
      ],
    ])
    const week = await read(t, { last: 7 })
    expect(week.leftOut).toEqual(['Example Den (switched off)', 'lab (switched off)'])
    expect(week.counts).toEqual({ 'Example Portal': 2 })
    const text = JSON.stringify(week)
    expect(text).not.toContain('The den was dim.')
    expect(text).not.toContain('A blorp was weighed.')
  })

  it('names a running portal whose class is refused', async () => {
    const t = await testApp({ plugins: [zorb, lab] })
    // The owner keeps health from the AI (#112).
    await t.consent.store.set('health', 'ai', false)
    await days(t, [[1, { lab: line('A blorp was weighed.', 'health') }]])
    const week = await read(t, { last: 2 })
    expect(week.leftOut).toEqual(['Example Lab (not shared with AI)'])
    expect(JSON.stringify(week)).not.toContain('A blorp was weighed.')
  })

  it('is offered for a report with no portal named, from the desktop and Telegram alike', async () => {
    const report = () => [
      { content: [use(DAYS_ACTION, { last: 7, compare: true })] },
      { text: 'Example Portal: steady at three.' },
    ]
    const t = await testApp({ plugins: [zorb, lab], respond: script(...report(), ...report()) })
    await days(t, [[1, { zorb: line('Glow at three.') }]])
    const tool = toolName(DAYS_ACTION)
    const offered = (i: number) =>
      (t.fakeAi.requests[i]?.tools ?? []).map((x) => ('name' in x ? x.name : ''))
    const result = (i: number) =>
      (t.fakeAi.requests[i]?.messages.at(-1)?.content as Anthropic.ToolResultBlockParam[])[0]
        ?.content as string

    // The desktop's prompt: a plan turn. The read runs, and nothing is held.
    const token = (await t.tokens.create('bar', ['commands'])).token
    const res = await t.call('POST', '/v1/commands/plan', {
      token,
      body: { text: 'Give me a weekly report.' },
    })
    expect(await res.json()).toMatchObject({ text: 'Example Portal: steady at three.', plan: null })
    expect(offered(0)).toContain(tool)
    expect(result(1)).toContain('Glow at three.')
    // The rule that says how to write one is in the prompt while the tool is.
    expect(JSON.stringify(t.fakeAi.requests[0]?.system)).toContain(
      REPORT_RULE.slice(0, 40).replaceAll('"', '\\"'),
    )

    // Telegram's door: the same tool, with no portal named in the message.
    const from = t.fakeAi.requests.length
    const answer = await t.assistant.ask(
      'telegram',
      '4242',
      'Give me a weekly report.',
      AbortSignal.timeout(10_000),
    )
    expect(answer.text).toBe('Example Portal: steady at three.')
    expect(answer.tools).toContain(tool)
    const turn = t.fakeAi.requests
      .slice(from)
      .findIndex((r) => r.tools?.some((x) => 'name' in x && x.name === tool))
    expect(turn).toBeGreaterThanOrEqual(0)
    expect(result(t.fakeAi.requests.length - 1)).toContain('Glow at three.')
  })
})
