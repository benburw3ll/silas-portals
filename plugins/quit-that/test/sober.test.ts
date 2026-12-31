// The sober counter: its maths and words (../sober.ts), then its actions, the next-day question,
// the glance line and /sober over an in-memory database, with synthetic counters.
import { type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  answerSober,
  archiveSober,
  resetSober,
  setSoberDate,
  sober,
  soberBoard,
  startSober,
  undoSoberReset,
} from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'
import { soberCheck, soberCommand } from '../server/sober.ts'
import {
  nextMilestone,
  patternLines,
  resetsByWeekday,
  soberDays,
  soberState,
  soberStats,
  spanShort,
  spanWords,
  statsLine,
  type SoberSpan,
} from '../sober.ts'

/** 10:00 AM on a Tuesday in the test owner's zone. */
const T0 = new Date('2026-03-03T15:00:00.000Z')
const DAY = 86_400_000
const at = (days: number, minutes = 0) => new Date(T0.getTime() + days * DAY + minutes * 60_000)

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = T0, more: FakeContextOptions = {}) =>
    fakeContext({ now, db, owner: { timeZone: 'America/New_York' }, ...more })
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
  const job = instance.jobs.find((j) => j.name === 'quit-that.soberChecks')
  if (job === undefined) throw new Error('no job')
  const tick = async (now: Date, more: FakeContextOptions = {}) => {
    const f = make(now, more)
    await job.run(f.job)
    return f
  }
  const only = async (now: Date) => {
    const [c] = (await call(sober, {}, make(now).ctx)).counters
    if (c === undefined) throw new Error('no counter')
    return c
  }
  return { instance, make, call, tick, only, job }
}

describe('the maths', () => {
  it('says a streak in words and finds the next milestone', () => {
    expect([45, 845, 17_520, 172_800].map(spanWords)).toEqual(['45m', '14h 05m', '12d 4h', '120d'])
    expect([45, 845, 6480, 30_240].map(spanShort)).toEqual(['45m', '14h', '4.5d', '21d'])
    // 12 days in: 2 weeks next, a quarter of the way from 10 days.
    expect(nextMilestone(12 * 1440 - 720)).toMatchObject({
      days: 14,
      label: '2 weeks',
      minutesLeft: 2 * 1440 + 720,
    })
    expect(nextMilestone(1825 * 1440).label).toBe('6 years')
    expect(soberState({ startDay: '2026-03-03', confirmed: false }, '2026-03-03')).toBe('waiting')
    expect(soberState({ startDay: '2026-03-03', confirmed: false }, '2026-03-04')).toBe('asking')
    expect(soberState({ startDay: '2026-03-03', confirmed: true }, '2026-03-09')).toBe('sober')
  })

  it('counts the streaks, the days and the patterns', () => {
    // Four streaks ended on Fridays and a Saturday, each in the evening; one lapse of two days.
    const span = (from: string, to: string | null, restart?: string): SoberSpan => ({
      startedAt: `${restart ?? from}T23:30:00.000Z`,
      startDay: restart ?? from,
      endedAt: to === null ? null : `${to}T23:30:00.000Z`,
      endDay: to,
    })
    const spans = [
      span('2026-01-01', '2026-01-09'),
      span('2026-01-09', '2026-01-16'),
      span('2026-01-16', '2026-01-24', '2026-01-18'),
      span('2026-01-24', '2026-02-06'),
      span('2026-02-06', null),
    ]
    const now = new Date('2026-03-03T15:00:00.000Z')
    const stats = soberStats(spans, now, '2026-03-03')
    expect(stats).toMatchObject({
      resets: 4,
      bestIsCurrent: true,
      bestEndedMinutes: 13 * 1440,
      medianMinutes: 7.5 * 1440,
      trackedDays: 62,
      // Four reset days and the two days of the lapse.
      soberDays: 56,
      resets30: 1,
      resets90: 4,
      rank: 1,
      trend: { recentMinutes: 9.5 * 1440, beforeMinutes: 7.5 * 1440, count: 2 },
    })
    expect(resetsByWeekday(spans)).toEqual([0, 0, 0, 0, 3, 1, 0])
    expect(soberDays(spans, '2026-01-15', '2026-01-19', '2026-03-03').map((d) => d.kind)).toEqual([
      'sober',
      'reset',
      'lapse',
      'lapse',
      'sober',
    ])
    // While the open streak's question is unanswered, the days after its start are not known:
    // neither sober nor tracked.
    expect(
      soberDays(spans, '2026-02-06', '2026-02-08', '2026-03-03', true).map((d) => d.kind),
    ).toEqual(['reset', 'none', 'none'])
    expect(soberStats(spans, now, '2026-03-03', true)).toMatchObject({
      trackedDays: 37,
      soberDays: 31,
    })
    const byHour = Array.from({ length: 24 }, (_, h) => (h === 18 ? 4 : 0))
    expect(
      patternLines({ stats, byWeekday: resetsByWeekday(spans), byHour, currentMinutes: 24 * 1440 }),
    ).toEqual([
      'Most resets fall on Fridays: 3 of 4.',
      '4 of 4 resets came in the evening, between 6 PM and 12 AM.',
      'Half your streaks ended within 7.5d. This one is past that.',
      'Your last 2 streaks averaged 9.5d, up from 7.5d before.',
      'Sober on 56 of 62 days tracked (90%).',
    ])
    expect(statsLine(stats)).toBe('Longest yet · avg 8.5d · 4 resets')
  })
})

