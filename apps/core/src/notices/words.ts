// A notice in plain words (ADR-0095): one sentence the owner can read as it is, the evidence behind
// it for Silas's one call, and the words of its fix. Pure, and the same for every door. It says what
// goes with what, never what causes it, and only numbers the notice holds. The names come from the
// portals when it is read (service.ts), so none is stored.
import type { DataNotice, DataUnit } from '@silas/sdk'
import { z } from 'zod'
import { HISTORY_DAYS, REMINDER_DAYS, type Facts, type Ref } from './find.ts'

/** A daily series as the owner knows it. */
export interface Named {
  /** "sleep", or a subject's: "Zorb gum uses". */
  label: string
  unit: DataUnit
  notice: DataNotice
}

/** What the words need of the portals; null when it can't be named any more. */
export interface Names {
  series: (ref: Ref) => Named | null
  /** A portal's goal, by its description. */
  goal: (portal: string, want: string) => string | null
  /** A reminder's title and its portal's name. */
  nudge: (name: string) => { title: string; portal: string } | null
  portal: (id: string) => string
}

/** A change that would help, which the owner makes with one press (#305). */
export const Fix = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('reminder'),
    portal: z.string(),
    nudge: z.string(),
    name: z.string(),
    label: z.string(),
    title: z.string(),
  }),
  z.object({
    kind: z.literal('goal'),
    portal: z.string(),
    want: z.string(),
    was: z.string(),
    to: z.string(),
    goal: z.string(),
    label: z.string(),
    title: z.string(),
  }),
])
export type Fix = z.output<typeof Fix>

export interface Worded {
  /** One or two plain sentences. */
  text: string
  /** The numbers behind it, for the one call that writes the report. */
  evidence: string
  fix: Fix | null
}

const tidy = (v: number): string => String(Number(v.toFixed(1)))

/** "7 h 5 min", "45 min". */
export function duration(minutes: number): string {
  const all = Math.round(minutes)
  const [h, m] = [Math.floor(all / 60), all % 60]
  if (h === 0) return `${String(m)} min`
  return m === 0 ? `${String(h)} h` : `${String(h)} h ${String(m)} min`
}

/** A value of a series in its own unit: "64%", "7 h 5 min", "3.2". */
export function valueWords(v: number, of: Named): string {
  if (of.notice.flag === true) return `${String(Math.round(v * 100))}% of days`
  if (of.notice.of !== undefined || of.unit === 'percent') return `${String(Math.round(v))}%`
  if (of.unit === 'ms') return duration(v / 60_000)
  if (of.unit === 'kg' || of.unit === 'cm') return `${tidy(v)} ${of.unit}`
  return tidy(v)
}

/**
 * What a link is worth a try for, or '' when it says nothing the owner would want: only the way its
 * lever is already better for them, and only when that goes with a better outcome.
 */
function worthATry(lever: Named, outcome: Named, high: number, low: number): string {
  const { better, flag, label: of } = { ...lever.notice, label: lever.label }
  if (better === undefined || outcome.notice.better === undefined) return ''
  const moreIsBetter = high > low === (outcome.notice.better === 'higher')
  if (moreIsBetter !== (better === 'higher')) return ''
  if (flag === true) return moreIsBetter ? '' : ` Worth a try: a week without ${of}.`
  const less = lever.unit === 'count' ? 'fewer' : 'less'
  return ` Worth a try: a few days this week with ${moreIsBetter ? 'more' : less} ${of}.`
}

const times = (n: number): string => (n === 0 ? 'never' : n === 1 ? 'once' : `${String(n)} times`)
const usually = (days: number): string =>
  days <= 1 ? 'nearly every day' : `about every ${tidy(days)} days`
const way = (good: boolean): string => `It went the ${good ? 'better' : 'worse'} way.`
const portalOf = (nudge: string): string => nudge.slice(0, nudge.indexOf('.'))

/** Whole days from `from` to `to`. */
const daysBetween = (from: string, to: string): number =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)

