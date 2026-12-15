// The stats module's shared parts (#107): the input shape, the minimums, the strength thresholds and
// the small maths the functions share. Pure: no AI, no I/O, no clock, no time zone. Days are
// YYYY-MM-DD strings, counted with UTC date maths. Results say what goes with what, never what
// causes it.
import { isDayKey } from '../time.ts'

/** One value for one day. A series has at most one per day, gaps allowed, in any order. */
export interface DayValue {
  day: string
  value: number
}

/** A range of days, both ends included; either end may be left open. */
export interface DayWindow {
  from?: string
  to?: string
}

export type Strength = 'none' | 'weak' | 'clear' | 'strong'

/** What every result carries. */
export interface StatCommon {
  /** The data points the result rests on: days, paired days or outcomes. */
  n: number
  strength: Strength
  /** Below the function's minimum: the numbers that could be quoted as a finding are null. */
  tooLittleData: boolean
}

// The fewest data points each function needs before it says anything. A product rule: real history
// is short, and then "too little data" is the right answer. No call can lower them.
export const SUMMARY_MIN = 1
/** Daily values. */
export const TREND_MIN = 7
/** Days in each group. */
export const COMPARE_MIN = 5
/** Paired days. */
export const CORRELATE_MIN = 14
/** Outcomes in a group. */
export const RATE_MIN = 5
/** The longest lag `correlate` looks at, in days. */
export const MAX_LAG = 3

// Strength. A result is `none` while chance alone would easily explain it, whatever its size: when
// its rough 95% interval includes zero (each function says how it checks). Above that, its size sets
// the label:
//
//   function   size measured by                              weak   clear  strong
//   correlate  |Spearman rho|                                 0.2    0.4    0.6
//   trend      |Kendall tau-b| of the values against time     0.13   0.26   0.41  (rho's steps as tau)
//   compare    |Cohen's d|: difference / pooled SD            0.2    0.5    0.8
//   rateBy     |Cohen's h|: a group's rate against the rest    0.2    0.5    0.8
//
// A real but tiny effect, under the weak step, stays `none`. A summary describes; it is always `none`.
type Steps = readonly [weak: number, clear: number, strong: number]
export const RHO_STEPS: Steps = [0.2, 0.4, 0.6]
export const TAU_STEPS: Steps = [0.13, 0.26, 0.41]
export const D_STEPS: Steps = [0.2, 0.5, 0.8]
export const H_STEPS: Steps = [0.2, 0.5, 0.8]

/** The two-sided 95% point of the normal distribution. */
export const Z95 = 1.959964

/** The label for a size that has passed its chance check. */
export function bySize(size: number, steps: Steps): Strength {
  const s = Math.abs(size)
  if (s >= steps[2]) return 'strong'
  if (s >= steps[1]) return 'clear'
  if (s >= steps[0]) return 'weak'
  return 'none'
}

const ORDER: readonly Strength[] = ['none', 'weak', 'clear', 'strong']

/** The stronger of two labels. */
export const stronger = (a: Strength, b: Strength): Strength =>
  ORDER.indexOf(b) > ORDER.indexOf(a) ? b : a

/** A series or a call that doesn't fit; the message says why and never holds a value. */
export class StatsInputError extends Error {
  override name = 'StatsInputError'
}

/**
 * Rounded for a tool result: 4 significant digits, and whole numbers from 1,000 up, so a count or a
 * step total keeps its last digit.
 */
export function round(x: number): number {
  const r = Math.abs(x) >= 1000 ? Math.round(x) : Number(x.toPrecision(4))
  return r === 0 ? 0 : r // no -0
}

const MS_PER_DAY = 86_400_000

/** Days since 1970-01-01 (UTC date maths). */
export const dayNumber = (day: string): number =>
  Math.round(Date.parse(`${day}T00:00:00Z`) / MS_PER_DAY)

/** 0 for Sunday to 6 for Saturday. 1970-01-01 was a Thursday. */
export const weekday = (day: string): number => (((dayNumber(day) + 4) % 7) + 7) % 7

