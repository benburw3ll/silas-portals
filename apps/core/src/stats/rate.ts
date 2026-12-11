// `rateBy` (#107): the share of a yes/no outcome in each group (a time window, a weekday, a ladder
// step), with Wilson 95% intervals. Built ahead: learning from nudges (#154) is to read it.
//
// Each group is held against the rest (every other group together). The chance check is the
// two-proportion z test (pooled), |z| over Z95; the size is Cohen's h, 2·asin(√p₁) − 2·asin(√p₂)
// (the table in basics.ts). A group or a rest below the minimum gets no comparison.
import {
  bySize,
  H_STEPS,
  RATE_MIN,
  round,
  stronger,
  Z95,
  type StatCommon,
  type Strength,
} from './basics.ts'

/** One yes/no outcome in a named group. */
export interface Outcome {
  group: string
  yes: boolean
}

export interface Interval {
  low: number
  high: number
}

export interface RateGroup extends StatCommon {
  group: string
  /** Outcomes that were yes. */
  yes: number
  /** The share that was yes, 0 to 1, and its Wilson interval; null below the minimum. */
  rate: number | null
  low: number | null
  high: number | null
  /** This group's rate minus the rest's; null when either is below the minimum. */
  diffFromRest: number | null
  /** Against the rest; `same` unless the difference passes the chance check. */
  direction: 'higher' | 'lower' | 'same'
}

export interface RateResult extends StatCommon {
  kind: 'rate'
  yes: number
  /** Over every outcome; null below the minimum. */
  rate: number | null
  low: number | null
  high: number | null
  /** In the order each group first appears. */
  groups: RateGroup[]
}

/** The Wilson score 95% interval for `yes` out of `n` (n > 0). */
export function wilson(yes: number, n: number): Interval {
  const p = yes / n
  const z2 = Z95 ** 2
  const scale = 1 + z2 / n
  const centre = (p + z2 / (2 * n)) / scale
  const half = (Z95 * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n ** 2))) / scale
  return { low: Math.max(0, centre - half), high: Math.min(1, centre + half) }
}

function share(yes: number, n: number): Pick<RateGroup, 'rate' | 'low' | 'high'> {
  if (n < RATE_MIN) return { rate: null, low: null, high: null }
  const { low, high } = wilson(yes, n)
  return { rate: round(yes / n), low: round(low), high: round(high) }
}

function againstRest(
  yes: number,
  n: number,
  restYes: number,
  restN: number,
): Pick<RateGroup, 'diffFromRest' | 'direction' | 'strength'> {
  if (n < RATE_MIN || restN < RATE_MIN) {
    return { diffFromRest: null, direction: 'same', strength: 'none' }
  }
  const [p1, p2] = [yes / n, restYes / restN]
  const pooled = (yes + restYes) / (n + restN)
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / n + 1 / restN))
  // se is 0 only when every outcome is the same, and then so are the two rates.
  const h = 2 * Math.asin(Math.sqrt(p1)) - 2 * Math.asin(Math.sqrt(p2))
  const strength: Strength = se > 0 && Math.abs(p1 - p2) / se > Z95 ? bySize(h, H_STEPS) : 'none'
  return {
    diffFromRest: round(p1 - p2),
    direction: strength === 'none' ? 'same' : p1 > p2 ? 'higher' : 'lower',
    strength,
  }
}

export function rateBy(outcomes: readonly Outcome[]): RateResult {
  const counts = new Map<string, { n: number; yes: number }>()
  for (const { group, yes } of outcomes) {
    const c = counts.get(group) ?? { n: 0, yes: 0 }
    c.n++
    if (yes) c.yes++
    counts.set(group, c)
  }
  const n = outcomes.length
  const yes = outcomes.filter((o) => o.yes).length
  const groups = [...counts].map(([group, c]): RateGroup => ({
    group,
    n: c.n,
    yes: c.yes,
    ...share(c.yes, c.n),
    ...againstRest(c.yes, c.n, yes - c.yes, n - c.n),
    tooLittleData: c.n < RATE_MIN,
  }))
  return {
    kind: 'rate',
    n,
    yes,
    ...share(yes, n),
    groups,
    strength: groups.reduce<Strength>((s, g) => stronger(s, g.strength), 'none'),
    tooLittleData: groups.every((g) => g.tooLittleData),
  }
}
