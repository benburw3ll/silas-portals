// `compare` (#107): one daily series in two groups of days, as a difference of means and medians and
// an effect size. The groups are two windows, weekdays against weekends, or the days in a list (days
// with an event) against the other days.
//
// The chance check is Welch's: the difference against its standard error, over Student's t at the
// Welch–Satterthwaite degrees of freedom. The size is Cohen's d, the difference over the pooled
// standard deviation (the table in basics.ts). Two groups that each never vary but differ are
// `strong`, with no d (it would be infinite).
import {
  bySize,
  checkDay,
  checkWindow,
  COMPARE_MIN,
  D_STEPS,
  daily,
  inWindow,
  mean,
  median,
  round,
  StatsInputError,
  t95,
  variance,
  weekday,
  type DayValue,
  type DayWindow,
  type StatCommon,
  type Strength,
} from './basics.ts'

/** A window with both ends. */
export interface Span {
  from: string
  to: string
}

/** How the days split into group a and group b. */
export type Split =
  /** a: the days in one window; b: the days in another that doesn't overlap it. */
  | { by: 'windows'; a: Span; b: Span }
  /** a: Monday to Friday; b: Saturday and Sunday. */
  | { by: 'weekdays'; window?: DayWindow }
  /** a: the listed days (days with an event); b: the series' other days. `label` names a. */
  | { by: 'days'; days: readonly string[]; label?: string; window?: DayWindow }

export interface Group {
  /** What the group is: "weekdays", "weekends", "2026-01-01 to 2026-01-31", "other days". */
  label: string
  n: number
  /** Null when either group is below the minimum. */
  mean: number | null
  median: number | null
}

export interface CompareResult extends StatCommon {
  kind: 'compare'
  a: Group
  b: Group
  /** a's mean minus b's; null below the minimum. */
  meanDiff: number | null
  medianDiff: number | null
  /** Cohen's d, a against b; null below the minimum or when neither group varies. */
  effectSize: number | null
  /** a against b; `same` unless the difference passes the chance check. */
  direction: 'higher' | 'lower' | 'same'
}

function groups(series: readonly DayValue[], split: Split): [Group, number[], Group, number[]] {
  const pick = (rows: DayValue[], label: string): [Group, number[]] => [
    { label, n: rows.length, mean: null, median: null },
    rows.map((r) => r.value),
  ]
  switch (split.by) {
    case 'windows': {
      checkWindow(split.a)
      checkWindow(split.b)
      if (split.a.from <= split.b.to && split.b.from <= split.a.to) {
        throw new StatsInputError('the two windows overlap')
      }
      const rows = daily(series)
      return [
        ...pick(
          rows.filter((r) => inWindow(r.day, split.a)),
          `${split.a.from} to ${split.a.to}`,
        ),
        ...pick(
          rows.filter((r) => inWindow(r.day, split.b)),
          `${split.b.from} to ${split.b.to}`,
        ),
      ]
    }
    case 'weekdays': {
      const rows = daily(series, split.window)
      const weekend = (r: DayValue) => [0, 6].includes(weekday(r.day))
      return [
        ...pick(
          rows.filter((r) => !weekend(r)),
          'weekdays',
        ),
        ...pick(rows.filter(weekend), 'weekends'),
      ]
    }
    case 'days': {
      for (const day of split.days) checkDay(day, 'a listed day')
      const listed = new Set(split.days)
      const rows = daily(series, split.window)
      return [
        ...pick(
          rows.filter((r) => listed.has(r.day)),
          split.label ?? 'listed days',
        ),
        ...pick(
          rows.filter((r) => !listed.has(r.day)),
          'other days',
        ),
      ]
    }
  }
}

export function compare(series: readonly DayValue[], split: Split): CompareResult {
  const [a, as, b, bs] = groups(series, split)
  const n = a.n + b.n
  if (a.n < COMPARE_MIN || b.n < COMPARE_MIN) {
    return {
      kind: 'compare',
      n,
      a,
      b,
      meanDiff: null,
      medianDiff: null,
      effectSize: null,
      direction: 'same',
      strength: 'none',
      tooLittleData: true,
    }
  }
  const diff = mean(as) - mean(bs)
  const [va, vb] = [variance(as), variance(bs)]
  const se = Math.sqrt(va / a.n + vb / b.n)
  let effectSize: number | null = null
  let strength: Strength
  if (se === 0) {
    strength = diff === 0 ? 'none' : 'strong'
  } else {
    const df =
      (va / a.n + vb / b.n) ** 2 / ((va / a.n) ** 2 / (a.n - 1) + (vb / b.n) ** 2 / (b.n - 1))
    const pooled = Math.sqrt(((a.n - 1) * va + (b.n - 1) * vb) / (n - 2))
    effectSize = diff / pooled
    strength = Math.abs(diff) / se > t95(df) ? bySize(effectSize, D_STEPS) : 'none'
  }
  return {
    kind: 'compare',
    n,
    a: { ...a, mean: round(mean(as)), median: round(median(as)) },
    b: { ...b, mean: round(mean(bs)), median: round(median(bs)) },
    meanDiff: round(diff),
    medianDiff: round(median(as) - median(bs)),
    effectSize: effectSize === null ? null : round(effectSize),
    direction: strength === 'none' ? 'same' : diff > 0 ? 'higher' : 'lower',
    strength,
    tooLittleData: false,
  }
}