/** A notice's words on owner day `today`; null when something in it has no name any more. */
export function wordsOf(facts: Facts, names: Names, today: string): Worded | null {
  switch (facts.kind) {
    case 'link': {
      const [lever, outcome] = [names.series(facts.lever), names.series(facts.outcome)]
      if (lever === null || outcome === null) return null
      const [high, low] = [
        valueWords(facts.high.mean, outcome),
        valueWords(facts.low.mean, outcome),
      ]
      // Two averages that read the same are no news, whatever the rho.
      if (high === low) return null
      const flag = lever.notice.flag === true
      const on = facts.lag === 1 ? 'On mornings after' : flag ? 'On' : 'On days with'
      const when = flag ? `${on} your ${lever.label}` : `${on} more ${lever.label} than usual`
      return {
        text:
          `${when}, your ${outcome.label} averaged ${high}, against ${low} on the others.` +
          worthATry(lever, outcome, facts.high.mean, facts.low.mean),
        evidence:
          `${String(facts.n)} days compared, from the last ${String(HISTORY_DAYS / 7)} weeks: ` +
          `${String(facts.high.n)} with more, ${String(facts.low.n)} without. It holds in both ` +
          'halves of them, with drift and weekends taken out.',
        fix: null,
      }
    }
    case 'change': {
      const of = names.series(facts.metric)
      if (of === null) return null
      const [week, before] = [valueWords(facts.week.mean, of), valueWords(facts.before.mean, of)]
      if (week === before) return null
      const did = of.notice.flag === true ? `You had ${of.label} on` : `Your ${of.label} averaged`
      return {
        text: `${did} ${week} this week, against ${before} in the four weeks before.`,
        evidence:
          `${String(facts.week.n)} days this week, ${String(facts.before.n)} before. A bigger ` +
          `swing than any earlier week here. ${way(facts.good)}`,
        fix: null,
      }
    }
    case 'weekday': {
      const of = names.series(facts.metric)
      if (of === null) return null
      const [on, off] = [valueWords(facts.weekends.mean, of), valueWords(facts.weekdays.mean, of)]
      if (on === off) return null
      const did = of.notice.flag === true ? `You had ${of.label} on` : `Your ${of.label} averaged`
      return {
        text: `${did} ${on} on weekends and ${off} on weekdays, over ${String(facts.weeks)} weeks.`,
        evidence:
          `${String(facts.weekends.n)} weekend days and ${String(facts.weekdays.n)} weekdays, ` +
          'each week held against itself.',
        fix: null,
      }
    }
    case 'goal': {
      const goal = names.goal(facts.portal, facts.want)
      if (goal === null) return null
      const { now, before } = facts
      return {
        text:
          `“${goal}” (${names.portal(facts.portal)}) was met on ${String(now.met)} of the last ` +
          `${String(now.n)} days, against ${String(before.met)} of the ${String(before.n)} before.`,
        evidence: way(facts.good),
        fix: null,
      }
    }
    case 'rhythm': {
      const of = names.series(facts.of)
      if (of === null) return null
      const since = String(daysBetween(facts.last, today))
      return {
        text: `No ${of.label} for ${since} days. Before that there was one ${usually(facts.every)}.`,
        evidence: `${String(facts.times)} of them so far, the last on ${facts.last}.`,
        fix: null,
      }
    }
    case 'reminder-ignored': {
      const n = names.nudge(facts.nudge)
      if (n === null) return null
      return {
        text:
          `The “${n.title}” reminder (${n.portal}) went out ${times(facts.sent)} in the last ` +
          `${String(REMINDER_DAYS / 7)} weeks, and you acted on it ${times(facts.acted)}.`,
        evidence: 'A reminder that is nearly always skipped makes the others easier to skip.',
        fix: {
          kind: 'reminder',
          portal: portalOf(facts.nudge),
          nudge: facts.nudge,
          name: n.title,
          label: 'Switch it off',
          title: `Switch the “${n.title}” reminder off`,
        },
      }
    }
    case 'reminder-late': {
      const n = names.nudge(facts.nudge)
      const portal = portalOf(facts.nudge)
      const goal = names.goal(portal, facts.want)
      if (n === null || goal === null) return null
      return {
        text:
          `You usually act on the “${n.title}” reminder (${n.portal}) around ${facts.to}, ` +
          `${duration(facts.minutes)} after it goes out at ${facts.was}.`,
        evidence:
          `It went out ${times(facts.sent)} in the last ${String(REMINDER_DAYS / 7)} weeks and ` +
          `was acted on ${times(facts.acted)}. Until then it stays open, with its light if it has one.`,
        fix: {
          kind: 'goal',
          portal,
          want: facts.want,
          was: facts.was,
          to: facts.to,
          goal,
          label: `Move it to ${facts.to}`,
          title: `Move “${n.title}” from ${facts.was} to ${facts.to}`,
        },
      }
    }
  }
}

/** The kinds as the owner reads them, for a kind that rests. */
export const KIND_NAMES: Readonly<Record<Facts['kind'], string>> = {
  'reminder-ignored': 'Reminders you skip',
  'reminder-late': 'Reminders you act on late',
  link: 'Things that go together',
  rhythm: 'Habits that stopped',
  goal: 'Goals met more or less',
  weekday: 'Weekends against weekdays',
  change: 'A week unlike the others',
}
