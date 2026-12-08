// Proof of the brain (#207): one question that only three portals together answer, on a fixture
// home with two weeks of synthetic data (fixtures/brain-home.ts). With the fake AI client, it
// checks what Silas is offered: the three portals' masters and no other, each one's daily lines
// for today and the past week within ADR-0025's limits, only their tools, and tool results that
// carry the numbers an answer needs. Physique, with one check-in, is the portal the question
// doesn't touch. `missing()` names whatever is short, so the second case shows the check fails
// when one portal's daily line is gone.
import type Anthropic from '@anthropic-ai/sdk'
import { dayWords, type PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { physiquePlugin } from '../../../plugins/physique/server/index.ts'
import { checkins } from '../../../plugins/physique/server/schema.ts'
import { quitThatPlugin } from '../../../plugins/quit-that/server/index.ts'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { dayName } from '../src/time.ts'
import {
  DAYS,
  figuresNotIn,
  type FixtureDay,
  HABIT,
  MEAL_ITEMS,
  NOW,
  PAST_WEEK,
  QUESTION,
  seedBrainHome,
  TOUCHED,
} from './fixtures/brain-home.ts'
import { testApp } from './helpers.ts'

type Request = Anthropic.MessageCreateParamsNonStreaming

const MASTERS_HEAD = "What each portal's master holds (the owner's settings; follow them):\n"
const TODAY_HEAD = '[Today in these portals'

let ids = 0
const use = (name: string): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input: {},
  caller: { type: 'direct' },
})

/** A synthetic answer that links the portals, with figures from the fixture only. */
const ANSWER =
  'Yes: the days you went over your Zorbles limit of 2 (4 on Sat 9, 3 on Mon 11, 4 on Wed 13) were your weakest meal days, 3 or 4 of 6 items. Your weight still went from 181.4 to 180.8 lbs.'

