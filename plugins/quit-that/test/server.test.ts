// Quit That on the server: its actions over an in-memory database, with synthetic habits and a
// fake Claude.
import { ActionError, type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  archiveHabit,
  checkIn,
  dashboard,
  draftBenefits,
  freshTake,
  habits,
  history,
  log,
  undo,
  updateHabit,
} from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const minutes = (n: number) => new Date(T0.getTime() + n * 60_000)

function setup(opts: { freshTimeoutMs?: number } = {}) {
  const instance = quitThatPlugin(opts)
  const db = testDb(instance.migrations)
  const make = (now = T0, more: FakeContextOptions = {}) =>
    fakeContext({ now, db, owner: { timeZone: 'America/New_York' }, ...more })
  /** Runs an action as core does: input parsed (defaults applied), output checked. */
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
  return { instance, make, call }
}

describe('habits', () => {
  it('adds habits with a default plan, and finds them by name, alias or id', async () => {
    const { call, make } = setup()
    const f = make()
    const a = await call(addHabit, { name: '  Habit   A ', aliases: ['ha', 'HA', ' '] }, f.ctx)
    expect(a).toMatchObject({
      name: 'Habit A',
      aliases: ['ha'],
      plan: { startLimit: null, goal: 0, stepBy: 1, stepEveryDays: 7 },
      planStart: '2026-03-03',
      benefits: [],
      freshAi: false,
    })
    expect(f.emitted).toEqual([
      { topic: 'quit-that.updated', payload: { at: T0.toISOString(), habitId: a.id } },
    ])
    for (const ref of ['habit a', 'HA!', a.id]) {
      expect((await call(checkIn, { habit: ref })).habitId).toBe(a.id)
    }
    await expect(call(checkIn, { habit: 'nope' })).rejects.toThrow(
      'No habit called "nope". Yours: Habit A.',
    )
  })

  it('refuses a name or alias another habit has, and a goal above the start', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', aliases: ['one'] })
    await expect(call(addHabit, { name: 'ONE' })).rejects.toThrow(
      '"one" already belongs to Habit A.',
    )
    await expect(
      call(addHabit, { name: 'Habit B', plan: { startLimit: 2, goal: 3 } }),
    ).rejects.toThrow('The goal must be at or below the starting limit.')
  })

  it('updates a habit: a plan change restarts the plan, and archiving hides it', async () => {
    const { call, make } = setup()
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } })
    const later = make(new Date('2026-03-10T15:00:00Z')).ctx
    const renamed = await call(updateHabit, { habit: a.id, name: 'Habit B', freshAi: true }, later)
    expect([renamed.name, renamed.freshAi, renamed.planStart]).toEqual([
      'Habit B',
      true,
      '2026-03-03',
    ])
    const replanned = await call(updateHabit, { habit: a.id, plan: { goal: 1 } }, later)
    expect([replanned.plan, replanned.planStart]).toEqual([
      { mode: 'step-down', startLimit: 5, goal: 1, stepBy: 1, stepEveryDays: 7 },
      '2026-03-10',
    ])
    await call(archiveHabit, { habit: 'habit b' })
    expect((await call(habits, {})).habits).toEqual([])
    await expect(call(checkIn, { habit: a.id })).rejects.toThrow('There are no habits yet.')
  })

  it('keeps the plan’s start when only the waking window changes', async () => {
    const { call, make } = setup()
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } })
    expect([a.wakeStart, a.wakeEnd]).toEqual([420, 1380])
    const later = make(new Date('2026-03-10T15:00:00Z')).ctx
    const moved = await call(updateHabit, { habit: a.id, wakeStart: 360, wakeEnd: 1320 }, later)
    expect([moved.wakeStart, moved.wakeEnd, moved.plan, moved.planStart]).toEqual([
      360,
      1320,
      a.plan,
      '2026-03-03',
    ])
    await expect(call(updateHabit, { habit: a.id, wakeStart: 1320 }, later)).rejects.toThrow(
      'The day must start before it ends.',
    )
    await expect(call(addHabit, { name: 'Habit B', wakeStart: 600, wakeEnd: 600 })).rejects.toThrow(
      'The day must start before it ends.',
    )
  })

  it('paces a check-in, even with no history, and not while measuring', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } })
    await call(addHabit, { name: 'Habit B' })
    // 10:00 in the owner's zone: 13 hours of the waking day left for 5.
    expect((await call(checkIn, { habit: 'Habit A' })).pacing).toEqual({
      state: 'on-pace',
      onPaceInMinutes: 0,
      targetGapMinutes: 156,
      usesLeft: 5,
      wakingMinutesLeft: 780,
      reason: 'On pace: one now keeps today at 1 of 5.',
    })
    expect((await call(checkIn, { habit: 'Habit B' })).pacing).toBeNull()
  })
})