describe('a counter', () => {
  it('starts from a sober date, and a reset keeps the streak and waits for tomorrow', async () => {
    const { call, make, only } = setup()
    const started = await call(startSober, { at: at(-10).toISOString() })
    expect(started.counter).toMatchObject({
      name: 'Sober',
      state: 'sober',
      since: at(-10).toISOString(),
      minutes: 10 * 1440,
      next: { days: 14, label: '2 weeks', minutesLeft: 4 * 1440 },
      stats: { resets: 0, bestIsCurrent: true },
      patterns: [],
    })
    expect(started.message).toBe('Counting from Sat, Feb 21 at 10:00 AM.')
    await expect(call(startSober, {})).rejects.toThrow(
      'A sober counter called "Sober" already runs',
    )
    await expect(call(startSober, { name: 'B', at: at(1).toISOString() })).rejects.toThrow(
      "A sober date can't be in the future.",
    )

    const f = make(at(0, 30))
    const reset = await call(resetSober, {}, f.ctx)
    expect(reset.counter).toMatchObject({
      state: 'waiting',
      since: at(0, 30).toISOString(),
      minutes: 0,
      lastResetAt: at(0, 30).toISOString(),
      lastStreakMinutes: 10 * 1440 + 30,
      undoable: true,
      stats: { resets: 1, bestIsCurrent: false, bestMinutes: 10 * 1440 + 30 },
    })
    expect(reset.message).toContain('That streak ran 10d.')
    expect(f.emitted).toEqual([
      {
        topic: 'quit-that.soberReset',
        payload: {
          counterId: reset.counter.id,
          at: at(0, 30).toISOString(),
          day: '2026-03-03',
          streakDays: 10,
        },
      },
      { topic: 'quit-that.updated', payload: { at: at(0, 30).toISOString(), habitId: null } },
    ])
    // The same day it only waits; from the next it asks.
    expect((await only(at(0, 600))).state).toBe('waiting')
    expect((await only(at(1))).state).toBe('asking')
    // The board lists both streaks, oldest first.
    const [board] = (await call(soberBoard, {}, make(at(1)).ctx)).counters
    expect(board?.streaks.map((s) => [s.endedAt === null, s.minutes])).toEqual([
      [false, 10 * 1440 + 30],
      [true, 1440 - 30],
    ])
  })

  it('"yes, still not sober" moves the count to now and asks again; "no" keeps the sober date', async () => {
    const { call, make, only } = setup()
    await call(startSober, { at: at(-10).toISOString() })
    await call(resetSober, {})
    // Nothing to answer while it runs, and an answer needs a reset first.
    const yes = await call(answerSober, { sober: false }, make(at(1, 20)).ctx)
    expect(yes.counter).toMatchObject({
      state: 'waiting',
      since: at(1, 20).toISOString(),
      undoable: false,
      stats: { resets: 1 },
    })
    expect(yes.message).toBe('OK. The count starts again from now, and it asks again tomorrow.')
    expect((await only(at(2))).state).toBe('asking')

    const no = await call(answerSober, { sober: true }, make(at(2, 5)).ctx)
    expect(no.counter).toMatchObject({
      state: 'sober',
      // The sober date is the last moment known not sober, not the moment of the answer.
      since: at(1, 20).toISOString(),
      minutes: 1440 - 15,
      stats: { resets: 1 },
    })
    expect(no.message).toBe('Sober since yesterday at 10:20 AM: 23h 45m so far.')
    await expect(call(answerSober, { sober: true }, make(at(2, 6)).ctx)).rejects.toThrow(
      'Nothing to answer: the counter is running.',
    )
  })

  it('takes a reset back until it is answered, and moves the sober date', async () => {
    const { call, make } = setup()
    await call(startSober, { at: at(-10).toISOString() })
    await call(resetSober, {})
    const undone = await call(undoSoberReset, {}, make(at(0, 5)).ctx)
    expect(undone.counter).toMatchObject({
      state: 'sober',
      since: at(-10).toISOString(),
      lastResetAt: null,
      stats: { resets: 0 },
    })
    await expect(call(undoSoberReset, {})).rejects.toThrow('There is no open reset to take back.')

    // A reset dated yesterday is due its question at once. Then "still not sober": too late to
    // take it back.
    const dated = await call(resetSober, { at: at(-1).toISOString() }, make(at(0, 10)).ctx)
    expect(dated.counter.state).toBe('asking')
    expect(dated.message).toContain('it asks now whether you are still not sober.')
    await call(answerSober, { sober: false }, make(at(0, 20)).ctx)
    await expect(call(undoSoberReset, {}, make(at(0, 30)).ctx)).rejects.toThrow(
      "That reset can't be taken back",
    )
    // The owner's own date settles it: after the reset, and it confirms the streak.
    await expect(
      call(setSoberDate, { at: at(-2).toISOString() }, make(at(0, 30)).ctx),
    ).rejects.toThrow('That is before the last reset')
    const moved = await call(setSoberDate, { at: at(0, -60).toISOString() }, make(at(0, 30)).ctx)
    expect(moved.counter).toMatchObject({ state: 'sober', since: at(0, -60).toISOString() })
  })

  it('names the counter when there are several, and removes one', async () => {
    const { call } = setup()
    const a = await call(startSober, { name: 'Counter A' })
    await call(startSober, { name: 'Counter B' })
    await expect(call(resetSober, {})).rejects.toThrow(
      'Which sober counter? Yours: Counter A, Counter B.',
    )
    expect((await call(resetSober, { counter: 'counter b' })).counter.state).toBe('waiting')
    expect(await call(archiveSober, { counter: a.counter.id })).toEqual({ counterId: a.counter.id })
    expect((await call(sober, {})).counters.map((c) => c.name)).toEqual(['Counter B'])
  })
})

