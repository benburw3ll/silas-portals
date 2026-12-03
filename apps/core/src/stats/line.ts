// One plain line for a stats result (#107), for Silas's tools to reuse: n, the strength label and
// the direction, in words that say "goes with", never "causes". It quotes no value from the data:
// only the result's counts and labels, the minimums, and the names the caller passes.
import { COMPARE_MIN, CORRELATE_MIN, RATE_MIN, SUMMARY_MIN, TREND_MIN } from './basics.ts'
import type { CompareResult } from './compare.ts'
import type { CorrelateResult } from './correlate.ts'
import type { RateResult } from './rate.ts'
import type { SummaryResult } from './summary.ts'
import type { TrendResult } from './trend.ts'

export type StatResult = SummaryResult | TrendResult | CompareResult | CorrelateResult | RateResult

/** What the caller calls the series: `a`, and `b` for a correlation ("sleep", "mood"). */
export interface LineNames {
  a?: string
  b?: string
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1)

const after = (lag: number): string =>
  lag === 0 ? 'the same day' : lag === 1 ? 'the next day' : `${lag} days later`

function rateLine(r: RateResult, a: string): string {
  if (r.tooLittleData) {
    return `Too little data on ${a}: no group has ${RATE_MIN} outcomes (n = ${r.n}).`
  }
  const top = r.groups.find((g) => g.strength === r.strength && g.strength !== 'none')
  if (top === undefined) return `${cap(a)}: no group stands out beyond chance (n = ${r.n}).`
  return `${cap(a)} is ${top.direction} for ${top.group} than the rest, a ${top.strength} difference (n = ${top.n} of ${r.n}).`
}

export function plainLine(result: StatResult, names: LineNames = {}): string {
  switch (result.kind) {
    case 'summary': {
      const a = names.a ?? 'the series'
      return result.tooLittleData
        ? `Too little data on ${a}: ${result.n} days, ${SUMMARY_MIN} needed.`
        : `${cap(a)}: ${result.n} days with a value.`
    }
    case 'trend': {
      const a = names.a ?? 'the series'
      if (result.tooLittleData) {
        return `Too little data for a trend in ${a}: ${result.n} days, ${TREND_MIN} needed.`
      }
      return result.direction === 'flat'
        ? `${cap(a)}: no trend beyond chance (n = ${result.n} days).`
        : `${cap(a)} goes ${result.direction}, a ${result.strength} trend (n = ${result.n} days).`
    }
    case 'compare': {
      const a = names.a ?? 'the series'
      const { a: x, b: y } = result
      if (result.tooLittleData) {
        return `Too little data to compare ${a}: ${x.n} days for ${x.label} and ${y.n} for ${y.label}, ${COMPARE_MIN} in each needed.`
      }
      const n = `(n = ${x.n} and ${y.n} days)`
      return result.direction === 'same'
        ? `${cap(a)}: no difference between ${x.label} and ${y.label} beyond chance ${n}.`
        : `${cap(a)} is ${result.direction} for ${x.label} than for ${y.label}, a ${result.strength} difference ${n}.`
    }
    case 'correlate': {
      const [a, b] = [names.a ?? 'A', names.b ?? 'B']
      if (result.tooLittleData) {
        return `Too little data to link ${a} and ${b}: ${result.n} paired days, ${CORRELATE_MIN} needed.`
      }
      const n = `(n = ${result.n} paired days)`
      if (result.direction === 'none') {
        return `No link between ${a} and ${b} ${after(result.lag)} beyond chance ${n}.`
      }
      const other = result.direction === 'together' ? 'higher' : 'lower'
      return `Higher ${a} goes with ${other} ${b} ${after(result.lag)}: a ${result.strength} link ${n}.`
    }
    case 'rate':
      return rateLine(result, names.a ?? 'the yes rate')
  }
}