describe('checking in and logging', () => {
  it('logs a check-in once, however often its decision is sent', async () => {
    const { call, make } = setup()
    const f = make()
    const habit = await call(addHabit, { name: 'Habit A', plan: { startLimit: 3 } })
    const c = await call(checkIn, { habit: 'Habit A' })
    expect(c).toMatchObject({ count: 0, verdict: 'moderation', freshAi: false })
    const first = await call(log, { habit: 'Habit A', checkInId: c.checkInId }, f.ctx)
    expect(first).toMatchObject({ kind: 'had', count: 1, limit: 3, alreadyLogged: false })
    const again = await call(
      log,
      { habit: 'Habit A', kind: 'waited', checkInId: c.checkInId },
      f.ctx,
    )
    expect(again).toMatchObject({ entryId: first.entryId, kind: 'had', alreadyLogged: true })
    const waited = await call(log, { habit: 'Habit A', kind: 'waited' })
    expect(waited).toMatchObject({ count: 1, waited: 1 })
    // One quit-that.logged for the decision, however often it was sent.
    expect(f.emitted.filter((e) => e.topic === 'quit-that.logged')).toEqual([
      {
        topic: 'quit-that.logged',
        payload: {
          habitId: habit.id,
          entryId: first.entryId,
          kind: 'had',
          day: '2026-03-03',
          at: T0.toISOString(),
          count: 1,
          limit: 3,
          overLimit: false,
          // No unit, no product (#1358).
          amount: null,
          productId: null,
        },
      },
    ])
  })

  it('says on the logged event when the day went over its limit, on the crossing use only (#1067)', async () => {
    const { call, make } = setup()
    const f = make()
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 2 } })
    for (const kind of ['had', 'had', 'waited', 'had', 'had', 'waited'] as const) {
      await call(log, { habit: 'Habit A', kind }, f.ctx)
    }
    const payloads = f.emitted
      .filter((e) => e.topic === 'quit-that.logged')
      .map((e) => e.payload as { kind: string; count: number; limit: number; overLimit: boolean })
    expect(payloads.map((p) => [p.kind, p.count, p.limit, p.overLimit])).toEqual([
      ['had', 1, 2, false],
      ['had', 2, 2, false],
      ['waited', 2, 2, false],
      ['had', 3, 2, true],
      ['had', 4, 2, false],
      ['waited', 4, 2, false],
    ])
    // Still no habit name in the payload.
    expect(JSON.stringify(payloads)).not.toContain('Habit A')
  })

  it('logs with a preset or without, once per check-in, and never names a preset in the logs', async () => {
    const { call, make } = setup()
    const lines: string[] = []
    const sink = (obj: unknown, msg?: string) => {
      lines.push(JSON.stringify({ obj, msg }))
    }
    const ctx = make(T0, { log: { debug: sink, info: sink, warn: sink, error: sink } }).ctx
    const presets = [
      { name: 'Zorb', amount: 1 },
      { name: 'Grand Zorb', amount: 2.5 },
    ]
    await call(
      addHabit,
      { name: 'Habit A', plan: { startLimit: 5 }, presets, limitBy: 'amount', amountUnit: 'zu' },
      ctx,
    )
    const c = await call(checkIn, { habit: 'Habit A' }, ctx)
    const big = await call(
      log,
      { habit: 'Habit A', checkInId: c.checkInId, method: 'grand zorb' },
      ctx,
    )
    expect([big.count, big.total, big.alreadyLogged]).toEqual([1, 2.5, false])
    // The preset pressed again for the same check-in logs nothing more.
    const again = await call(log, { habit: 'Habit A', checkInId: c.checkInId, method: 'Zorb' }, ctx)
    expect([again.entryId, again.alreadyLogged, again.total]).toEqual([big.entryId, true, 2.5])
    // Without a preset, a use counts the first preset's amount.
    const plain = await call(log, { habit: 'Habit A' }, ctx)
    expect([plain.count, plain.total]).toEqual([2, 3.5])
    const given = await call(log, { habit: 'Habit A', amount: 0.5 }, ctx)
    expect(given.total).toBe(4)
    expect(lines.join('\n')).not.toMatch(/zorb|zu\b|2\.5/i)
  })

  it('refuses a preset the habit doesn’t have, writing nothing', async () => {
    const { call } = setup()
    await call(addHabit, {
      name: 'Habit A',
      plan: { startLimit: 5 },
      presets: [{ name: 'Zorb', amount: 1 }],
    })
    await expect(call(log, { habit: 'Habit A', method: 'Zorbulon' })).rejects.toThrow(
      'This habit has no preset by that name.',
    )
    await expect(call(log, { habit: 'Habit A', kind: 'waited', amount: 1 })).rejects.toThrow(
      'An amount goes with a use',
    )
    const c = await call(checkIn, { habit: 'Habit A' })
    expect([c.count, c.waited, c.total, c.limitBy]).toEqual([0, 0, 0, 'uses'])
  })

  it('restarts the plan when what the limit counts changes, not for the unit or presets', async () => {
    const { call, make } = setup()
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } })
    expect([a.amountUnit, a.presets, a.limitBy]).toEqual([null, [], 'uses'])
    const later = make(new Date('2026-03-10T15:00:00Z')).ctx
    const set = await call(
      updateHabit,
      { habit: a.id, amountUnit: ' zu ', presets: [{ name: ' Zorb ', amount: 2 }] },
      later,
    )
    expect([set.amountUnit, set.presets, set.planStart]).toEqual([
      'zu',
      [{ name: 'Zorb', amount: 2 }],
      '2026-03-03',
    ])
    const counted = await call(updateHabit, { habit: a.id, limitBy: 'amount' }, later)
    expect([counted.limitBy, counted.planStart]).toEqual(['amount', '2026-03-10'])
    // The same value again is no change: the plan keeps its start.
    const same = make(new Date('2026-03-12T15:00:00Z')).ctx
    expect((await call(updateHabit, { habit: a.id, limitBy: 'amount' }, same)).planStart).toBe(
      '2026-03-10',
    )
    await expect(
      call(updateHabit, {
        habit: a.id,
        presets: [
          { name: 'Zorb', amount: 1 },
          { name: 'zorb', amount: 2 },
        ],
      }),
    ).rejects.toThrow('Two presets cannot share a name.')
  })

  it('takes a time earlier today, and refuses the future and over a week back', async () => {
    const { call } = setup()
    await call(addHabit, { name: 'Habit A' })
    const back = await call(log, {
      habit: 'Habit A',
      at: '2026-03-03T13:00:00Z',
    })
    expect(back.at).toBe('2026-03-03T13:00:00.000Z')
    await expect(
      call(log, { habit: 'Habit A', at: '2026-03-03T16:00:00Z' }),
    ).rejects.toBeInstanceOf(ActionError)
    await expect(call(log, { habit: 'Habit A', at: '2026-02-20T16:00:00Z' })).rejects.toThrow(
      'Entries can be logged up to 7 days back.',
    )
  })

  it('files an entry under the owner’s day, not the UTC one', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A' })
    // 02:00 UTC on Mar 4 is still Mar 3 in New York.
    const late = make(new Date('2026-03-04T02:00:00Z')).ctx
    await call(log, { habit: 'Habit A' }, late)
    const h = await call(history, { habit: 'Habit A', from: '2026-03-03' }, late)
    expect(h.habits[0]?.days).toEqual([
      { day: '2026-03-03', had: 1, waited: 0, limit: null, total: 1, amount: null },
    ])
  })

  it('undoes an entry for 30 minutes', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A' })
    const one = await call(log, { habit: 'Habit A' })
    const two = await call(log, { habit: 'Habit A' })
    expect(await call(undo, { entryId: one.entryId }, make(minutes(29)).ctx)).toEqual({
      undone: true,
      message: 'Undone.',
    })
    expect(await call(undo, { entryId: one.entryId })).toEqual({
      undone: false,
      message: 'Already undone.',
    })
    expect((await call(undo, { entryId: two.entryId }, make(minutes(31)).ctx)).undone).toBe(false)
    expect((await call(checkIn, { habit: 'Habit A' })).count).toBe(1)
  })
})