describe('the question, the day after', () => {
  it('tells the widgets at the start of the day and sends the alert once its hour has come', async () => {
    const { call, make, tick, only } = setup()
    const { counter } = await call(startSober, { at: at(-10).toISOString() })
    await call(resetSober, {})
    // The reset's own day: nothing.
    const sameDay = await tick(at(0, 300))
    expect([sameDay.raised, sameDay.emitted]).toEqual([[], []])
    // 6:00 AM the next day: the card asks, the alert waits for 9.
    const early = await tick(at(1, -240))
    expect(early.raised).toEqual([])
    expect(early.emitted.map((e) => e.topic)).toEqual(['quit-that.updated'])
    const hour = await tick(at(1))
    expect(hour.emitted).toEqual([])
    expect(hour.raised).toEqual([
      {
        alert: 'quit-that.soberCheck',
        key: counter.id,
        status: 'sent',
        message: {
          text: '**Sober**: reset yesterday at 10:00 AM. Still not sober?',
          buttons: [
            [
              { text: 'Yes, still not sober', id: 'yes' },
              { text: "No, I'm sober", id: 'no' },
            ],
          ],
        },
      },
    ])
    // Asked once a day, however often the job runs.
    expect((await tick(at(1, 5))).raised).toEqual([])

    // The alert's own button answers it, and ends it through its answer.
    const pressed = make(at(1, 30))
    const answer = await soberCheck.onButton({ key: counter.id, button: 'no' }, pressed.ctx)
    expect(answer).toEqual({
      text: '**Sober**: Sober since yesterday at 10:00 AM: 1d so far.',
      resolve: true,
    })
    expect(pressed.resolved).toEqual([])
    expect((await only(at(1, 31))).state).toBe('sober')
    expect((await tick(at(2))).raised).toEqual([])
  })

  it('answers in the app too, which ends the alert; switched off, only the widgets ask', async () => {
    const { call, make, tick, job } = setup()
    const { counter } = await call(startSober, { at: at(-3).toISOString() })
    await call(resetSober, {})
    const off = await tick(at(1), { alertsOff: ['quit-that.soberCheck'] })
    expect(off.raised.map((r) => r.status)).toEqual(['off'])
    expect(off.emitted.map((e) => e.topic)).toEqual(['quit-that.updated'])
    // Switched on again: sent at the next tick, and the answer in the app ends it.
    const f = make(at(1, 10))
    await job.run(f.job)
    expect(f.raised.map((r) => r.status)).toEqual(['sent'])
    await call(answerSober, { sober: false }, f.ctx)
    expect(f.resolved).toEqual([{ alert: 'quit-that.soberCheck', key: counter.id, text: null }])
  })
})

