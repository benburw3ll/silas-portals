// Quit That's inspiring line (#446): the templates and their facts, no repeat within the last 5
// check-ins, its place between the research and the benefits, what is remembered and when, and the
// fresh take's facts, over an in-memory database with synthetic habits and a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  checkIn,
  dashboard,
  evidence,
  habits,
  importEvidence,
  log,
  reviewEvidence,
  setBenefits,
  updateHabit,
} from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'
import { NO_LINE, pickLine, remember, TEMPLATES, type Facts } from '../server/inspiration.ts'
import { habits as habitTable } from '../server/schema.ts'

/** Every fact true but the time to the usual gap, which is already passed. */
const GAPS = { minutesSinceLast: 150, usualGapMinutes: 90, longestGapThisWeek: 300 }
const ALL: Facts = { ...GAPS, waitedThisWeek: 2, avg7: 2.5, prevAvg7: 4, streakDays: 3 }
const NONE = Object.fromEntries(Object.keys(ALL).map((k) => [k, null])) as Record<keyof Facts, null>
const NEAR: Facts = { ...ALL, minutesSinceLast: 60 }

const trueIds = (f: Partial<Facts>) =>
  TEMPLATES.filter((t) => t.when({ ...NONE, ...f })).map((t) => t.id)

describe('the templates', () => {
  it('shows each one only when its fact is true, and never with a missing fact', () => {
    expect(trueIds({})).toEqual([])
    expect(trueIds({ minutesSinceLast: 150, usualGapMinutes: 90 })).toEqual(['past-usual'])
    expect(trueIds({ minutesSinceLast: 60, usualGapMinutes: 90 })).toEqual(['near-usual'])
    expect(trueIds({ minutesSinceLast: 90, usualGapMinutes: 90 })).toEqual([])
    // Past the usual gap but written the same ("1 day"): not said.
    expect(trueIds({ minutesSinceLast: 1441, usualGapMinutes: 1440 })).toEqual([])
    expect([...trueIds({ minutesSinceLast: 150 }), ...trueIds({ usualGapMinutes: 90 })]).toEqual([])
    expect(trueIds({ longestGapThisWeek: 60 })).toEqual(['longest-gap'])
    expect(trueIds({ longestGapThisWeek: 59 })).toEqual([])
    expect(trueIds({ waitedThisWeek: 1 })).toEqual(['waited-week'])
    expect(trueIds({ waitedThisWeek: 0 })).toEqual([])
    expect(trueIds({ avg7: 2.5, prevAvg7: 4 })).toEqual(['average-down'])
    // Lower, but written the same ("3"): not said; higher, or one week missing: not said.
    expect(trueIds({ avg7: 3.01, prevAvg7: 3.04 })).toEqual([])
    expect(trueIds({ avg7: 4, prevAvg7: 2.5 })).toEqual([])
    expect(trueIds({ avg7: 2.5 })).toEqual([])
    expect(trueIds({ streakDays: 1 })).toEqual(['streak'])
    expect(trueIds({ streakDays: 0 })).toEqual([])
  })

  it('says only the numbers it is given, with no guilt words', () => {
    const texts = [
      ...TEMPLATES.filter((t) => t.when(ALL)).map((t) => t.text(ALL)),
      ...TEMPLATES.filter((t) => t.id === 'near-usual').map((t) => t.text(NEAR)),
    ]
    expect(texts).toEqual([
      "You've already waited 2h 30m, longer than your usual gap of 1h 30m.",
      'Your longest gap this week was 5h. Every wait like that adds up.',
      "You've waited out 2 urges this week.",
      'Your daily average is down to 2.5 from 4 the week before.',
      '3 days in a row at or under your limit.',
      '30 min more and you pass your usual gap.',
    ])
    const one = { ...NONE, waitedThisWeek: 1, streakDays: 1 }
    expect(TEMPLATES.filter((t) => t.when(one)).map((t) => t.text(one))).toEqual([
      "You've waited out 1 urge this week.",
      '1 day in a row at or under your limit.',
    ])
    for (const t of texts) expect(t).not.toMatch(/\b(should|failed|bad|only)\b/i)
  })

  it('never repeats a line within the last 5 shown, and gives none when every true one was', () => {
    let recent: string[] = []
    const show = (f: Facts) => {
      const line = pickLine(f, recent)
      if (line !== null) recent = remember(recent, line.id)
      return line?.id ?? null
    }
    // Five check-ins past the usual gap, then one before it: six different lines, in order.
    const six = [show(ALL), show(ALL), show(ALL), show(ALL), show(ALL), show(NEAR)]
    expect(six).toEqual(TEMPLATES.map((t) => t.id))
    expect(recent).toEqual(['near-usual', 'streak', 'average-down', 'waited-week', 'longest-gap'])
    // The first is 6 lines back now, so it comes again; the next one too.
    expect([show(ALL), show(ALL)]).toEqual(['past-usual', 'longest-gap'])
    // With one true fact, the second check-in gets no line (the benefits show).
    recent = []
    const streakOnly = { ...NONE, streakDays: 2 }
    expect([show(streakOnly), show(streakOnly)]).toEqual(['streak', null])
  })

  it('ages by check-ins, so fewer than 5 true lines keep coming back', () => {
    let recent: string[] = []
    // As the check-ins do: the line shown, or that none was.
    const show = (f: Facts) => {
      const line = pickLine(f, recent)
      recent = remember(recent, line?.id ?? NO_LINE)
      return line?.id ?? null
    }
    const thirty = (f: (i: number) => Facts) => Array.from({ length: 30 }, (_, i) => show(f(i)))
    // One true line: every sixth check-in, never gone for good.
    const streakOnly = { ...NONE, streakDays: 2 }
    const shown = thirty(() => streakOnly)
    expect(shown.flatMap((id, i) => (id === null ? [] : [i]))).toEqual([0, 6, 12, 18, 24])
    expect(recent).toEqual([NO_LINE, NO_LINE, NO_LINE, NO_LINE, NO_LINE])
    // No waits, no streak, a flat average: three lines, each still showing in the last ten.
    recent = []
    const flat = { ...NONE, usualGapMinutes: 90, longestGapThisWeek: 300, avg7: 3, prevAvg7: 3 }
    const mixed = thirty((i) => ({ ...flat, minutesSinceLast: i % 2 === 0 ? 150 : 60 }))
    expect(new Set(mixed.slice(20))).toEqual(
      new Set(['past-usual', 'longest-gap', 'near-usual', null]),
    )
  })
})

