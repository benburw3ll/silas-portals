// Whether a habit's pull is easing (#445), from the owner's own data and the approved research,
// with no AI. Pure: no context and no clock of its own, so every "now" comes from the caller.
// - This week is the 7 × 24 h before now, last week the 7 × 24 h before that.
// - Under 10 days of history it is too-early. Then a falling average and a longer median gap are
//   each better (the opposite worse): easing when better and none worse, not-yet when worse and
//   none better, holding otherwise.
// - The recovery range is an approved finding's own window, from the last use as #444's are.
import type { z } from 'zod'
import { EASING_MIN_DAYS, type Easing, type EvidenceItem } from '../contract.ts'
import { daysBetween } from './days.ts'

type EasingData = z.output<typeof Easing>
type Item = z.output<typeof EvidenceItem>

const WEEK_MINUTES = 7 * 1440
const WEEK_MS = WEEK_MINUTES * 60_000

export interface EasingInput {
  /** The habit's entries, oldest first, from at least 14 days before now. */
  entries: readonly { kind: 'had' | 'waited'; at: string }[]
  now: Date
  /** The owner's day now, and the owner's day the habit was added. */
  today: string
  createdDay: string
  /** The verdict's daily averages: the 7 days before today, and the 7 before those. */
  avg7: number | null
  prevAvg7: number | null
  /** Minutes since the last use; null when nothing is logged. */
  minutesSinceLast: number | null
  /** The habit's research items; only approved `recovery` ones are used. */
  items: readonly Item[]
}

/** The median of some minutes, rounded; null under 2. */
function median(gaps: readonly number[]): number | null {
  if (gaps.length < 2) return null
  const s = [...gaps].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return Math.round(s.length % 2 === 1 ? (s[mid] ?? 0) : ((s[mid - 1] ?? 0) + (s[mid] ?? 0)) / 2)
}

/** The minutes between consecutive uses with `from <= at < to` (times sorted, in ms). */
function gapsIn(times: readonly number[], from: number, to: number): number[] {
  const inside = times.filter((t) => t >= from && t < to)
  return inside.slice(1).map((t, i) => (t - (inside[i] ?? t)) / 60_000)
}

const RANK = { strong: 0, moderate: 1, weak: 2 } as const
const byStrength = (a: Item, b: Item) => RANK[a.strength] - RANK[b.strength] || a.id - b.id

/**
 * The approved recovery finding for `since` minutes after the last use: the one whose window holds
 * it, else the next to start, else the last to end; strongest first, then the lowest id, in each.
 */
export function pickRecovery(items: readonly Item[], since: number | null): EasingData['recovery'] {
  if (since === null) return null
  const usable = items.filter((i) => i.status === 'approved' && i.topic === 'recovery')
  const inside = usable.filter((i) => i.fromMinutes <= since && since < i.toMinutes)
  const ahead = usable.filter((i) => since < i.fromMinutes)
  const passed = usable.filter((i) => i.toMinutes <= since)
  const pick =
    inside.sort(byStrength)[0] ??
    ahead.sort((a, b) => a.fromMinutes - b.fromMinutes || byStrength(a, b))[0] ??
    passed.sort((a, b) => b.toMinutes - a.toMinutes || byStrength(a, b))[0]
  if (pick === undefined) return null
  const where = since < pick.fromMinutes ? 'before' : since < pick.toMinutes ? 'inside' : 'past'
  const { claim, fromMinutes, toMinutes, strength, source } = pick
  return { claim, fromMinutes, toMinutes, strength, source, where }
}

export function easingFor(a: EasingInput): EasingData {
  const now = a.now.getTime()
  const times = a.entries
    .filter((e) => e.kind === 'had')
    .map((e) => Date.parse(e.at))
    .filter((t) => t <= now)
  const weekStart = now - WEEK_MS
  const thisWeek = gapsIn(times, weekStart, Infinity)
  const medianGapThisWeek = median(thisWeek)
  const medianGapLastWeek = median(gapsIn(times, weekStart - WEEK_MS, weekStart))
  // The longest also counts the gaps that cross the week's ends: the one still open since the
  // last use, up to a week, and the part inside this week of one from a use before it.
  const open = a.minutesSinceLast === null ? [] : [Math.min(a.minutesSinceLast, WEEK_MINUTES)]
  const first = times.find((t) => t >= weekStart)
  const crossing = first !== undefined && times[0] !== first ? [(first - weekStart) / 60_000] : []
  const gaps = [...thisWeek, ...open, ...crossing]
  const historyDays = Math.max(1, daysBetween(a.createdDay, a.today) + 1)

  let state: EasingData['state'] = 'too-early'
  if (historyDays >= EASING_MIN_DAYS) {
    // Below 0 is better for the average (as the words round it, to a tenth), above 0 for the
    // gap; a missing side counts as neither.
    const tenth = (n: number) => Math.round(n * 10)
    const avg = a.avg7 !== null && a.prevAvg7 !== null ? tenth(a.avg7) - tenth(a.prevAvg7) : 0
    const gap =
      medianGapThisWeek !== null && medianGapLastWeek !== null
        ? medianGapThisWeek - medianGapLastWeek
        : 0
    const better = Number(avg < 0) + Number(gap > 0)
    const worse = Number(avg > 0) + Number(gap < 0)
    state = better > 0 && worse === 0 ? 'easing' : worse > 0 && better === 0 ? 'not-yet' : 'holding'
  }

  return {
    state,
    medianGapThisWeek,
    medianGapLastWeek,
    avgThisWeek: a.avg7,
    avgLastWeek: a.prevAvg7,
    longestGapThisWeek:
      gaps.length === 0 ? null : Math.round(gaps.reduce((m, g) => Math.max(m, g))),
    historyDays,
    recovery: pickRecovery(a.items, a.minutesSinceLast),
  }
}
