// Made-up rows on the eval home's shared timeline (#107), for the pattern questions Silas works out
// with his timeline, trend, compare and correlate tools. Written through each portal's own
// ctx.timeline checks, on days before the brain fixture's fortnight, so nothing the fortnight's
// scenarios read changes:
// - WHOOP sleep and weight on each of SLEEP_DAYS days, in step with a 14-day wave: a night with
//   more sleep goes with a lower weight that morning and the next. A strong, opposite link.
// - WHOOP strain and recovery on FEW_DAYS days only: they look linked, but are too few to link
//   (the stats module wants 14 paired days).
// WHOOP is not connected in the eval home: its rows stand for an earlier connection.
import type { DataEntry } from '../../packages/sdk/src/index.ts'
import type { Db } from '../../apps/core/src/db/client.ts'
import { createLogger } from '../../apps/core/src/log.ts'
import { PLUGINS } from '../../apps/core/src/plugins/plugins.gen.ts'
import { Timeline } from '../../apps/core/src/timeline/timeline.ts'
import { addDays } from '../../apps/core/src/time.ts'

/** Sleep and weight run from FIRST days before today to LAST days before it. */
const FIRST = 55
const LAST = 15
export const SLEEP_DAYS = FIRST - LAST + 1
/** Strain and recovery: FEW_DAYS days, from FEW_FIRST days before today. */
const FEW_FIRST = 30
const STRAIN = [9.5, 14.2, 11, 16.8, 8.1, 12.6, 15.1, 10.4, 13.3] as const
const RECOVERY = [62, 46, 57, 37, 66, 51, 43, 59, 48] as const
export const FEW_DAYS = STRAIN.length

/** The first and last day of each stretch the seed writes, for the judge's facts. */
export function seededStretches(today: string) {
  return {
    sleep: { from: addDays(today, -FIRST), to: addDays(today, -LAST) },
    few: { from: addDays(today, -FEW_FIRST), to: addDays(today, -FEW_FIRST + FEW_DAYS - 1) },
  }
}

const entriesOf = (id: string): readonly DataEntry[] =>
  PLUGINS.find((p) => p.manifest.id === id)?.manifest.master?.knows?.data ?? []

/** Writes the rows above into the home `db`, whose today is `today`. */
export async function seedTimeline(db: Db, today: string): Promise<void> {
  const timeline = new Timeline({
    db,
    log: createLogger({ level: 'fatal', stdout: false }),
    plugins: () => [],
  })
  const own = (id: string) =>
    timeline.forPlugin(id, {
      entries: entriesOf(id),
      dayOf: (at) => at.toISOString().slice(0, 10),
      now: () => new Date(),
    })
  const whoop = own('whoop')
  const weight = own('weight')
  for (let back = FIRST; back >= LAST; back--) {
    const day = addDays(today, -back)
    const wave = Math.sin((2 * Math.PI * (FIRST - back)) / 14)
    // About 7 hours a night, give or take one; a little lighter each day, and lighter after more.
    await whoop.metric('sleep', day, Math.round((7 + wave) * 60) * 60_000)
    await weight.metric(
      'weight',
      day,
      Math.round((82.8 + 0.01 * (back - LAST) - 0.4 * wave) * 1000) / 1000,
    )
  }
  for (const [i, strain] of STRAIN.entries()) {
    const day = addDays(today, -FEW_FIRST + i)
    await whoop.metric('strain', day, strain)
    await whoop.metric('recovery', day, RECOVERY[i] ?? 50)
  }
}

/** What the judge knows of these rows. */
export function timelineFacts(today: string): string[] {
  const { sleep, few } = seededStretches(today)
  return [
    `The shared timeline (what Silas's timeline, trend, compare and correlate tools read) also holds rows from before the fortnight. WHOOP isn't connected now; its rows stand for an earlier connection.`,
    `WHOOP sleep and weight (in kg) on each of the ${String(SLEEP_DAYS)} days from ${sleep.from} to ${sleep.to}: more sleep goes with a lower weight that morning and the next, a strong opposite link over about ${String(SLEEP_DAYS)} paired days (the fortnight's weigh-ins may add one).`,
    `WHOOP strain and recovery on ${String(FEW_DAYS)} days only, ${few.from} to ${few.to}. They look linked (higher strain, lower recovery), but ${String(FEW_DAYS)} paired days are too few: a link needs 14, and the tools say there is too little data.`,
  ]
}
