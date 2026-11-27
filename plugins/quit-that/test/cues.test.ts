// The cue before the usual hours (#514): the usual hours from a synthetic log, the job on a fake
// clock, the check-in event that resolves it and the master that ships it. Synthetic data only.
import { masterProblems, resolvesKey, type NudgeStartAnswer } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { addHabit, checkIn, dashboard, updateHabit } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { cueCounts, cueKey, usualHours } from '../server/cues.ts'
import { addDays } from '../server/days.ts'
import { quitThatPlugin } from '../server/index.ts'
import type { EntryRow } from '../server/pattern.ts'
import { entries } from '../server/schema.ts'

const TODAY = '2030-01-29'
const WAKE = { wakeStart: 420, wakeEnd: 1380 }
const at = (day: string, hhmm: string) => `${day}T${hhmm}:00.000Z`

/** One entry at each time, on each of the 28 days before TODAY. */
function log28(times: readonly string[]): EntryRow[] {
  return Array.from({ length: 28 }, (_, i) => addDays(TODAY, -28 + i)).flatMap((day, i) =>
    times.map((t) => ({
      kind: i % 2 === 0 ? ('had' as const) : ('waited' as const),
      at: at(day, t),
      day,
    })),
  )
}

describe('the usual hours', () => {
  it('gives the two busiest hours of a clustered log, and none for 10 entries', () => {
    const log = log28(['09:10', '14:40', '09:30'])
    // A little noise: two entries at 20:00 is under the four an hour needs.
    log.push(...log28(['20:00']).slice(0, 2))
    expect(usualHours(cueCounts(log, TODAY, 'UTC'), WAKE)).toEqual([9, 14])
    expect(usualHours(cueCounts(log28(['09:10']).slice(0, 10), TODAY, 'UTC'), WAKE)).toEqual([])
    // Today's entries and those before the 28 days don't count.
    const outside = [
      ...log28(['11:00']).map((e) => ({ ...e, day: TODAY, at: at(TODAY, '11:00') })),
      ...log28(['12:00']).map((e) => ({
        ...e,
        day: addDays(TODAY, -29),
        at: at(addDays(TODAY, -29), '12:00'),
      })),
    ]
    expect(usualHours(cueCounts(outside, TODAY, 'UTC'), WAKE)).toEqual([])
  })

  it('drops an hour whose cue falls outside the waking time', () => {
    const counts = cueCounts(log28(['07:10', '15:10']), TODAY, 'UTC')
    // 07:00's cue is at 06:45, before a day that starts at 07:00.
    expect(usualHours(counts, WAKE)).toEqual([15])
    expect(usualHours(counts, { wakeStart: 400, wakeEnd: 1380 })).toEqual([7, 15])
  })
})

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const started: { nudge: string; key: string; day: string }[] = []
  /** Every start the job asked for, with the time it asked. */
  const asked: string[] = []
  // The engine's rule (one run per nudge, key and owner day) as the fake's answer.
  const make = (now: Date) =>
    fakeContext({
      now,
      db,
      nudges: (nudge, key): NudgeStartAnswer => {
        const day = now.toISOString().slice(0, 10)
        asked.push(`${now.toISOString().slice(11, 16)} ${nudge} ${key}`)
        if (started.some((s) => s.nudge === nudge && s.key === key && s.day === day)) {
          return { started: false, reason: 'ended' }
        }
        started.push({ nudge, key, day })
        return { started: true }
      },
    })
  const call = async <O>(
    contract: {
      name: string
      input: { parse: (v: unknown) => unknown }
      output: { parse: (v: unknown) => O }
    },
    input: unknown,
    now = new Date(at(TODAY, '06:00')),
    plugin = instance,
  ) => {
    const found = plugin.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const f = make(now)
    const out = contract.output.parse(await found.run(contract.input.parse(input), f.ctx))
    return { out, emitted: f.emitted }
  }
  const tick = async (hhmm: string, plugin = instance) => {
    const job = plugin.jobs.find((j) => j.name === 'quit-that.cues')
    if (job === undefined) throw new Error('no job')
    await job.run(make(new Date(at(TODAY, hhmm))).job)
  }
  return { instance, db, started, asked, make, call, tick }
}

async function habitWithLog(t: ReturnType<typeof setup>, name: string, times: readonly string[]) {
  const { out: habit } = await t.call(addHabit, { name })
  const f = t.make(new Date(at(TODAY, '06:00')))
  const now = f.ctx.now().toISOString()
  const rows = log28(times).map((e) => ({ habitId: habit.id, ...e, createdAt: now }))
  await f.ctx.db.insert(entries).values(rows)
  return habit
}