/** Checks a day: a real one, written YYYY-MM-DD. */
export function checkDay(day: string, what: string): void {
  if (!isDayKey(day)) throw new StatsInputError(`${what} must be a real day written YYYY-MM-DD`)
}

/** Checks a window's ends: real days, `from` first. */
export function checkWindow(window: DayWindow): void {
  if (window.from !== undefined) checkDay(window.from, 'a window end')
  if (window.to !== undefined) checkDay(window.to, 'a window end')
  if (window.from !== undefined && window.to !== undefined && window.from > window.to) {
    throw new StatsInputError('a window starts on or before its last day')
  }
}

export const inWindow = (day: string, window: DayWindow): boolean =>
  (window.from === undefined || day >= window.from) && (window.to === undefined || day <= window.to)

/**
 * A series checked (real days, finite values, one value a day) and sorted by day, kept to `window`.
 * Several values on one day are the caller's to combine first.
 */
export function daily(series: readonly DayValue[], window: DayWindow = {}): DayValue[] {
  checkWindow(window)
  const seen = new Set<string>()
  for (const { day, value } of series) {
    checkDay(day, 'a day')
    if (!Number.isFinite(value)) throw new StatsInputError('a value must be a finite number')
    if (seen.has(day)) {
      throw new StatsInputError('a series has two values for one day: combine them first')
    }
    seen.add(day)
  }
  return series
    .filter((row) => inWindow(row.day, window))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
}

const allSame = (xs: readonly number[]): boolean => xs.every((x) => x === xs[0])

/** The mean of a non-empty list; exact for a list of one repeated value. */
export function mean(xs: readonly number[]): number {
  if (allSame(xs)) return xs[0] ?? 0
  return xs.reduce((a, b) => a + b, 0) / xs.length
}

/** The middle value of a non-empty list (the mean of the two middle ones for an even count). */
export function median(xs: readonly number[]): number {
  const sorted = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2
}

/** The sample variance (n − 1); 0 for fewer than two values or one repeated value. */
export function variance(xs: readonly number[]): number {
  if (xs.length < 2 || allSame(xs)) return 0
  const m = mean(xs)
  return xs.reduce((sum, x) => sum + (x - m) ** 2, 0) / (xs.length - 1)
}

/** Ranks from 1, ties sharing the mean of their ranks: [10, 20, 20, 30] gives [1, 2.5, 2.5, 4]. */
export function ranks(xs: readonly number[]): number[] {
  const order = xs.map((x, i) => ({ x, i })).sort((a, b) => a.x - b.x)
  const out = new Array<number>(xs.length).fill(0)
  let start = 0
  while (start < order.length) {
    let end = start
    while (end + 1 < order.length && order[end + 1]?.x === order[start]?.x) end++
    const shared = (start + end) / 2 + 1
    for (let k = start; k <= end; k++) out[order[k]?.i ?? 0] = shared
    start = end + 1
  }
  return out
}

/** The Pearson correlation of two equal-length lists, or null when either never varies. */
export function pearson(xs: readonly number[], ys: readonly number[]): number | null {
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

/** The sizes of the groups of equal values (groups of one left out). */
export function tieGroups(xs: readonly number[]): number[] {
  const counts = new Map<number, number>()
  for (const x of xs) counts.set(x, (counts.get(x) ?? 0) + 1)
  return [...counts.values()].filter((t) => t > 1)
}

/**
 * Student's t two-sided 95% point for `df` degrees of freedom: the Cornish–Fisher expansion around
 * Z95, within 0.01 of the printed table from 3 degrees up (every caller has at least 4).
 */
export function t95(df: number): number {
  const v = Math.max(df, 1)
  const z = Z95
  const [z3, z5, z7, z9] = [z ** 3, z ** 5, z ** 7, z ** 9]
  return (
    z +
    (z3 + z) / (4 * v) +
    (5 * z5 + 16 * z3 + 3 * z) / (96 * v ** 2) +
    (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * v ** 3) +
    (79 * z9 + 776 * z7 + 1482 * z5 - 1920 * z3 - 945 * z) / (92160 * v ** 4)
  )
}
