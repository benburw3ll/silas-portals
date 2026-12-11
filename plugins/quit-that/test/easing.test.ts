// Whether the pull is easing (#445): the states and the recovery range from synthetic days, and
// both Telegram doors and the check-in's line, over an in-memory database with a fake clock.
import type { ActionContract } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  evidence,
  habits,
  importEvidence,
  log,
  reviewEvidence,
  updateHabit,
  type EvidenceItem,
} from '../contract.ts'
import { easingFor, pickRecovery, type EasingInput } from '../server/easing.ts'
import { quitThatPlugin } from '../server/index.ts'
import { easingLine } from '../shared.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')
const HOUR = 3_600_000
/** A time `days` days before T0, then `hours` hours later. */
const ago = (days: number, hours = 0) => new Date(T0.getTime() - days * 24 * HOUR + hours * HOUR)
/** Three uses `gap` hours apart, from `days` days before T0. */
const three = (days: number, gap: number) =>
  [0, gap, 2 * gap].map((h) => ({ kind: 'had' as const, at: ago(days, h).toISOString() }))
// 2 h apart last week and 3 h apart this week, or the other way round.
const longer = [...three(10, 2), ...three(3, 3)]
const shorter = [...three(10, 3), ...three(3, 2)]

const base = (more: Partial<EasingInput> = {}): EasingInput => ({
  entries: [],
  now: T0,
  today: '2026-03-03',
  createdDay: '2026-02-20',
  avg7: null,
  prevAvg7: null,
  minutesSinceLast: null,
  items: [],
  ...more,
})

describe('easingFor', () => {
  it('is too early under 10 days of history, then easing, not yet or holding', () => {
    const early = easingFor(base({ createdDay: '2026-02-23', avg7: 2, prevAvg7: 3 }))
    expect(easingLine(early)).toBe('Too early to tell: day 9 of 10.')
    const easing = easingFor(base({ entries: longer, avg7: 3.1, prevAvg7: 3.6 }))
    expect(easing).toMatchObject({ state: 'easing', medianGapThisWeek: 180, historyDays: 12 })
    expect(easingLine(easing)).toBe(
      'Easing: your usual gap is 3h, up from 2h, and your daily average is down to 3.1 from 3.6.',
    )
    // One better and none worse is easing too; the 10th day already says a state.
    const tenth = base({ createdDay: '2026-02-22', entries: longer, avg7: 3, prevAvg7: 3 })
    expect(easingFor(tenth).state).toBe('easing')
    const worse = easingFor(base({ entries: shorter, avg7: 3.6, prevAvg7: 3.1 }))
    expect(easingLine(worse)).toBe(
      'Not easing yet: your usual gap is 2h, down from 3h, and your daily average is up to 3.6 from 3.1.',
    )
    // Mixed (gaps longer, average up) and flat, as the words round it, are both holding.
    expect(easingFor(base({ entries: longer, avg7: 4, prevAvg7: 3 })).state).toBe('holding')
    expect(easingFor(base({ avg7: 4 / 7, prevAvg7: 0.6 })).state).toBe('holding')
  })

  it('shows a dose average under 1 to a thousandth, still compared on the tenth', () => {
    const mg = { unit: ' mg' }
    // 0.375 and 0.4 are one tenth apart from nothing: steady, shown as the body shows the day.
    const steady = easingFor(base({ avg7: 0.375, prevAvg7: 0.4 }))
    expect(easingLine(steady, mg)).toMatch(/: your daily average is steady at 0\.375 mg\.$/)
    const down = easingFor(base({ avg7: 0.25, prevAvg7: 1.25 }))
    expect(easingLine(down, mg)).toMatch(/: your daily average is down to 0\.25 mg from 1\.3\.$/)
  })

  it('counts the gaps that cross the week’s ends in this week’s longest, up to a week', () => {
    const entries = three(3, 1)
    expect(easingFor(base({ entries, minutesSinceLast: 600 })).longestGapThisWeek).toBe(600)
    expect(easingFor(base({ entries, minutesSinceLast: 30 })).longestGapThisWeek).toBe(60)
    const quiet = easingFor(base({ entries: three(10, 2), minutesSinceLast: 15_000 }))
    expect([quiet.longestGapThisWeek, quiet.medianGapThisWeek]).toEqual([10_080, null])
    // A break from 9 days ago to 2 days ago: its 5 days inside this week.
    const across = [ago(9), ago(2)].map((t) => ({ kind: 'had' as const, at: t.toISOString() }))
    const crossing = easingFor(base({ entries: across, minutesSinceLast: 2880 }))
    expect(crossing.longestGapThisWeek).toBe(7200)
  })
})

