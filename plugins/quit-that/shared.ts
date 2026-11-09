// Pure helpers shared by the server (Telegram replies) and the widget, so both say the same
// thing the same way. No Node, no server code: the widget imports this file.
import type { z } from 'zod'
import type { Benefit, Pacing, Status, Verdict } from './contract.ts'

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

/** Today against the plan: "4 of 5 today · drops to 4 on Mon, Nov 10" (the total, in amount mode). */
export function limitLine(s: StatusData): string {
  const { plan } = s
  const unit = unitOf(s)
  if (plan.phase === 'measuring') {
    const starts = plan.nextStepOn === null ? '' : ` · plan starts ${shortDay(plan.nextStepOn)}`
    return `${perDay(s.total)}${unit} today · measuring, day ${String(plan.measuringDay ?? 1)} of 7${starts}`
  }
  const today = `${perDay(s.total)} of ${String(plan.limit ?? 0)}${unit} today`
  if (plan.phase === 'goal') return `${today} · at your goal`
  const next =
    plan.nextStepOn === null || plan.nextLimit === null
      ? ''
      : ` · drops to ${String(plan.nextLimit)} on ${shortDay(plan.nextStepOn)}`
  return `${today}${next}${plan.held ? ' (last step held)' : ''}`
}

/** "Last: 1:12 PM (2h 31m ago) · usually 2h 05m apart". */
export function lastLine(s: StatusData, timeZone: string, now?: Date): string {
  if (s.lastAt === null) return 'Nothing logged yet'
  const ago = now === undefined ? (s.minutesSinceLast ?? 0) : (minutesSince(s.lastAt, now) ?? 0)
  const usual = s.usualGapMinutes === null ? '' : ` · usually ${duration(s.usualGapMinutes)} apart`
  return `Last: ${clock(s.lastAt, timeZone)} (${duration(ago)} ago)${usual}`
}

const PACING_EMOJI: Record<z.output<typeof Pacing>['state'], string> = {
  ahead: '⏳',
  'on-pace': '🎯',
  'past-limit': '📈',
}

/** The pacing line both doors show: "⏳ Wait 3h to stay on pace: 4 left today across 14h of your day." */
export const pacingLine = (p: z.output<typeof Pacing>): string =>
  `${PACING_EMOJI[p.state]} ${p.reason}`