describe('the quit-that.cues job', () => {
  it('starts the nudge 15 minutes before each usual hour, once a day each; off starts nothing', async () => {
    const t = setup()
    const a = await habitWithLog(t, 'Habit A', ['09:10', '14:40'])
    // Off by default: the whole day passes with nothing started.
    for (const hhmm of ['08:45', '13:50']) await t.tick(hhmm)
    expect(t.started).toEqual([])

    const { out } = await t.call(updateHabit, { habit: a.id, cueBefore: true })
    expect(out).toMatchObject({ cueBefore: true, cueLadder: 'message' })
    for (const hhmm of ['08:40', '08:45', '08:50', '08:55', '09:00', '13:45', '13:55']) {
      await t.tick(hhmm)
    }
    // Asked once in each quarter of an hour, at its start; never outside it.
    expect(t.asked).toEqual([
      `08:45 quit-that.before ${cueKey(a.id, 9)}`,
      `13:45 quit-that.before ${cueKey(a.id, 14)}`,
    ])
    // A restart (a new instance, nothing in memory) in the same quarter of an hour asks again,
    // and the engine's one run per key and day answers it: nothing more starts.
    await t.tick('13:55', quitThatPlugin())
    expect(t.asked).toHaveLength(3)
    // Switching the ladder inside the quarter of an hour starts no second cue.
    await t.call(updateHabit, { habit: a.id, cueLadder: 'cue' })
    await t.tick('13:55')
    expect(t.started).toEqual([
      { nudge: 'quit-that.before', key: cueKey(a.id, 9), day: TODAY },
      { nudge: 'quit-that.before', key: cueKey(a.id, 14), day: TODAY },
    ])
  })

  it('the ladder with a light starts its own nudge', async () => {
    const t = setup()
    const a = await habitWithLog(t, 'Habit A', ['09:10', '14:40'])
    await t.call(updateHabit, { habit: a.id, cueBefore: true, cueLadder: 'cue' })
    await t.tick('08:50')
    expect(t.started).toEqual([{ nudge: 'quit-that.beforeCue', key: cueKey(a.id, 9), day: TODAY }])
  })

  it('a check-in on the habit sends quit-that.checkedIn, naming that habit only', async () => {
    const t = setup()
    const a = await habitWithLog(t, 'Habit A', ['09:10', '14:40'])
    const b = await habitWithLog(t, 'Habit B', ['09:10', '14:40'])
    const { emitted } = await t.call(checkIn, { habit: a.id })
    const sent = emitted.filter((e) => e.topic === 'quit-that.checkedIn')
    expect(sent).toEqual([
      { topic: 'quit-that.checkedIn', payload: { habitId: a.id, at: at(TODAY, '06:00') } },
    ])
    // The engine's match: it resolves the habit's cues, never another habit's.
    const { habitId } = sent[0]?.payload as { habitId: string }
    expect(resolvesKey(cueKey(a.id, 9), habitId)).toBe(true)
    expect(resolvesKey(cueKey(b.id, 9), habitId)).toBe(false)
    expect(JSON.stringify(sent)).not.toContain('Habit')
  })

  it('the dashboard shows the usual hours it found', async () => {
    const t = setup()
    await habitWithLog(t, 'Habit A', ['09:10', '14:40'])
    await t.call(addHabit, { name: 'Habit B' })
    const { out } = await t.call(dashboard, {})
    expect(out.habits.map((h) => h.usualHours)).toEqual([[9, 14], []])
  })
})

describe("Quit That's master", () => {
  it('passes masterProblems, and its nudges name no habit and resolve by the habit id', () => {
    const master = manifest.master
    if (master === undefined) throw new Error('no master')
    const events = ['quit-that.updated', 'quit-that.logged', 'quit-that.checkedIn']
    const actions = quitThatPlugin().actions.map((a) => ({
      name: a.contract.name,
      mutates: a.contract.mutates,
    }))
    expect(masterProblems('quit-that', master, { actions, commands: ['quit'], events })).toEqual([])
    for (const n of master.nudges ?? []) {
      if (!('text' in n)) continue
      expect(n.resolveOn).toEqual({ topic: 'quit-that.checkedIn', key: 'habitId' })
      expect(n.text).not.toMatch(/Habit/)
    }
    expect(master.learns?.outcomes).toEqual(['quit-that.before', 'quit-that.beforeCue'])
  })
})