const START = new Date('2026-03-01T00:00:00.000Z')
/** A time `day` days after March 1 (UTC, as the owner's zone is here). */
const on = (day: number, hour: number, minute = 0) =>
  new Date(START.getTime() + ((day * 24 + hour) * 60 + minute) * 60_000)
const BENEFITS = [{ afterMinutes: 30, kind: 'mental' as const, text: 'Calmer.' }]

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = on(14, 10), more: FakeContextOptions = {}) =>
    fakeContext({ now, db, owner: { timeZone: 'UTC' }, ...more })
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = make().ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  const command = instance.commands[0]
  if (command === undefined) throw new Error('no command')
  /** The habit's remembered lines, as stored. */
  const recentOf = async (id: string) =>
    (
      await make()
        .ctx.db.select({ recent: habitTable.recentLines })
        .from(habitTable)
        .where(eq(habitTable.id, id))
    )[0]?.recent
  /** Habit A from March 1: 4 uses a day the first week, 2 the second, and an urge waited out. */
  const withHistory = async () => {
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } }, make(on(0, 8)).ctx)
    await call(setBenefits, { habit: a.id, benefits: BENEFITS }, make(on(0, 8)).ctx)
    for (let day = 0; day < 14; day++) {
      for (const hour of day < 7 ? [9, 11, 13, 15] : [9, 15]) {
        await call(log, { habit: a.id }, make(on(day, hour)).ctx)
      }
    }
    await call(log, { habit: a.id, kind: 'waited' }, make(on(13, 20)).ctx)
    return a
  }
  /** Telegram's check-in from "If you wait" on. */
  const block = async (id: string, ctx: PluginContext) => {
    const text = (await command.run(`c ${id}`, ctx)).text
    return text.slice(text.indexOf('\n\n') + 2).split('\n')
  }
  return { make, call, recentOf, withHistory, block }
}