describe('history and the dashboard', () => {
  it('gives each day with its limit, 14 days by default', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 4, goal: 2 } })
    const later = (iso: string) => make(new Date(iso)).ctx
    await call(log, { habit: 'Habit A' }, later('2026-03-09T15:00:00Z'))
    await call(log, { habit: 'Habit A' }, later('2026-03-10T15:00:00Z'))
    await call(log, { habit: 'Habit A', kind: 'waited' }, later('2026-03-10T16:00:00Z'))
    const h = await call(history, {}, later('2026-03-10T17:00:00Z'))
    expect([h.from, h.to, h.habits[0]?.had, h.habits[0]?.waited]).toEqual([
      '2026-02-25',
      '2026-03-10',
      2,
      1,
    ])
    expect(h.habits[0]?.days.slice(-3)).toEqual([
      { day: '2026-03-08', had: 0, waited: 0, limit: 4, total: 0, amount: null },
      { day: '2026-03-09', had: 1, waited: 0, limit: 4, total: 1, amount: null },
      { day: '2026-03-10', had: 1, waited: 1, limit: 3, total: 1, amount: null },
    ])
    expect(h.habits[0]?.days[0]?.limit).toBeNull()
    await expect(call(history, { from: '2026-03-02', to: '2026-03-01' })).rejects.toThrow(
      '"from" must be on or before "to".',
    )
    const d = await call(dashboard, {}, later('2026-03-10T17:00:00Z'))
    expect(d.habits[0]?.last14).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1])
    expect(d.habits[0]?.status.count).toBe(1)
  })

  it('counts the streak: 0 while measuring, the ended days at or under the limit, 0 after one over', async () => {
    const { call, make } = setup()
    const at = (iso: string) => make(new Date(iso)).ctx
    const streak = async (iso: string, name: string) =>
      (await call(dashboard, {}, at(iso))).habits.find((h) => h.habit.name === name)?.status
        .streakDays
    await call(addHabit, { name: 'Habit A' })
    await call(addHabit, { name: 'Habit B', plan: { startLimit: 3 } })
    // Habit A measures its first week, however little it's used.
    expect(await streak('2026-03-06T17:00:00Z', 'Habit A')).toBe(0)
    // Habit B: no ended day yet on its first day.
    expect(await streak('2026-03-03T17:00:00Z', 'Habit B')).toBe(0)
    for (const iso of ['2026-03-03T15:00:00Z', '2026-03-03T16:00:00Z']) {
      await call(log, { habit: 'Habit B' }, at(iso))
    }
    for (const iso of ['2026-03-04T15:00:00Z', '2026-03-04T16:00:00Z', '2026-03-04T17:00:00Z']) {
      await call(log, { habit: 'Habit B' }, at(iso))
    }
    // Mar 3 under, Mar 4 at the limit, Mar 5 nothing: three days.
    expect(await streak('2026-03-06T17:00:00Z', 'Habit B')).toBe(3)
    // A new plan starts a new streak: days before it don't count.
    const replanned = setup()
    await replanned.call(addHabit, { name: 'Habit C', plan: { startLimit: 3 } })
    await replanned.call(
      updateHabit,
      { habit: 'Habit C', plan: { goal: 1 } },
      replanned.make(new Date('2026-03-05T17:00:00Z')).ctx,
    )
    expect(
      (await replanned.call(dashboard, {}, replanned.make(new Date('2026-03-06T17:00:00Z')).ctx))
        .habits[0]?.status.streakDays,
    ).toBe(1)
    for (const minute of ['00', '10', '20', '30']) {
      await call(log, { habit: 'Habit B' }, at(`2026-03-06T15:${minute}:00Z`))
    }
    // Today being over doesn't end the streak until the day ends; then it starts again from 0.
    expect(await streak('2026-03-06T18:00:00Z', 'Habit B')).toBe(3)
    expect(await streak('2026-03-07T17:00:00Z', 'Habit B')).toBe(0)
  })
})

