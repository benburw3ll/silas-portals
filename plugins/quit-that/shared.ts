// Pure helpers shared by the server (Telegram replies) and the widget, so both say the same
// thing the same way. No Node, no server code: the widget imports this file.
import type { z } from 'zod'
import {
  EASING_MIN_DAYS,
  type Benefit,
  type Easing,
  type Pacing,
  type Status,
  type Verdict,
} from './contract.ts'

type StatusData = z.output<typeof Status>
type BenefitData = z.output<typeof Benefit>

export const VERDICT_LABEL: Record<z.output<typeof Verdict>, string> = {
  measuring: 'Measuring',
  moderation: 'Moderation',
  'cutting-down': 'Cutting down',
  excessive: 'Excessive',
}

export const VERDICT_EMOJI: Record<z.output<typeof Verdict>, string> = {
  measuring: '📏',
  moderation: '🟢',
  'cutting-down': '📉',
  excessive: '🛑',
}

/** A habit tracked only has no verdict (#1357): the words and the mark it shows instead. */
export const TRACKING_LABEL = 'Tracking only'
export const TRACKING_EMOJI = '📊'

/** A verdict's word, or "Tracking only" for none. */
export const verdictLabel = (v: z.output<typeof Verdict> | null): string =>
  v === null ? TRACKING_LABEL : VERDICT_LABEL[v]

/** A verdict's mark, or the tracking one for none. */
export const verdictEmoji = (v: z.output<typeof Verdict> | null): string =>
  v === null ? TRACKING_EMOJI : VERDICT_EMOJI[v]

/** "40 min", "2h", "2h 05m", "1 day", "3d 4h". */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes))
  if (m < 60) return `${String(m)} min`
  if (m < 24 * 60) {
    const h = Math.floor(m / 60)
    const rest = m % 60
    return rest === 0 ? `${String(h)}h` : `${String(h)}h ${String(rest).padStart(2, '0')}m`
  }
  const d = Math.floor(m / 1440)
  const h = Math.floor((m % 1440) / 60)
  if (h === 0) return d === 1 ? '1 day' : `${String(d)} days`
  return `${String(d)}d ${String(h)}h`
}

/** A daily average with one decimal: "4.6", "5". */
export const perDay = (n: number): string => String(Math.round(n * 10) / 10)

/** A dose or a size to a thousandth, as the products' figures are: a tenth would show 0.04 g as "0 g". */
export const toThousandth = (n: number): string => String(Math.round(n * 1000) / 1000)

/**
 * A dose's daily average: a tenth, as every average reads ("349.3"), and a thousandth only under
 * 1, where a tenth would turn 0.375 into "0.4" beside a day's "0.375".
 */
export const doseAverage = (n: number): string => (Math.abs(n) < 1 ? toThousandth(n) : perDay(n))

