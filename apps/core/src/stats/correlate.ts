// `correlate` (#107): Spearman's rank correlation between two daily series, B taken `lag` days after
// A (B's day = A's day + lag, 0 to 3), over the days both have a value. One lag per question: trying
// every lag and keeping the best would find links that aren't there.
//
// The chance check is Fisher's z with Spearman's standard error, sqrt(1.06 / (n − 3)): the rough 95%
// interval of atanh(rho) must leave out zero. The size is |rho| (the table in basics.ts). A series
// that never varies has no rho.
import {
  bySize,
  CORRELATE_MIN,
  daily,
  dayNumber,
  MAX_LAG,
  ranks,
  RHO_STEPS,
  round,
  StatsInputError,
  Z95,
  type DayValue,
  type DayWindow,
  type StatCommon,
  type Strength,
} from './basics.ts'

export interface CorrelateResult extends StatCommon {
  kind: 'correlate'
  /** Days from A to B. */
  lag: number
  /** A's first and last paired day. */
  from: string | null
  to: string | null
  /** Spearman's rho, -1 to 1; null below the minimum or when a series never varies. */
  rho: number | null
  /** `together`: higher A goes with higher B; `opposite`: with lower B; `none` below the check. */
  direction: 'together' | 'opposite' | 'none'
}

/** The Pearson correlation of two equal-length lists, or null when either never varies. */
function pearson(xs: readonly number[], ys: readonly number[]): number | null {
  const n = xs.length
  const mx = xs.reduce((s, x) => s + x, 0) / n
  const my = ys.reduce((s, y) => s + y, 0) / n
  let sxy = 0
  let sxx = 0
  let syy = 0
  for (let i = 0; i < n; i++) {
    const dx = (xs[i] ?? 0) - mx
    const dy = (ys[i] ?? 0) - my
    sxy += dx * dy
    sxx += dx * dx
    syy += dy * dy
  }
  if (sxx === 0 || syy === 0) return null
  return Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)))
}

/** `window` keeps A's days; B's paired days may run up to `lag` days past it. */
export function correlate(
  a: readonly DayValue[],
  b: readonly DayValue[],
  lag = 0,
  window: DayWindow = {},
): CorrelateResult {
  if (!Number.isInteger(lag) || lag < 0 || lag > MAX_LAG) {
    throw new StatsInputError(`the lag is a whole number of days from 0 to ${MAX_LAG}`)
  }
  const bByDay = new Map(daily(b).map((r) => [dayNumber(r.day), r.value]))
  const pairs = daily(a, window).flatMap((r) => {
    const other = bByDay.get(dayNumber(r.day) + lag)
    return other === undefined ? [] : [{ day: r.day, x: r.value, y: other }]
  })
  const n = pairs.length
  const base = {
    kind: 'correlate' as const,
    n,
    lag,
    from: pairs[0]?.day ?? null,
    to: pairs.at(-1)?.day ?? null,
  }
  if (n < CORRELATE_MIN) {
    return { ...base, rho: null, direction: 'none', strength: 'none', tooLittleData: true }
  }
  const rho = pearson(ranks(pairs.map((p) => p.x)), ranks(pairs.map((p) => p.y)))
  if (rho === null) {
    return { ...base, rho: null, direction: 'none', strength: 'none', tooLittleData: false }
  }
  const beyondChance =
    Math.abs(rho) === 1 || Math.abs(Math.atanh(rho)) > Z95 * Math.sqrt(1.06 / (n - 3))
  const strength: Strength = beyondChance ? bySize(rho, RHO_STEPS) : 'none'
  return {
    ...base,
    rho: round(rho),
    direction: strength === 'none' ? 'none' : rho > 0 ? 'together' : 'opposite',
    strength,
    tooLittleData: false,
  }
}
