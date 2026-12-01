// A habit tracked only (#1357): counts and averages with no limit, verdict, pacing or streak, a
// switch to a step-down plan and back that keeps the plan's parts, and Telegram's check-in with
// no verdict line. Synthetic habits, the owner's days as UTC days, a fake clock.
import type { ActionContract, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { addHabit, checkIn, dashboard, history, log, series, updateHabit } from '../contract.ts'
import { quitThatPlugin } from '../server/index.ts'

/** The habit is added on Mar 1; "now" is noon on Mar 4. */
const ADDED = new Date('2026-03-01T09:00:00.000Z')
const NOW = new Date('2026-03-04T12:00:00.000Z')

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (now = NOW) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
  const at = (iso: string) => make(new Date(iso)).ctx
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
  return { make, at, call, command }
}

describe('a habit tracked only', () => {
  it('has no limit, verdict, pacing or streak, and its reason says it tracks only', async () => {
    const { make, at, call } = setup()
    await call(addHabit, { name: 'Habit A', plan: { mode: 'track' } }, at(ADDED.toISOString()))
    // 2, 3 and 2 uses on Mar 1 to 3: 2.3 a day.
    for (const [day, n] of [
      ['01', 2],
      ['02', 3],
      ['03', 2],
    ] as const) {
      for (let i = 0; i < n; i++) {
        await call(log, { habit: 'Habit A' }, at(`2026-03-${day}T1${String(i)}:00:00Z`))
      }
    }
    const f = make()
    const logged = await call(log, { habit: 'Habit A' }, f.ctx)
    expect([logged.count, logged.limit, logged.verdict]).toEqual([1, null, null])
    expect(f.emitted.find((e) => e.topic === 'quit-that.logged')?.payload).toMatchObject({
      count: 1,
      limit: null,
      overLimit: false,
    })

    const c = await call(checkIn, { habit: 'Habit A' })
    expect([c.plan, c.verdict, c.pacing, c.reason]).toEqual([
      {
        phase: 'tracking',
        limit: null,
        measuringDay: null,
        nextStepOn: null,
        nextLimit: null,
        held: false,
      },
      null,
      null,
      'Tracking only: 1 today; 2.3 a day this week.',
    ])
    const h = await call(history, { habit: 'Habit A', from: '2026-03-01' })
    expect(h.habits[0]?.days.map((d) => [d.had, d.limit])).toEqual([
      [2, null],
      [3, null],
      [2, null],
      [1, null],
    ])
    const s = await call(series, { habit: 'Habit A', days: 30 })
    expect(s.days.every((d) => d.limit === null)).toBe(true)
    expect([s.trend.goal, s.trend.goalOn]).toEqual([null, null])
    expect((await call(dashboard, {})).habits[0]?.status.streakDays).toBe(0)
  })

  it('switches to a step-down plan from today, and back, keeping the plan’s parts', async () => {
    const { at, call } = setup()
    await call(addHabit, { name: 'Habit A', plan: { mode: 'track' } }, at(ADDED.toISOString()))
    const limited = await call(updateHabit, {
      habit: 'Habit A',
      plan: { mode: 'step-down', startLimit: 4 },
    })
    expect([limited.plan, limited.planStart]).toEqual([
      { mode: 'step-down', startLimit: 4, goal: 0, stepBy: 1, stepEveryDays: 7 },
      '2026-03-04',
    ])
    expect((await call(checkIn, { habit: 'Habit A' })).plan).toMatchObject({
      phase: 'stepping',
      limit: 4,
    })
    const later = at('2026-03-06T12:00:00Z')
    const tracked = await call(updateHabit, { habit: 'Habit A', plan: { mode: 'track' } }, later)
    expect([tracked.plan, tracked.planStart]).toEqual([
      { mode: 'track', startLimit: 4, goal: 0, stepBy: 1, stepEveryDays: 7 },
      '2026-03-06',
    ])
    // Another part of the plan changes nothing of its mode.
    const goal = await call(updateHabit, { habit: 'Habit A', plan: { goal: 1 } }, later)
    expect(goal.plan.mode).toBe('track')
    const back = await call(updateHabit, { habit: 'Habit A', plan: { mode: 'step-down' } }, later)
    expect(back.plan).toEqual({
      mode: 'step-down',
      startLimit: 4,
      goal: 1,
      stepBy: 1,
      stepEveryDays: 7,
    })
  })

  it('checks in on Telegram with no verdict line', async () => {
    const { at, call, command, make } = setup()
    const a = await call(
      addHabit,
      { name: 'Habit A', plan: { mode: 'track' } },
      at(ADDED.toISOString()),
    )
    await call(log, { habit: 'Habit A' })
    const reply = await command.run(`c ${a.id}`, make().ctx)
    const lines = reply.text.split('\n')
    expect(lines.slice(0, 2)).toEqual(['📊 **Habit A** check-in', '1 today · tracking only'])
    expect(lines).toContain('Tracking only: 1 today; 0 a day this week.')
    expect(reply.text).not.toMatch(/\*\*(Measuring|Moderation|Cutting down|Excessive):\*\*/)
  })
})