/** "3rd". */
export function ordinal(n: number): string {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${String(n)}th`
  return `${String(n)}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`
}

/** "1:12 PM" in the owner's time zone. */
export const clock = (iso: string, timeZone: string): string =>
  new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit' }).format(
    new Date(iso),
  )

/** "Mon, Nov 10" for a YYYY-MM-DD day. */
export const shortDay = (day: string): string =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  })

/** Minutes from the last use to `now`, or null when nothing is logged. */
export const minutesSince = (lastAt: string | null, now: Date): number | null =>
  lastAt === null ? null : Math.max(0, Math.floor((now.getTime() - Date.parse(lastAt)) / 60_000))

/**
 * The benefits already earned since the last use (the latest two) and the next three, with the
 * minutes still to wait. With nothing logged yet, every benefit is ahead, counted from now.
 */
export function benefitsFor(
  benefits: readonly BenefitData[],
  since: number | null,
): { earned: BenefitData[]; ahead: (BenefitData & { inMinutes: number })[] } {
  const sorted = [...benefits].sort((a, b) => a.afterMinutes - b.afterMinutes)
  const from = since ?? 0
  const earned = since === null ? [] : sorted.filter((b) => b.afterMinutes <= from)
  return {
    earned: earned.slice(-2).reverse(),
    ahead: sorted
      .filter((b) => b.afterMinutes > from)
      .slice(0, 3)
      .map((b) => ({ ...b, inMinutes: b.afterMinutes - from })),
  }
}

/** The unit with a leading space (" units") when the limit counts the amount; none otherwise. */
export const unitOf = (s: { limitBy: 'uses' | 'amount'; amountUnit: string | null }): string =>
  s.limitBy === 'amount' && s.amountUnit !== null ? ` ${s.amountUnit}` : ''

/**
 * The day's dose beside the count (#1358): "340 mg" for a habit with a unit whose limit counts
 * uses; none when the limit counts the amount (the total is the dose then) or with no unit. To a
 * thousandth, as the body's is, so a 0.04 g dose isn't "0 g".
 */
export const doseToday = (s: {
  limitBy: 'uses' | 'amount'
  amountUnit: string | null
  amount: number | null
}): string | null =>
  s.limitBy === 'uses' && s.amount !== null && s.amountUnit !== null
    ? `${toThousandth(s.amount)} ${s.amountUnit}`
    : null

/** A half-life in words: "45 min", "5 h", "1 h 30 min". */
export function halfLifeWords(minutes: number): string {
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  if (h === 0) return `${String(m)} min`
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}

/**
 * The "in you now" line (#1362), for a habit with a half-life: "About 120 mg in you now (an
 * estimate from a 5 h half-life)."; null without one.
 */
export function inYouLine(
  s: { inYou: number | null; amountUnit: string | null },
  halfLifeMinutes: number | null,
): string | null {
  if (s.inYou === null || s.amountUnit === null || halfLifeMinutes === null) return null
  return `About ${String(s.inYou)} ${s.amountUnit} in you now (an estimate from a ${halfLifeWords(halfLifeMinutes)} half-life).`
}

/**
 * Today against the plan: "4 of 5 today · drops to 4 on Mon, Nov 10" (the total, in amount mode),
 * "3 today · tracking only" with no limit (#1357), and the dose beside the count for a habit with
 * a unit ("3 today · 340 mg", #1358).
 */
export function limitLine(s: StatusData): string {
  const { plan } = s
  const unit = unitOf(s)
  const dose = doseToday(s)
  const withDose = dose === null ? '' : ` · ${dose}`
  if (plan.phase === 'tracking') return `${perDay(s.total)}${unit} today${withDose} · tracking only`
  if (plan.phase === 'measuring') {
    const starts = plan.nextStepOn === null ? '' : ` · plan starts ${shortDay(plan.nextStepOn)}`
    return `${perDay(s.total)}${unit} today${withDose} · measuring, day ${String(plan.measuringDay ?? 1)} of 7${starts}`
  }
  const today = `${perDay(s.total)} of ${String(plan.limit ?? 0)}${unit} today${withDose}`
  if (plan.phase === 'goal') return `${today} · at your goal`
  const next =
    plan.nextStepOn === null || plan.nextLimit === null
      ? ''
      : ` · drops to ${String(plan.nextLimit)} on ${shortDay(plan.nextStepOn)}`
  return `${today}${next}${plan.held ? ' (last step held)' : ''}`
}

/**
 * A day's total against its limit, as a habit's row says it (#1303): "0 today · 1 under", "6 today ·
 * 1 over", "5 today · at the limit", "0 today · at your goal" at a limit of none, and the count
 * alone while the plan measures (no limit yet).
 */
export function dayStanding(total: number, limit: number | null): string {
  const today = `${perDay(total)} today`
  if (limit === null) return today
  if (limit === 0 && total === 0) return `${today} · at your goal`
  if (total < limit) return `${today} · ${perDay(limit - total)} under`
  if (total > limit) return `${today} · ${perDay(total - limit)} over`
  return `${today} · at the limit`
}

/** The calendar day (YYYY-MM-DD) of `at` in the owner's time zone. */
const dayIn = (at: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone }).format(at)

/**
 * A past time with its day whenever it isn't today's (#837): "1:12 PM", "yesterday 6:00 AM",
 * "Tue 6:00 AM" within the week, "Nov 10, 6:00 AM" before that.
 */
export function clockWithDay(iso: string, timeZone: string, now: Date): string {
  const time = clock(iso, timeZone)
  const at = new Date(iso)
  // Both days parse as UTC midnights, so a DST change can't shift the count.
  const days = Math.round(
    (Date.parse(dayIn(now, timeZone)) - Date.parse(dayIn(at, timeZone))) / 86_400_000,
  )
  // Today's, or a time just ahead of a clock that hasn't ticked past midnight yet.
  if (days <= 0) return time
  if (days === 1) return `yesterday ${time}`
  const opts: Intl.DateTimeFormatOptions =
    days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' }
  const date = new Intl.DateTimeFormat('en-US', { timeZone, ...opts }).format(at)
  return days < 7 ? `${date} ${time}` : `${date}, ${time}`
}

/** "Last: 1:12 PM (2h 31m ago) · usually 2h 05m apart", "Last: yesterday 6:00 AM (20h ago)". */
export function lastLine(s: StatusData, timeZone: string, now?: Date): string {
  if (s.lastAt === null) return 'Nothing logged yet'
  const ago = now === undefined ? (s.minutesSinceLast ?? 0) : (minutesSince(s.lastAt, now) ?? 0)
  // Without a clock of its own, "now" is the time the status was read: the last use plus its age.
  const at = now ?? new Date(Date.parse(s.lastAt) + ago * 60_000)
  // Uses logged together have no gap worth a word: "usually 0 min apart" says nothing.
  const usual =
    s.usualGapMinutes === null || s.usualGapMinutes < 1
      ? ''
      : ` · usually ${duration(s.usualGapMinutes)} apart`
  return `Last: ${clockWithDay(s.lastAt, timeZone, at)} (${duration(ago)} ago)${usual}`
}

const PACING_EMOJI: Record<z.output<typeof Pacing>['state'], string> = {
  ahead: '⏳',
  'on-pace': '🎯',
  'past-limit': '📈',
}

/** The pacing line both doors show: "⏳ Wait 3h to stay on pace: 4 left today across 14h of your day." */
export const pacingLine = (p: z.output<typeof Pacing>): string =>
  `${PACING_EMOJI[p.state]} ${p.reason}`

type EasingData = z.output<typeof Easing>
/** The unit as unitOf() gives it (" units"), and the minutes since the last use, when known. */
export interface EasingWords {
  unit?: string
  sinceLast?: number | null
}

const EASING_LABEL = { easing: 'Easing', holding: 'Holding', 'not-yet': 'Not easing yet' }

/** ", up from 2h 40m" when this week's is above last week's, ", down from …" or ", as last week". */
const against = (cmp: number, last: string) =>
  cmp > 0 ? `, up from ${last}` : cmp < 0 ? `, down from ${last}` : ', as last week'

/**
 * The one line a check-in shows: "Too early to tell: day 3 of 10.", or "Easing: your usual gap is
 * 3h 10m, up from 2h 40m, and your daily average is down to 3.1 from 3.6." Only the owner's numbers.
 */
export function easingLine(e: EasingData, words: EasingWords = {}): string {
  if (e.state === 'too-early') {
    return `Too early to tell: day ${String(e.historyDays)} of ${String(EASING_MIN_DAYS)}.`
  }
  const unit = words.unit ?? ''
  // With a unit the average is a dose's: shown as doseAverage, compared below on the tenth.
  const fig = unit === '' ? perDay : doseAverage
  const parts: string[] = []
  const [gap, gapBefore] = [e.medianGapThisWeek, e.medianGapLastWeek]
  if (gap !== null) {
    const was = gapBefore === null ? '' : against(gap - gapBefore, duration(gapBefore))
    parts.push(`your usual gap is ${duration(gap)}${was}`)
  }
  const [avg, avgBefore] = [e.avgThisWeek, e.avgLastWeek]
  if (avg !== null) {
    // Compared to a tenth, as easing.ts compares them, whatever the figures show.
    const now = `${fig(avg)}${unit}`
    const was = avgBefore === null ? '' : fig(avgBefore)
    parts.push(
      avgBefore === null || perDay(avg) === perDay(avgBefore)
        ? `your daily average is ${avgBefore === null ? '' : 'steady at '}${now}`
        : `your daily average is ${avg < avgBefore ? 'down' : 'up'} to ${now} from ${was}`,
    )
  }
  const said =
    parts.length === 0 ? 'too few uses in the last two weeks to compare' : parts.join(', and ')
  return `${EASING_LABEL[e.state]}: ${said}.`
}

/**
 * The full summary, a fact a line: the line, both weeks, the longest gap, and an approved recovery
 * finding's claim, strength, source and range as it states them, with where the owner is on it.
 * The finding's text is quoted as it is; a door escapes it first if it must.
 */
export function easingSummary(e: EasingData, words: EasingWords = {}): string {
  const gap = (m: number | null) => (m === null ? 'too few uses' : duration(m))
  const unit = words.unit ?? ''
  const avg = (n: number | null) =>
    n === null ? 'too few days' : `${(unit === '' ? perDay : doseAverage)(n)}${unit}`
  const lines = [
    easingLine(e, words),
    `Usual gap: ${gap(e.medianGapThisWeek)} this week, ${gap(e.medianGapLastWeek)} last week.`,
    `Daily average: ${avg(e.avgThisWeek)} this week, ${avg(e.avgLastWeek)} last week.`,
    `Longest gap this week: ${e.longestGapThisWeek === null ? 'nothing logged' : duration(e.longestGapThisWeek)}.`,
  ]
  const r = e.recovery
  if (r !== null) {
    const from = r.fromMinutes === 0 ? 'up' : duration(r.fromMinutes)
    const at = words.sinceLast == null ? '' : `, ${duration(words.sinceLast)} since your last one`
    lines.push(
      '',
      `From the research: “${r.claim}”`,
      `${r.strength.charAt(0).toUpperCase()}${r.strength.slice(1)} evidence: ${r.source.title} (${String(r.source.year)})`,
      r.source.url,
      `Its range: ${from} to ${duration(r.toMinutes)} after the last use. You are ${r.where} this range${at}.`,
    )
  }
  return lines.join('\n')
}
