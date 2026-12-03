// `trend` (#107): which way a daily series moves, and how fast, in its own unit per week.
//
// The slope is Theil–Sen's: the median of the slopes between every two days, which one wild day
// can't skew, and gaps don't bend (each pair's slope uses the days between them). The chance check is
// Mann–Kendall's (S against its tie-corrected variance, |z| over Z95); the size is Kendall's tau-b of
// the values against time (the table in basics.ts).
import {
  bySize,
  daily,
  dayNumber,
  median,
  round,
  TAU_STEPS,
  tieGroups,
  TREND_MIN,
  Z95,
  type DayValue,
  type DayWindow,
  type StatCommon,
  type Strength,
} from './basics.ts'

export interface TrendResult extends StatCommon {
  kind: 'trend'
  /** The first and last day with a value, in the window. */
  from: string | null
  to: string | null
  /** Theil–Sen slope, in the metric's unit per week; null below the minimum. */
  slopePerWeek: number | null
  /** Kendall's tau-b of the values against time, -1 to 1; null below the minimum. */
  tau: number | null
  /** `flat` unless the trend passes the chance check. */
  direction: 'up' | 'down' | 'flat'
}

export function trend(series: readonly DayValue[], window: DayWindow = {}): TrendResult {
  const rows = daily(series, window)
  const n = rows.length
  const base = {
    kind: 'trend' as const,
    n,
    from: rows[0]?.day ?? null,
    to: rows.at(-1)?.day ?? null,
  }
  if (n < TREND_MIN) {
    return {
      ...base,
      slopePerWeek: null,
      tau: null,
      direction: 'flat',
      strength: 'none',
      tooLittleData: true,
    }
  }
  const xs = rows.map((r) => dayNumber(r.day))
  const ys = rows.map((r) => r.value)
  const slopes: number[] = []
  let s = 0
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dy = (ys[j] ?? 0) - (ys[i] ?? 0)
      slopes.push(dy / ((xs[j] ?? 0) - (xs[i] ?? 0)))
      s += Math.sign(dy)
    }
  }
  // Mann–Kendall: S's variance with ties in the values taken out; time has no ties (one value a day).
  const ties = tieGroups(ys)
  const varS =
    (n * (n - 1) * (2 * n + 5) - ties.reduce((sum, t) => sum + t * (t - 1) * (2 * t + 5), 0)) / 18
  const z = varS > 0 ? (s - Math.sign(s)) / Math.sqrt(varS) : 0
  const pairs = (n * (n - 1)) / 2
  const tiedPairs = ties.reduce((sum, t) => sum + (t * (t - 1)) / 2, 0)
  const tau = pairs > tiedPairs ? s / Math.sqrt(pairs * (pairs - tiedPairs)) : 0
  const strength: Strength = Math.abs(z) > Z95 ? bySize(tau, TAU_STEPS) : 'none'
  return {
    ...base,
    slopePerWeek: round(median(slopes) * 7),
    tau: round(tau),
    direction: strength === 'none' ? 'flat' : s > 0 ? 'up' : 'down',
    strength,
    tooLittleData: false,
  }
}