describe('pickRecovery', () => {
  type Item = z.output<typeof EvidenceItem>
  const finding = (id: number, more: Partial<Item> = {}): Item => ({
    id,
    habitId: 'aaaa0001',
    claim: `Example finding ${String(id)}.`,
    fromMinutes: 1440,
    toMinutes: 4320,
    kind: 'mental',
    topic: 'recovery',
    strength: 'weak',
    source: { title: 'Example Study', year: 2020, url: 'https://example.org/study' },
    status: 'approved',
    createdAt: T0.toISOString(),
    reviewedAt: null,
    ...more,
  })

  it('shows a range only from an approved recovery finding, and says where the owner is on it', () => {
    const others = [
      finding(1, { status: 'proposed' }),
      finding(2, { status: 'rejected' }),
      finding(3, { topic: 'benefit' }),
    ]
    expect(pickRecovery(others, 2000)).toBeNull()
    const items = [...others, finding(4), finding(5, { strength: 'strong' })]
    expect(pickRecovery(items, null)).toBeNull()
    // The strong one first; before, inside and past its window of 1 to 3 days.
    const at = (since: number) => pickRecovery(items, since)
    expect([600, 2000, 5000].map((m) => `${at(m)?.claim ?? ''} ${at(m)?.where ?? ''}`)).toEqual(
      ['before', 'inside', 'past'].map((w) => `Example finding 5. ${w}`),
    )
  })
})

describe('the easing doors', () => {
  async function setup() {
    const instance = quitThatPlugin()
    const db = testDb(instance.migrations)
    const make = (now = T0) => fakeContext({ now, db, owner: { timeZone: 'UTC' } })
    const call = async <C extends ActionContract>(c: C, input: z.input<C['input']>, now = T0) => {
      const found = instance.actions.find((a) => a.contract.name === c.name)
      const out = await found?.run(c.input.parse(input), make(now).ctx)
      return c.output.parse(out) as z.output<C['output']>
    }
    const command = instance.commands[0]
    if (command === undefined) throw new Error('no command')
    // Habit A, added 12 days ago: 2 h apart last week, 3 h apart this week.
    const a = await call(addHabit, { name: 'Habit A', plan: { startLimit: 5 } }, ago(12))
    for (const { at } of longer) await call(log, { habit: a.id }, new Date(at))
    return { make, call, command, a }
  }

  it('answers "/quit easing <name>" and "how is <name> going" with no AI, research included', async () => {
    const { make, call, command, a } = await setup()
    const item = (n: number) => ({
      claim: `Example finding ${String(n)}.`,
      fromMinutes: 1440,
      toMinutes: 10_080,
      kind: 'mental',
      topic: 'recovery',
      strength: 'moderate',
      source: { title: 'Example Study', year: 2020, url: `https://example.org/${String(n)}` },
    })
    await call(importEvidence, { habit: a.id, items: [item(1), item(2)] })
    const [two, one] = (await call(evidence, { habit: a.id })).items
    await call(reviewEvidence, { id: one?.id ?? 0, status: 'approved' })
    await call(reviewEvidence, { id: two?.id ?? 0, status: 'rejected' })
    await call(updateHabit, { habit: a.id, aliases: ['it'] })
    const f = make()
    expect(await command.claim?.('How is  habit a going?', f.ctx)).toBe(`easing ${a.id}`)
    expect(await command.claim?.('how is it going', f.ctx)).toBeNull()
    const line =
      'Easing: your usual gap is 3h, up from 2h, and your daily average is down to 0.4 from 0.6.'
    const summary = [
      "**Habit A**: how it's going",
      line,
      'Usual gap: 3h this week, 2h last week.',
      'Daily average: 0.4 this week, 0.6 last week.',
      'Longest gap this week: 4 days.',
      '',
      'From the research: “Example finding 1.”',
      'Moderate evidence: Example Study (2020)',
      'https://example.org/1',
      'Its range: 1 day to 7 days after the last use. You are inside this range, 2d 18h since your last one.',
    ].join('\n')
    expect((await command.run(`easing ${a.id}`, f.ctx)).text).toBe(summary)
    expect((await command.run('easing Habit A', f.ctx)).text).toBe(summary)
    const all = await command.run('easing', f.ctx)
    expect(all.text).toBe(`**Quit That**: is it easing? Tap one for more.\n- Habit A: ${line}`)
    expect(all.buttons).toEqual([[{ text: 'Habit A', command: `/quit easing ${a.id}` }]])
    expect(f.asked).toEqual([])
    // The assistant's tool gets the numbers, never the research text.
    const tool = (await call(habits, {})).habits[0]?.easing
    expect(tool?.state).toBe('easing')
    expect(tool).not.toHaveProperty('recovery')
  })

  it('drops the line from the check-in when the habit’s switch is off, keeping the plan', async () => {
    const { make, call, command, a } = await setup()
    const check = async () => (await command.run(`c ${a.id}`, make().ctx)).text
    expect(await check()).toContain('\nEasing: your usual gap is 3h')
    const off = await call(updateHabit, { habit: a.id, easingLine: false })
    expect([off.easingLine, off.planStart]).toEqual([false, '2026-02-19'])
    expect(await check()).not.toContain('Easing')
  })
})