const script =
  (replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

const textOf = (x: unknown): string =>
  typeof x === 'string'
    ? x
    : Array.isArray(x)
      ? x.map((b) => ((b as { text?: unknown }).text as string | undefined) ?? '').join('\n')
      : ''

/** The tool results a request sends back, parsed, in the order the tools were called. */
const resultsOf = (req: Request | undefined): unknown[] =>
  ((req?.messages.at(-1)?.content ?? []) as Anthropic.ToolResultBlockParam[]).map((r): unknown =>
    JSON.parse(textOf(r.content)),
  )

/** One portal's lines in the user turn: its first line and its indented past days. */
function linesOf(today: string, name: string): string | null {
  const lines = today.split('\n')
  const start = lines.findIndex((l) => l.startsWith(`- ${name}: `))
  if (start < 0) return null
  const end = lines.findIndex((l, k) => k > start && !l.startsWith('  '))
  return lines.slice(start, end < 0 ? undefined : end).join('\n')
}

/**
 * A fixture day's line from each portal: meal's and the habit's carry the day's counts, the
 * scale's says whether it was used.
 */
function lineOf(name: (typeof TOUCHED)[number]['name'], d: FixtureDay): string {
  if (name === 'Meal') return `${String(d.meal)} of ${String(MEAL_ITEMS)} meal items checked off.`
  if (name === 'Quit That') {
    // Each habit logged that day, by name, its counts above 0 (#1358).
    const said = [
      ...(d.had > 0 ? [`${String(d.had)} had`] : []),
      ...(d.waited > 0 ? [`${String(d.waited)} waited out`] : []),
    ]
    return `Logged: ${HABIT.name} ${said.join(', ')}.`
  }
  const last = DAYS.filter((x) => x.day < d.day && x.lbs !== null).at(-1)?.day ?? ''
  // A past day is a stored one: its last weigh-in by weekday and date, never an ISO date (#1442).
  return d.lbs === null ? `No weigh-in; the last was on ${dayWords(last)}.` : 'Weighed in.'
}

/**
 * What Silas was offered for QUESTION that falls short, as one line each; none when it has all
 * it needs. `first` is the turn's first request, `second` the one with the tool results.
 */
function missing(
  first: Request | undefined,
  second: Request | undefined,
  logged: readonly string[],
): string[] {
  const out: string[] = []
  const system = textOf(first?.system)
  // The masters: the three touched portals' and no other.
  const masters = system.includes(MASTERS_HEAD) ? (system.split(MASTERS_HEAD)[1] ?? '') : ''
  const mastered = masters
    .split('\n')
    .filter((l) => l.startsWith('- '))
    .map((l) => l.slice(2))
  if (JSON.stringify(mastered) !== JSON.stringify(TOUCHED.map((p) => p.name))) {
    out.push(`masters: ${mastered.join(', ')}`)
  }
  // Within ADR-0025's limits: core cuts what is over them (fit(), cleanLine()) and says so.
  for (const line of logged.filter((l) => l.includes('cut to its limit'))) {
    const { msg, plugin } = JSON.parse(line) as { msg: string; plugin?: string }
    out.push(`cut: ${msg} (${plugin ?? '?'})`)
  }

  // The daily lines: today's and each day of the past week, per touched portal, in full.
  const turn = textOf(first?.messages.at(-1)?.content)
  const at = turn.indexOf(TODAY_HEAD)
  const today = at < 0 ? '' : turn.slice(at, turn.indexOf(QUESTION)).trim()
  if (today.includes('- Physique')) out.push('daily lines: an untouched portal')
  for (const { name } of TOUCHED) {
    const lines = linesOf(today, name)
    if (lines === null) {
      out.push(`${name}: no daily lines`)
      continue
    }
    if (lines.includes('no line yet today.')) out.push(`${name}: no line for today`)
    for (const d of PAST_WEEK) {
      const head = `  ${dayName(d.day)} ${d.day}: `
      const line = lines.split('\n').find((l) => l.startsWith(head))
      if (line === undefined) out.push(`${name}: no line for ${d.day}`)
      else if (line !== head + lineOf(name, d)) out.push(`${name}: ${d.day} says "${line.trim()}"`)
    }
  }

  // Only the touched portals' tools loaded, and core's own; the rest go deferred (#1184).
  const prefixes = [...TOUCHED.map((p) => `${p.id}_`), 'assistant_']
  const loaded = (first?.tools ?? []).filter((t) => 'input_schema' in t && t.defer_loading !== true)
  for (const tool of loaded) {
    const name = (tool as Anthropic.Tool).name
    if (!prefixes.some((p) => name.startsWith(p))) out.push(`tools: ${name}`)
  }

  // The tool results: each day's Zorbles and weigh-ins, and the fortnight of meal days.
  const [habit, meal, weight] = resultsOf(second) as [
    { habits?: { name: string; days: { day: string; had: number; limit: number | null }[] }[] },
    { days?: number },
    { entries?: { date: string; weight: number }[] },
  ]
  const days = habit.habits?.find((h) => h.name === HABIT.name)?.days ?? []
  for (const d of PAST_WEEK) {
    const got = days.find((x) => x.day === d.day)
    if (got?.had !== d.had || got.limit !== HABIT.limit) out.push(`habit result: ${d.day}`)
    const weighed = weight.entries?.find((x) => x.date === d.day)?.weight ?? null
    if (weighed !== d.lbs) out.push(`weight result: ${d.day}`)
  }
  if (meal.days !== DAYS.length - 1) out.push(`meal result: ${String(meal.days)} days`)
  return out
}

/** The fixture home, the question asked once, and the requests the fake model got. */
async function ask(plugins: PluginDef[]) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  const logged: string[] = []
  const t = await testApp({
    plugins,
    log: pino({ level: 'warn' }, { write: (line: string) => void logged.push(line) }),
    respond: script([
      { content: [use('quit-that_history'), use('meal_history'), use('weight_history')] },
      { text: ANSWER },
    ]),
  })
  await t.profile.update({ units: { weight: 'lb', length: 'cm', temperature: 'c' } })
  await seedBrainHome(t.db.plugins)
  // The untouched portal's one row, a check-in before the fortnight: a daily line on every day.
  await t.db.plugins.insert(checkins).values({
    ord: 0,
    data: JSON.stringify({
      date: '2030-02-28',
      saved_at: '2030-02-28T07:30:00.000+00:00',
      kind: 'checkin',
      weight: null,
      note: '',
      photos: [],
      status: 'pending review',
      scores: null,
    }),
  })
  await t.daily.backfill(DAYS.length - 1)
  const result = await t.assistant.ask('hub', 'hub', QUESTION, AbortSignal.timeout(10_000))
  const [first, second] = t.fakeAi.requests
  return { result, first, second, logged }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('proof of the brain: one question across three portals (#207)', () => {
  it('offers Silas the three masters, their daily lines uncut and the numbers in tool results', async () => {
    const { result, first, second, logged } = await ask([
      mealPlugin(),
      physiquePlugin(),
      quitThatPlugin(),
      weightPlugin(),
    ])
    // Named in the question ("Zorbles" is the habit's name), so no router call.
    expect(result).toMatchObject({
      portals: TOUCHED.map((p) => p.id),
      allPortals: false,
      portalReason: 'named',
      tools: ['quit-that_history', 'meal_history', 'weight_history'],
      text: ANSWER,
    })
    expect(missing(first, second, logged)).toEqual([])
    // The daily lines change by day, so they stay out of the cached system prompt.
    expect(textOf(first?.system)).not.toMatch(/meal items checked off|waited out|Weighed in/)
    // Every figure in the answer is in what Silas was given.
    const given = [textOf(first?.messages.at(-1)?.content), JSON.stringify(resultsOf(second))]
    expect(figuresNotIn(ANSWER, given)).toEqual([])
    expect(figuresNotIn(`${ANSWER} You slept 7.5 hours.`, given)).toEqual(['7.5'])
  })

  it("falls short, and says where, when one portal's daily line is removed", async () => {
    // No line at all; its `active` stays, which its master's `learns.quiet` needs (#513).
    const meal = mealPlugin()
    const active = meal.knows?.active
    const noLine: PluginDef = {
      ...meal,
      knows: { dailyLine: () => null, ...(active === undefined ? {} : { active }) },
    }
    const { first, second, logged } = await ask([
      noLine,
      physiquePlugin(),
      quitThatPlugin(),
      weightPlugin(),
    ])
    expect(missing(first, second, logged)).toEqual(['Meal: no daily lines'])
  })
})
