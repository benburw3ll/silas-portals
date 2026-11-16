// A synthetic month of tracked nudge runs (#146) for the stats tests of the endpoint, the `cli`
// and Silas's tool: two invented nudges over thirty days from 2030-01-01 (a Tuesday), written
// straight to `nudge_outcomes`, and the counts and medians they must give.
import type { Db } from '../../src/db/client.ts'
import { nudgeOutcomes } from '../../src/db/schema/core.ts'
import { weekdayOf } from '../../src/nudges/tracking.ts'
import { addDays } from '../../src/time.ts'

export const MONTH = { from: '2030-01-01', to: '2030-01-30' }
const CYCLE = ['acted', 'acted', 'snoozed', 'dismissed', 'ignored', 'dodged'] as const

export async function writeMonth(db: Db): Promise<void> {
  const rows: (typeof nudgeOutcomes.$inferInsert)[] = []
  for (let i = 0; i < 30; i++) {
    const day = addDays(MONTH.from, i)
    const outcome = CYCLE[i % 6] ?? 'acted'
    const hour = outcome === 'dodged' ? null : 7 + (i % 3)
    rows.push({
      name: 'zorbtrack.stretch',
      portal: 'zorbtrack',
      day,
      weekday: weekdayOf(day),
      run: i,
      hour,
      steps: hour === null ? 0 : 1,
      snoozes: outcome === 'snoozed' ? 1 : 0,
      outcome,
      seconds: outcome === 'acted' ? 60 * (i + 1) : null,
    })
  }
  // A lock nudge: ten acted runs locked 100 to 1000 seconds, and two days held back.
  for (let i = 0; i < 12; i++) {
    const day = addDays(MONTH.from, i)
    const base = { name: 'zorbtrack.tidy', portal: 'zorbtrack', day, weekday: weekdayOf(day) }
    if (i >= 10) rows.push({ ...base, held: i === 10 ? 'quiet' : 'budget' })
    else {
      const lock = { lockedAt: `${day}T21:00:00.000Z`, lockedSeconds: (i + 1) * 100 }
      rows.push({
        ...base,
        ...lock,
        run: 100 + i,
        hour: 21,
        steps: 2,
        outcome: 'acted',
        seconds: 300,
      })
    }
  }
  await db.orm.insert(nudgeOutcomes).values(rows)
}

const counts = (c: Partial<Record<string, number>>) => ({
  ...{ acted: 0, snoozed: 0, dismissed: 0, ignored: 0, dodged: 0 },
  ...c,
})
const noHolds = { quiet: 0, budget: 0, off: 0, 'no-telegram': 0 }

/** What the month gives, per nudge (the medians: 810 s to act; 550 s locked). */
export const MONTH_STATS = [
  {
    name: 'zorbtrack.stretch',
    portal: 'zorbtrack',
    runs: 30,
    sent: 25,
    outcomes: counts({ acted: 10, snoozed: 5, dismissed: 5, ignored: 5, dodged: 5 }),
    held: noHolds,
    medianSecondsToAct: 810,
    locked: { runs: 0, seconds: 0, medianSeconds: null },
  },
  {
    name: 'zorbtrack.tidy',
    portal: 'zorbtrack',
    runs: 12,
    sent: 10,
    outcomes: counts({ acted: 10 }),
    held: { ...noHolds, quiet: 1, budget: 1 },
    medianSecondsToAct: 300,
    locked: { runs: 10, seconds: 5500, medianSeconds: 550 },
  },
]

/** Two of the stretch's slices: Tuesdays (days 0, 7, 14, 21, 28) and 07:00 (every third day). */
export const MONTH_SLICES = {
  tuesday: counts({ acted: 2, snoozed: 1, dismissed: 1, ignored: 1 }),
  seven: counts({ acted: 5, dismissed: 5 }),
}