describe('AI', () => {
  it('drafts benefits once, cleaned and sorted, from the habit’s name only', async () => {
    const { call, make } = setup()
    await call(addHabit, { name: 'Habit A' })
    const f = make(T0, {
      json: () => ({
        benefits: [
          { afterMinutes: 1440, kind: 'physical', text: ' A day in.  ' },
          { afterMinutes: 0, kind: 'mental', text: 'Right away.' },
          { afterMinutes: 60, kind: 'mental', text: 'right away.' },
          { afterMinutes: 30, kind: 'mental', text: '' },
        ],
      }),
    })
    const h = await call(draftBenefits, { habit: 'Habit A' }, f.ctx)
    expect(h.benefits).toEqual([
      { afterMinutes: 1, kind: 'mental', text: 'Right away.' },
      { afterMinutes: 1440, kind: 'physical', text: 'A day in.' },
    ])
    expect(f.asked).toHaveLength(1)
    expect(f.asked[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'The habit: Habit A' }],
    })
    expect(f.asked[0]?.aboutOwner).toBeUndefined()
    const empty = make(T0, { json: () => ({ benefits: [] }) })
    await expect(call(draftBenefits, { habit: 'Habit A' }, empty.ctx)).rejects.toThrow(
      'The AI gave no benefits.',
    )
    const garbled = make(T0, { json: () => ({ nope: true }) })
    await expect(call(draftBenefits, { habit: 'Habit A' }, garbled.ctx)).rejects.toThrow(
      "Claude's answer couldn't be used. Try again, or add your own.",
    )
  })

  it('gives a fresh take, or a note when Claude refuses, fails or is slow', async () => {
    const { call, make } = setup({ freshTimeoutMs: 20 })
    await call(addHabit, { name: 'Habit A', plan: { startLimit: 3 } })
    const ok = make(T0, { reply: () => ({ text: '  Two lines.\nOf advice.  ' }) })
    expect(await call(freshTake, { habit: 'Habit A' }, ok.ctx)).toEqual({
      text: 'Two lines.\nOf advice.',
      note: null,
    })
    expect(ok.asked[0]).toMatchObject({ model: 'claude-haiku-5-5', maxTokens: 500 })
    const content = ok.asked[0]?.messages[0]?.content
    expect(typeof content === 'string' ? content : '').toContain(
      "Today so far: 0; today's limit: 3",
    )

    const with_ = (ask: PluginContext['ai']['ask']) => {
      const { ctx } = make()
      return { ...ctx, ai: { ...ctx.ai, ask } }
    }
    const capped = with_(() =>
      Promise.reject(new ActionError('ai_cap', 'The daily AI cap is reached.', 429)),
    )
    expect(await call(freshTake, { habit: 'Habit A' }, capped)).toEqual({
      text: null,
      note: 'The daily AI cap is reached.',
    })
    const broken = with_(() => Promise.reject(new Error('down')))
    expect((await call(freshTake, { habit: 'Habit A' }, broken)).note).toMatch(
      /^The AI isn't answering right now/,
    )
    const slow = with_(() => new Promise(() => undefined))
    expect((await call(freshTake, { habit: 'Habit A' }, slow)).note).toMatch(
      /^The AI took too long/,
    )
  })
})