describe('the other doors', () => {
  it('says the counter on the tile line and in the daily line', async () => {
    const { instance, call, make } = setup()
    const line = (now: Date) => instance.glance?.('line', make(now).ctx)
    const daily = (day: string, now: Date) => instance.knows?.dailyLine(day, make(now).ctx)
    // No counter: the line every portal gets.
    expect(await line(T0)).toEqual({ value: 'Nothing logged yet.', state: '', tone: 'neutral' })
    await call(startSober, { at: at(-12).toISOString() })
    expect(await line(T0)).toEqual({
      value: 'Sober 12d',
      state: 'No resets yet · 2 weeks in 2d',
      tone: 'neutral',
    })
    expect(await daily('2026-03-03', T0)).toBe('Sober 12 days.')
    await call(resetSober, {})
    expect(await daily('2026-03-03', at(0, 5))).toBe('Sober counter reset after 12 days.')
    // The day after, unanswered: nobody has said it was a sober day.
    expect(String(await daily('2026-03-04', at(1)))).not.toMatch(/sober/i)
    expect(await line(at(1))).toEqual({
      value: 'Still not sober?',
      state: 'Sober: answer in Quit That',
      tone: 'warn',
    })
  })

  it('/sober shows the counter, resets after a second press and offers the answers', async () => {
    const { call, make } = setup()
    const run = (arg: string, now: Date) => soberCommand.run(arg, make(now).ctx)
    expect((await run('', T0)).text).toBe(
      'No sober counter yet. Start one in Quit That, or tell me your sober date.',
    )
    const { counter } = await call(startSober, { at: at(-12).toISOString() })
    const shown = await run('', T0)
    expect(shown.text).toBe(
      '**Sober**: sober 12d, since Thu, Feb 19 at 10:00 AM.\nNo resets yet · next: 2 weeks in 2d',
    )
    expect(shown.buttons).toEqual([[{ text: 'Reset', command: `/sober reset ${counter.id}` }]])
    const sure = await run(`reset ${counter.id}`, T0)
    expect(sure.text).toBe('Reset **Sober** now? It ends a streak of 12d.')
    expect((await call(sober, {})).counters[0]?.state).toBe('sober')
    const done = await run(`reset! ${counter.id}`, T0)
    expect(done.buttons).toEqual([[{ text: '↩ Undo', command: `/sober undo ${counter.id}` }]])
    // The old button pressed again resets nothing, so the reset can still be taken back; and on
    // the day of a reset the list offers Undo, not the answers to a question not asked yet.
    const again = await run(`reset! ${counter.id}`, at(0, 1))
    expect(again.text).toBe('**Sober** is already reset.')
    expect(again.buttons).toEqual(done.buttons)
    expect((await run('', at(0, 2))).buttons).toEqual(done.buttons)
    expect((await call(sober, {}, make(at(0, 3)).ctx)).counters[0]?.undoable).toBe(true)
    const asking = await run('', at(1))
    expect(asking.buttons).toEqual([
      [
        { text: 'Yes, still not sober', command: `/sober yes ${counter.id}` },
        { text: "No, I'm sober", command: `/sober no ${counter.id}` },
      ],
    ])
    expect((await run(`no ${counter.id}`, at(1, 5))).text).toContain('**Sober**: Sober since')
  })
})
