// `summary` (#107): how many days, and their mean, median, lowest and highest value, over a window.
// It describes and finds nothing, so its strength is always `none`.
import {
  daily,
  mean,
  median,
  round,
  SUMMARY_MIN,
  type DayValue,
  type DayWindow,
  type StatCommon,
} from './basics.ts'

export interface SummaryResult extends StatCommon {
  kind: 'summary'
  /** The first and last day with a value, in the window. */
  from: string | null
  to: string | null
  mean: number | null
  median: number | null
  min: number | null
  max: number | null
}

export function summary(series: readonly DayValue[], window: DayWindow = {}): SummaryResult {
  const rows = daily(series, window)
  const n = rows.length
  const base = {
    kind: 'summary' as const,
    n,
    from: rows[0]?.day ?? null,
    to: rows.at(-1)?.day ?? null,
    strength: 'none' as const,
  }
  if (n < SUMMARY_MIN) {
    return { ...base, mean: null, median: null, min: null, max: null, tooLittleData: true }
  }
  const values = rows.map((r) => r.value)
  return {
    ...base,
    mean: round(mean(values)),
    median: round(median(values)),
    min: round(values.reduce((m, v) => Math.min(m, v))),
    max: round(values.reduce((m, v) => Math.max(m, v))),
    tooLittleData: false,
  }
}