describe('held writes in words (#1117)', () => {
  it('names the habit as the owner knows it, never by its id, and says each value it sets', async () => {
    const { instance, call, make } = setup()
    const a = await call(addHabit, { name: 'Habit A', amountUnit: 'units' })
    const line = async (contract: ActionContract, input: unknown, ctx = make().ctx) => {
      const found = instance.actions.find((x) => x.contract.name === contract.name)
      return await found?.describe?.(contract.input.parse(input), ctx)
    }
    // By id, name or alias, a log reads as the habit's name; the id never reaches the line.
    expect(await line(log, { habit: a.id })).toBe('Log one Habit A had')
    expect(await line(log, { habit: 'habit a', kind: 'waited' })).toBe(
      'Log a Habit A urge waited out',
    )
    expect(await line(log, { habit: a.id, amount: 2, method: 'Small' })).toBe(
      'Log one Habit A had (2 units, Small)',
    )
    // An earlier time reads in the owner's day (T0 is 10:00 there).
    expect(await line(log, { habit: 'Habit A', at: minutes(-90).toISOString() })).toBe(
      'Log one Habit A had at 08:30',
    )
    expect(await line(log, { habit: 'Nothing like it' })).toBe('Log one Nothing like it had')

    expect(
      await line(addHabit, {
        name: 'Habit B',
        aliases: ['hb'],
        plan: { startLimit: 6, goal: 1 },
        presets: [{ name: 'Half', amount: 0.5 }],
      }),
    ).toBe(
      'Start tracking Habit B; also called hb; start at 6 a day, goal 1 a day; presets Half (0.5)',
    )
    expect(
      await line(updateHabit, {
        habit: a.id,
        name: 'Habit C',
        plan: { stepBy: 2, stepEveryDays: 5 },
        wakeStart: 420,
        freshAi: true,
        cueLadder: 'cue',
      }),
    ).toBe(
      'Change Habit A: rename it Habit C; restart the plan: down by 2, every 5 days; the day starts at 07:00; fresh AI take on; the cue comes as a light cue, then a message',
    )
    expect(await line(updateHabit, { habit: 'Habit A', limitBy: 'amount' })).toBe(
      'Change Habit A: the limit counts amount',
    )
    // An undo names the entry it takes back, never its number.
    const had = await call(log, { habit: 'Habit A' })
    const waited = await call(log, { habit: 'Habit A', kind: 'waited' })
    expect(await line(undo, { entryId: had.entryId })).toBe('Take back Habit A had at 10:00')
    expect(await line(undo, { entryId: waited.entryId })).toBe(
      'Take back the Habit A urge waited out at 10:00',
    )
    expect(await line(undo, { entryId: 9_999 })).toBeNull()
  })
})