describe('the inspiring line in the check-in', () => {
  it("rotates through check-ins, remembering the last 5 check-ins' lines", async () => {
    const { make, call, recentOf, withHistory } = setup()
    const a = await withHistory()
    // Reading the habits or the dashboard remembers nothing.
    await call(habits, {})
    await call(dashboard, {})
    expect(await recentOf(a.id)).toEqual([])

    const shown: (string | null)[] = []
    for (let i = 0; i < 6; i++)
      shown.push((await call(checkIn, { habit: a.id })).inspiration?.text ?? null)
    expect(shown).toEqual([
      "You've already waited 19h, longer than your usual gap of 12h.",
      'Your longest gap this week was 19h. Every wait like that adds up.',
      "You've waited out 1 urge this week.",
      'Your daily average is down to 2 from 4 the week before.',
      '14 days in a row at or under your limit.',
      null,
    ])
    // The sixth showed none, and remembers that, so the first line is 6 check-ins back now.
    const four = ['streak', 'average-down', 'waited-week', 'longest-gap']
    expect(await recentOf(a.id)).toEqual([NO_LINE, ...four])

    // After a use, the time to the usual gap holds: a new line, and the oldest is let go.
    await call(log, { habit: a.id }, make(on(14, 10, 30)).ctx)
    const next = await call(checkIn, { habit: a.id }, make(on(14, 11)).ctx)
    expect(next.inspiration?.id).toBe('near-usual')
    expect(await recentOf(a.id)).toEqual(['near-usual', NO_LINE, ...four.slice(0, 3)])
  })

  it('comes after approved research and before the saved benefits; no history gets the benefits', async () => {
    const { make, call, recentOf, withHistory, block } = setup()
    const a = await withHistory()
    const ctx = make().ctx
    // No research: the line, not the benefits, in Telegram's check-in.
    expect(await block(a.id, ctx)).toEqual([
      '**If you wait:**',
      "You've already waited 19h, longer than your usual gap of 12h.",
    ])
    expect(await recentOf(a.id)).toEqual(['past-usual'])

    // An approved finding for this time beats the line: each such check-in remembers no line.
    const source = { title: 'Example Study 1', year: 2020, url: 'https://example.org/paper-1' }
    const finding = { claim: 'Example claim 1.', fromMinutes: 60, toMinutes: 2880 }
    const more = { kind: 'mental', topic: 'benefit', strength: 'moderate', source }
    await call(importEvidence, { habit: a.id, items: [{ ...finding, ...more }] }, ctx)
    const [item] = (await call(evidence, { habit: a.id }, ctx)).items
    await call(reviewEvidence, { id: item?.id ?? 0, status: 'approved' }, ctx)
    const s = await call(checkIn, { habit: a.id }, ctx)
    expect([s.evidence?.claim, s.inspiration]).toEqual(['Example claim 1.', null])
    expect((await block(a.id, ctx))[1]).toBe('- ✓ Now: Example claim 1.')
    expect(await recentOf(a.id)).toEqual([NO_LINE, NO_LINE, 'past-usual'])

    // A habit with no history: no fact holds, so the saved benefits, never an empty block.
    const b = await call(addHabit, { name: 'Habit B', plan: { startLimit: 3 } }, ctx)
    expect(await block(b.id, ctx)).toEqual([
      'No benefits saved yet. Add them in the Quit That widget.',
    ])
    await call(setBenefits, { habit: b.id, benefits: BENEFITS }, ctx)
    expect((await call(checkIn, { habit: b.id }, ctx)).inspiration).toBeNull()
    expect(await block(b.id, ctx)).toEqual(['**If you wait:**', '- In 30 min: Calmer.'])
    expect(await recentOf(b.id)).toEqual([NO_LINE, NO_LINE, NO_LINE])
  })

  it('still checks in when the line cannot be remembered', async () => {
    const { make, call, recentOf, withHistory } = setup()
    const a = await withHistory()
    const warned: unknown[] = []
    const sink = () => undefined
    const warn = (obj: object, msg?: string) => warned.push([obj, msg])
    const f = make(on(14, 10), { log: { debug: sink, info: sink, warn, error: sink } })
    // The database as it is, but every update fails.
    const db = Object.create(f.ctx.db) as typeof f.ctx.db
    db.update = () => {
      throw new Error('disk full')
    }
    const s = await call(checkIn, { habit: a.id }, { ...f.ctx, db })
    expect(s.inspiration?.id).toBe('past-usual')
    const logged = { habit: a.id, err: expect.any(Error) as unknown }
    expect(warned).toEqual([[logged, 'inspiring line not remembered']])
    expect(await recentOf(a.id)).toEqual([])
  })

  it('gives a fresh take the same facts, and remembers no line the take replaced', async () => {
    const { make, call, recentOf, withHistory, block } = setup()
    const a = await withHistory()
    await call(updateHabit, { habit: a.id, freshAi: true })
    const f = make(on(14, 10), { reply: () => ({ text: 'A take from the numbers.' }) })
    expect(await block(a.id, f.ctx)).toEqual(['✨ A take from the numbers.'])
    // Nor the widget's check-in: it asks for the take, which shows instead.
    expect((await call(checkIn, { habit: a.id }, f.ctx)).inspiration?.id).toBe('past-usual')
    expect(await recentOf(a.id)).toEqual([NO_LINE, NO_LINE])
    const [request] = f.asked
    expect(request?.system).toContain('never a general quote')
    const content = request?.messages[0]?.content
    const lines = (typeof content === 'string' ? content : '').split('\n')
    expect(lines).toEqual(
      expect.arrayContaining([
        'Since the last one: 19h',
        'Usual gap: 12h',
        'Longest gap this week: 19h',
        'Urges waited out this week: 1',
        'Daily average, last 7 days: 2',
        'Daily average, the week before: 4',
        'Days in a row at or under the limit: 14',
      ]),
    )
  })
})
