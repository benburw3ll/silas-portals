// `link` (ADR-0095): whether two daily series go together once what makes any two series look alike
// is taken out. `correlate` answers the owner's one question; this one is for the finder, which asks
// about every pair, so it is built to say no:
//
// - the drift: each series' straight line over the paired days, and its weekday-to-weekend step,
//   are subtracted first, so two things that both crept up, or both change on Saturdays, are not a
//   link;
// - the carry-over: a day much like the day before is not a new piece of evidence. The sample is
//   shrunk to n·(1 − r₁r₂)/(1 + r₁r₂), r₁ and r₂ being each series' own day-to-day correlation;
// - the halves: the link holds, the same way round, in the first half of the history and the second.
//
// The size is Spearman's rho on what is left (RHO_STEPS); `p` is for the caller's Holm correction.
import {
  daily,
  dayNumber,
  mean,
  median,
  pearson,
  ranks,
  StatsInputError,
  weekday,
  type DayValue,
} from './basics.ts'
import { pOfT } from './chance.ts'

/** The fewest paired days `link` looks at. */
export const LINK_MIN = 28
/** The least |rho| each half must show, the same way round as the whole. */
export const HALF_RHO = 0.15

/** The outcome's plain average on the days its lever was high, and on the others. */
export interface LinkSide {
  n: number
  mean: number
}

export interface LinkResult {
  /** Paired days. */
  n: number
  /** Spearman's rho on what is left of both series. */
  rho: number
  /** The chance of at least this rho with no link, for the shrunk sample. */
  p: number
  /** Whether both halves say the same. */
  halves: boolean
  /** b's average on the days a was above its median, and on the rest. */
  high: LinkSide
  low: LinkSide
}

/** What is left of `ys` once its straight line over `xs` and its weekend step are out. */
function residuals(xs: readonly number[], ys: readonly number[], weekend: readonly boolean[]) {
  const [mx, my] = [mean(xs), mean(ys)]
  let sxy = 0
  let sxx = 0
  for (const [i, x] of xs.entries()) {
    sxy += (x - mx) * ((ys[i] ?? 0) - my)
    sxx += (x - mx) ** 2
  }
  const slope = sxx === 0 ? 0 : sxy / sxx
  const flat = ys.map((y, i) => y - my - slope * ((xs[i] ?? 0) - mx))
  const of = (on: boolean) => flat.filter((_, i) => weekend[i] === on)
  const step = { on: of(true), off: of(false) }
  const [on, off] = [
    step.on.length === 0 ? 0 : mean(step.on),
    step.off.length === 0 ? 0 : mean(step.off),
  ]
  // Rounded, so a series that never varies stays level instead of ranking float noise.
  return flat.map((v, i) => Number((v - (weekend[i] === true ? on : off)).toPrecision(10)))
}

/** How much a day looks like the day before it, 0 to 1 (a see-saw counts as 0). */
export function carryOver(days: readonly number[], vs: readonly number[]): number {
  const m = mean(vs)
  let next = 0
  let pairs = 0
  let all = 0
  for (const [i, v] of vs.entries()) {
    all += (v - m) ** 2
    if (i > 0 && (days[i] ?? 0) - (days[i - 1] ?? 0) === 1) {
      next += (v - m) * ((vs[i - 1] ?? 0) - m)
      pairs++
    }
  }
  if (all === 0 || pairs === 0) return 0
  return Math.min(0.99, Math.max(0, next / pairs / (all / vs.length)))
}

const spearman = (xs: readonly number[], ys: readonly number[]): number | null =>
  pearson(ranks(xs), ranks(ys))

/**
 * Whether `a` goes with `b` taken `lag` days later, over the days both have a value. Null when
 * there are too few of them, or one of the two hardly varies, so nothing can be asked.
 */
export function link(
  a: readonly DayValue[],
  b: readonly DayValue[],
  lag: 0 | 1 = 0,
): LinkResult | null {
  if (![0, 1].includes(lag)) throw new StatsInputError('the lag is 0 or 1')
  const later = new Map(daily(b).map((r) => [dayNumber(r.day), r.value]))
  const pairs = daily(a).flatMap((r) => {
    const d = dayNumber(r.day)
    const y = later.get(d + lag)
    return y === undefined ? [] : [{ d, weekend: [0, 6].includes(weekday(r.day)), x: r.value, y }]
  })
  const n = pairs.length
  if (n < LINK_MIN) return null
  const days = pairs.map((p) => p.d)
  const weekend = pairs.map((p) => p.weekend)
  // b's own day decides its weekend step: a Friday's lever goes with a Saturday's outcome.
  const weekendB = pairs.map((p) => [0, 6].includes((((p.d + lag + 4) % 7) + 7) % 7))
  const x = residuals(
    days,
    pairs.map((p) => p.x),
    weekend,
  )
  const y = residuals(
    days,
    pairs.map((p) => p.y),
    weekendB,
  )
  const rho = spearman(x, y)
  if (rho === null) return null
  const carried = carryOver(days, x) * carryOver(days, y)
  const left = (n * (1 - carried)) / (1 + carried)
  const t = Math.abs(rho) === 1 ? Infinity : rho * Math.sqrt((left - 2) / (1 - rho ** 2))
  const mid = Math.floor(n / 2)
  const halves = [
    spearman(x.slice(0, mid), y.slice(0, mid)),
    spearman(x.slice(mid), y.slice(mid)),
  ].every((h) => h !== null && Math.sign(h) === Math.sign(rho) && Math.abs(h) >= HALF_RHO)
  const usual = median(pairs.map((p) => p.x))
  // A lever that is nearly always at its top value splits below it, so neither side is empty.
  const top = pairs.every((p) => p.x <= usual)
  const isHigh = (v: number) => (top ? v >= usual : v > usual)
  const side = (high: boolean): LinkSide => {
    const ys = pairs.filter((p) => isHigh(p.x) === high).map((p) => p.y)
    return { n: ys.length, mean: ys.length === 0 ? 0 : mean(ys) }
  }
  return { n, rho, p: pOfT(t, left - 2), halves, high: side(true), low: side(false) }
}
