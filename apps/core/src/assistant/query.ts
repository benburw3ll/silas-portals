// Silas's questions over the shared timeline (#107, ADR-0086): four reads of core's own, beside
// assistant.rules. `assistant.timeline` lists what the timeline holds, or gives one metric's days;
// `assistant.trend`, `assistant.compare` and `assistant.correlate` work a pattern out with the stats
// module (stats/), with no AI. Silas only explains the numbers: each result carries n, the strength
// and a plain line that says "goes with", never "causes", and below a function's fixed minimum it
// says there is too little data. An event kind stands in as its count per day.
//
// Inputs are flat (a series is named by its catalog entry, `<portal>.<name>`) and checked in order
// of cost: the stretch and the names' shape first, the timeline only after.
//
// Consent (#112, ADR-0077): a timeline row's class is its catalog entry's, so these tools read a
// kind only where the owner lets that class reach the AI and the turn's door (`forPortal` with the
// entry's class, as the daily lines are read). A kind kept back is refused with the loop's own
// words, and the list leaves it out and counts it. A result is at most RESULT_CHARS whatever the
// stretch: a long one's days come as means over longer spans, never cut mid-number.
//
// Logs carry the tool, the portals, the metrics and n: never a value.
import {
  ActionError,
  defineAction,
  implement,
  MAX_NAME_LENGTH,
  TIMELINE_SUBJECT,
  type ActionImpl,
} from '@silas/sdk'
import { z } from 'zod'
import type { Consent } from '../consent/consent.ts'
import type { Logger } from '../log.ts'
import { toolName } from '../plugins/tools.ts'
import {
  COMPARE_MIN,
  CORRELATE_MIN,
  dayNumber,
  MAX_LAG,
  mean,
  round,
  StatsInputError,
  SUMMARY_MIN,
  TREND_MIN,
  type DayValue,
} from '../stats/basics.ts'
import { compare, type CompareResult, type Split } from '../stats/compare.ts'
import { correlate } from '../stats/correlate.ts'
import { plainLine } from '../stats/line.ts'
import { summary } from '../stats/summary.ts'
import { trend } from '../stats/trend.ts'
import type { Timeline, TimelineKind } from '../timeline/timeline.ts'
import { addDays, isDayKey } from '../time.ts'
import { classOffText } from './loop.ts'
import { COMPARE_ACTION, CORRELATE_ACTION, TIMELINE_ACTION, TREND_ACTION } from './prompt.ts'

/** The most characters a metric's days or a pattern's result take, whatever the stretch. */
export const RESULT_CHARS = 1500
/** The most characters the list of what the timeline holds takes: past it, pass a portal. */
export const LIST_CHARS = 4000
/** The longest stretch one call covers: two years. */
export const MAX_QUERY_DAYS = 731
/** The stretch a metric's days cover when a call names none. */
const DAYS_DEFAULT = 30
/** The stretch a trend, a comparison or a link covers when a call names none. */
const STATS_DEFAULT = 90
/** The most subject ids a result lists when it needs one. */
const MAX_SUBJECTS = 12
/** How many days one value covers, tried in turn until the days fit RESULT_CHARS. */
const PER_STEPS = [1, 7, 14, 30, 91] as const

/** What every answer of these tools asks of Silas (#107): the numbers, never more. */
const HONEST =
  'Answer pattern and cross-portal questions only from these results, never from memory: quote ' +
  'the n and the strength, say one thing goes with another and never that it causes it, and ' +
  'when tooLittleData is true say plainly there is too little data (n against needed) and give ' +
  'no finding.'

const STRENGTHS = ['none', 'weak', 'clear', 'strong'] as const

const range = {
  last: z
    .int()
    .min(1)
    .max(MAX_QUERY_DAYS)
    .optional()
    .describe('How many days back, today included: 90 for about three months'),
  from: z.string().max(10).optional().describe('The first day, YYYY-MM-DD, in place of last'),
  to: z.string().max(10).optional().describe('The last day, YYYY-MM-DD; today when left out'),
}

const LISTED = `as ${toolName(TIMELINE_ACTION)}'s list gives it`

/** A series' catalog entry: `<portal>.<name>`. */
const entryField = (what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .max(2 * MAX_NAME_LENGTH + 1)
    .describe(
      `${what}: a metric or event kind's full name, <portal>.<name> (whoop.sleep), ${LISTED}`,
    )

const subjectField = (of: string) =>
  z
    .string()
    .max(64)
    .optional()
    .describe(`One subject id for ${of}, only when a result asked for one (needsSubject)`)

const lagField = (what: string) =>
  z.int().min(0).max(MAX_LAG).optional().describe(`${what}; 0, the same day, by default`)

const SeriesOut = z.object({
  /** The catalog entry, `<portal>.<name>`. */
  metric: z.string(),
  subject: z.string().optional(),
  /** The metric's unit; `count` for an event kind, read as its count per day. */
  unit: z.string(),
  what: z.enum(['metric', 'events a day']),
})

const common = {
  from: z.string(),
  to: z.string(),
  n: z.int(),
  strength: z.enum(STRENGTHS),
  tooLittleData: z.boolean(),
  /** The stats module's fixed minimum, when there is too little data. */
  needed: z.int().optional(),
  /** One plain line: n, the strength, "goes with", or that there is too little data. */
  line: z.string(),
}

const SUBJECT_FIELDS = ['subject', 'aSubject', 'bSubject', 'eventSubject'] as const
type SubjectField = (typeof SUBJECT_FIELDS)[number]

/** A metric kept per subject, asked for with none: the ids to pick from, never names. */
const NeedsSubject = z.object({
  needsSubject: z.object({
    metric: z.string(),
    /** The input field to pass one of the ids in. */
    field: z.enum(SUBJECT_FIELDS),
    subjects: z.array(z.string()),
    more: z.boolean().optional(),
  }),
  line: z.string(),
})
type NeedsSubjectOut = z.output<typeof NeedsSubject>

const KindOut = z.object({
  /** The full name to pass as a metric. */
  metric: z.string(),
  type: z.enum(['metric', 'event']),
  unit: z.string(),
  about: z.string().optional(),
  /** Owner days with data, and the first and last; null when none yet. */
  days: z.int(),
  first: z.string().nullable(),
  last: z.string().nullable(),
})
type KindOutRow = z.output<typeof KindOut>

const Shown = z.object({
  mean: z.string().optional(),
  median: z.string().optional(),
  min: z.string().optional(),
  max: z.string().optional(),
})

const DaysOut = z.object({
  series: SeriesOut,
  ...common,
  /** Days per value: 1 for each day; more when a long stretch comes as means over spans. */
  per: z.int(),
  /** Oldest first; with `per` over 1, `day` starts the span and `value` is its mean. */
  values: z.array(z.object({ day: z.string(), value: z.number() })),
  mean: z.number().nullable(),
  median: z.number().nullable(),
  min: z.number().nullable(),
  max: z.number().nullable(),
  shown: Shown.optional(),
  /** Set when even the longest spans did not fit: the summary still covers every day. */
  cut: z.string().optional(),
})

export const timelineAction = defineAction({
  name: TIMELINE_ACTION,
  label: 'Read the timeline',
  description:
    "What the shared timeline holds across the owner's portals, and one metric's days. With no " +
    'metric: each metric and event kind the portals keep (its full name, unit, what it is, the ' +
    'days of data, the first and last), the names the trend, compare and correlate tools take; ' +
    '`portal` keeps the list to one portal, and `hidden` counts kinds the owner keeps from you. ' +
    "With a metric: its value per day (an event kind's count per day) over `last` days " +
    `(${String(DAYS_DEFAULT)} by default) or \`from\` to \`to\`, with n, mean, median, lowest and ` +
    'highest; a long stretch comes as means over `per` days. `shown` reads a tiny kg value in mg ' +
    `and an ms one in hours and minutes. ${HONEST}`,
  input: z.object({
    portal: z
      .string()
      .trim()
      .min(1)
      .max(MAX_NAME_LENGTH)
      .optional()
      .describe("With no metric, one portal's id to list only its kinds"),
    metric: entryField('The metric to read').optional(),
    subject: subjectField('the metric'),
    ...range,
  }),
  output: z.union([
    z.object({
      kinds: z.array(KindOut),
      /** Kinds whose class the owner keeps from here (#112): counted, never named. */
      hidden: z.int().optional(),
      /** Kinds that did not fit: pass a portal. */
      more: z.int().optional(),
    }),
    DaysOut,
    NeedsSubject,
  ]),
  automatable: false,
})

export const trendAction = defineAction({
  name: TREND_ACTION,
  label: 'Work out a trend',
  description:
    'Which way one metric moves over a stretch of days, and how fast in its unit per week, ' +
    'worked out by core with no AI: for "is my weight going down", "am I sleeping more lately". ' +
    `Over \`last\` days (${String(STATS_DEFAULT)} by default) or \`from\` to \`to\`. Gives n days, ` +
    `the direction (up, down, flat), the slope and its strength. ${HONEST}`,
  input: z.object({
    metric: entryField('The metric'),
    subject: subjectField('the metric'),
    ...range,
  }),
  output: z.union([
    z.object({
      series: SeriesOut,
      ...common,
      direction: z.enum(['up', 'down', 'flat']),
      slopePerWeek: z.number().nullable(),
      slopeShown: z.string().optional(),
      tau: z.number().nullable(),
    }),
    NeedsSubject,
  ]),
  automatable: false,
})

const GroupOut = z.object({
  label: z.string(),
  n: z.int(),
  mean: z.number().nullable(),
  median: z.number().nullable(),
  shown: z.string().optional(),
})

export const compareAction = defineAction({
  name: COMPARE_ACTION,
  label: 'Compare days',
  description:
    'One metric in two groups of days, worked out by core with no AI. by weekdays: weekdays ' +
    'against weekends. by windows: the stretch `last` (or `from` to `to`) against one as long ' +
    'from `bFrom`, by default the one just before it ("this month against last" is last 30). by ' +
    "event: days with `event` (an event kind, or a metric's days with a value), or `lag` days " +
    'after one, against the other days ("do I sleep worse on days I drink coffee", "the day ' +
    `after a hard workout"); the event may be another portal's. Over \`last\` days ` +
    `(${String(STATS_DEFAULT)} by default) or \`from\` to \`to\`. Gives each group's n, mean and ` +
    `median, the difference, its effect size and strength. ${HONEST}`,
  input: z.object({
    metric: entryField('The metric to compare'),
    subject: subjectField('the metric'),
    by: z.enum(['weekdays', 'windows', 'event']).describe('How the days split in two'),
    bFrom: z
      .string()
      .max(10)
      .optional()
      .describe('For windows: the first day of the stretch to set against, YYYY-MM-DD'),
    event: entryField('For event: whose days are set against the rest').optional(),
    eventSubject: subjectField('the event'),
    lag: lagField('For event: 1 to compare the day after one'),
    ...range,
  }),
  output: z.union([
    z.object({
      series: SeriesOut,
      event: SeriesOut.optional(),
      by: z.enum(['weekdays', 'windows', 'event']),
      ...common,
      a: GroupOut,
      b: GroupOut,
      direction: z.enum(['higher', 'lower', 'same']),
      meanDiff: z.number().nullable(),
      diffShown: z.string().optional(),
      medianDiff: z.number().nullable(),
      effectSize: z.number().nullable(),
    }),
    NeedsSubject,
  ]),
  automatable: false,
})

export const correlateAction = defineAction({
  name: CORRELATE_ACTION,
  label: 'Link two metrics',
  description:
    'Whether two metrics, of one portal or two, move together, worked out by core with no AI: b ' +
    `is taken \`lag\` days after a (0 to ${String(MAX_LAG)}). "After a good night's sleep, do I ` +
    'weigh less the next day" is a = the sleep metric, b = the weight one, lag 1. An event kind ' +
    `counts per day. Over \`last\` days (${String(STATS_DEFAULT)} by default) or \`from\` to ` +
    "`to`. Gives the paired days n, Spearman's rho, the direction and its strength. One lag per " +
    `question: never try them all and keep the best. ${HONEST}`,
  input: z.object({
    a: entryField('The first metric, the one that comes first in time'),
    aSubject: subjectField('a'),
    b: entryField('The second metric, taken lag days after a'),
    bSubject: subjectField('b'),
    lag: lagField('Days from a to b: 1 for "the next day"'),
    ...range,
  }),
  output: z.union([
    z.object({
      a: SeriesOut,
      b: SeriesOut,
      lag: z.int(),
      ...common,
      direction: z.enum(['together', 'opposite', 'none']),
      rho: z.number().nullable(),
    }),
    NeedsSubject,
  ]),
  automatable: false,
})

/** What the query tools read (#107): core's timeline, the owner's day and consent. */
export interface QueryTools {
  /** Core's reads across the portals' timeline rows, read at call time. */
  timeline: () => Pick<Timeline, 'kinds' | 'series' | 'eventCounts' | 'subjects'>
  /** The owner's day today, YYYY-MM-DD. */
  today: () => string
  /** The owner's consent by class (#112). Without it every class may go: tests only. */
  consent?: Pick<Consent, 'forPortal' | 'model' | 'refused'>
  log: Logger
}

interface Range {
  from: string
  to: string
}

const bad = (message: string) => new ActionError('bad_input', message, 400)

/** Days from `from` to `to`, both included. */
const span = (from: string, to: string): number => dayNumber(to) - dayNumber(from) + 1

/** One stretch's ends, checked and kept to today. */
function windowOf(w: Range, today: string): Range {
  if (!isDayKey(w.from) || !isDayKey(w.to)) throw bad('Days are written YYYY-MM-DD.')
  if (w.from > today) throw bad(`${w.from} hasn't come yet: today is ${today}.`)
  const to = w.to > today ? today : w.to
  if (w.from > to) throw bad('A stretch starts on or before its last day.')
  if (span(w.from, to) > MAX_QUERY_DAYS) {
    throw bad(`One call covers at most ${String(MAX_QUERY_DAYS)} days: ask for a shorter stretch.`)
  }
  return { from: w.from, to }
}

/** The stretch a call asks for: `last` days, or `from` to `to`, else the tool's default. */
function rangeOf(
  input: { last?: number | undefined; from?: string | undefined; to?: string | undefined },
  today: string,
  fallback: number,
): Range {
  if (input.last !== undefined && (input.from !== undefined || input.to !== undefined)) {
    throw bad('Pass `last`, or `from` and `to`: not both.')
  }
  if (input.from === undefined) {
    if (input.to !== undefined) throw bad('`to` needs `from`.')
    return { from: addDays(today, -((input.last ?? fallback) - 1)), to: today }
  }
  return windowOf({ from: input.from, to: input.to ?? today }, today)
}

/** At most `max` characters of what Silas asked for, for an error's words. */
const clip = (s: string, max = 64): string => (s.length <= max ? s : `${s.slice(0, max - 1)}…`)

const unknownMetric = (name: string) =>
  new ActionError(
    'unknown_metric',
    `No running portal keeps a metric or event kind "${clip(name)}" on the timeline. Name one ` +
      `as <portal>.<name>, as ${toolName(TIMELINE_ACTION)} with no metric lists them.`,
    404,
  )

/** A series' full name, `<portal>.<name>`, checked for its shape before anything is read. */
function entryOf(raw: string, portal?: string): string {
  const name = raw.includes('.') || portal === undefined ? raw : `${portal}.${raw}`
  const dot = name.indexOf('.')
  if (dot <= 0 || dot === name.length - 1) throw unknownMetric(raw)
  return name
}

/** A subject id as asked for, or '' for none. */
function subjectOf(raw: string | undefined): string {
  const asked = raw?.trim() ?? ''
  if (asked !== '' && !TIMELINE_SUBJECT.test(asked)) {
    throw bad('A subject is an id of letters, digits, "-" and "_", as a result listed it.')
  }
  return asked
}

/** The kind a full name points at, or an ActionError that lists nothing. */
function kindOf(kinds: readonly TimelineKind[], name: string): TimelineKind {
  const lower = name.toLowerCase()
  const kind =
    kinds.find((k) => k.entry === name) ?? kinds.find((k) => k.entry.toLowerCase() === lower)
  if (kind === undefined) throw unknownMetric(name)
  return kind
}

/** What a series is called in a plain line: its short name in words. */
const labelOf = (kind: TimelineKind): string => {
  const words = kind.name.replaceAll('_', ' ')
  return kind.type === 'event' ? `${words} count` : words
}

const unitOf = (kind: TimelineKind): string => (kind.type === 'metric' ? kind.unit : 'count')

const seriesOut = (kind: TimelineKind, subject: string): z.output<typeof SeriesOut> => ({
  metric: kind.entry,
  ...(subject === '' ? {} : { subject }),
  unit: unitOf(kind),
  what: kind.type === 'metric' ? 'metric' : 'events a day',
})

/** A minute or more of ms in hours and minutes; under a minute, in seconds. */
function duration(ms: number): string {
  const sign = ms < 0 ? '-' : ''
  const abs = Math.abs(ms)
  if (abs < 60_000) return `${sign}${String(round(abs / 1000))} s`
  let h = Math.floor(abs / 3_600_000)
  let min = Math.round((abs - h * 3_600_000) / 60_000)
  if (min === 60) {
    h++
    min = 0
  }
  return h === 0 ? `${sign}${String(min)} min` : `${sign}${String(h)} h ${String(min)} min`
}

/**
 * A number in a unit people read better (#107, display only): a kg value under 0.01 in mg, an ms
 * duration in hours and minutes. Undefined for every other: the raw number reads as it is.
 */
export function shown(unit: string, x: number | null): string | undefined {
  if (x === null) return undefined
  if (unit === 'kg' && x !== 0 && Math.abs(x) < 0.01) return `${String(round(x * 1e6))} mg`
  if (unit === 'ms') return duration(x)
  return undefined
}

const shownOf = (unit: string, values: Record<string, number | null>) => {
  const out = Object.fromEntries(
    Object.entries(values).flatMap(([k, v]) => {
      const s = shown(unit, v)
      return s === undefined ? [] : [[k, s]]
    }),
  )
  return Object.keys(out).length === 0 ? {} : { shown: out }
}

/** A stats input the module refuses, in Silas's words; anything else as it is. */
function worked<T>(work: () => T): T {
  try {
    return work()
  } catch (err) {
    if (err instanceof StatsInputError) throw bad(`${err.message}.`)
    throw err
  }
}

/** One series a call names: the kind, and its subject ('' for the portal's own rows). */
interface Picked {
  kind: TimelineKind
  subject: string
}

/** A series as asked for, its shape already checked. */
interface Asked {
  name: string
  subject: string
  field: SubjectField
}

/** Thinned to means over `per` days from `from`, oldest first; each day as it is with 1. */
function thinned(rows: readonly DayValue[], from: string, per: number) {
  if (per === 1) return rows.map((r) => ({ day: r.day, value: round(r.value) }))
  const start = dayNumber(from)
  const spans = new Map<number, number[]>()
  for (const r of rows) {
    const at = Math.floor((dayNumber(r.day) - start) / per)
    spans.set(at, [...(spans.get(at) ?? []), r.value])
  }
  return [...spans]
    .sort(([a], [b]) => a - b)
    .map(([at, values]) => ({ day: addDays(from, at * per), value: round(mean(values)) }))
}

const needsOf = (r: Picked | NeedsSubjectOut): r is NeedsSubjectOut => 'needsSubject' in r

export function queryTools(deps: QueryTools): ActionImpl[] {
  const log = deps.log.child({ component: 'query' })

  /** Refused with the loop's words when the owner keeps the kind's class from here (#112). */
  const gate = (kind: TimelineKind): void => {
    const consent = deps.consent
    if (consent === undefined) return
    const refusal = consent.forPortal(kind.portal, consent.model(), [kind.class])
    if (refusal === null) return
    consent.refused(refusal, { portal: kind.portal }, 'a timeline read was kept back')
    throw new ActionError('class_blocked', classOffText(refusal.to), 409)
  }
  const visible = (kind: TimelineKind): boolean => {
    const consent = deps.consent
    return (
      consent === undefined ||
      consent.forPortal(kind.portal, consent.model(), [kind.class]) === null
    )
  }

  /** The kinds behind the series a call names, each let through by consent. */
  const kindsFor = async (names: readonly string[]): Promise<TimelineKind[]> => {
    const kinds = await deps.timeline().kinds()
    const found = names.map((n) => kindOf(kinds, n))
    for (const k of found) gate(k)
    return found
  }

  /** The subject a series is read for, or the ids to pick from when it has several. */
  const pick = async (
    kind: TimelineKind,
    asked: Asked,
    at: Range,
  ): Promise<Picked | NeedsSubjectOut> => {
    if (asked.subject !== '') return { kind, subject: asked.subject }
    const subjects = await deps.timeline().subjects({
      portal: kind.portal,
      type: kind.type,
      name: kind.name,
      from: at.from,
      to: at.to,
      limit: MAX_SUBJECTS + 1,
    })
    // The portal's own rows when it has them; one subject alone is the one meant.
    if (subjects.length <= 1 || subjects.includes('')) {
      return { kind, subject: subjects.length === 1 ? (subjects[0] ?? '') : '' }
    }
    log.info({ portal: kind.portal, metric: kind.entry }, 'a timeline read needs a subject')
    return {
      needsSubject: {
        metric: kind.entry,
        field: asked.field,
        subjects: subjects.slice(0, MAX_SUBJECTS),
        ...(subjects.length > MAX_SUBJECTS ? { more: true } : {}),
      },
      line:
        `${kind.entry} is kept per subject: call again with ${asked.field}, one of ` +
        'needsSubject.subjects.',
    }
  }

  /** A metric's value per day, or an event kind's count per day (0 on a day with none). */
  const seriesOf = async (p: Picked, from: string, to: string): Promise<DayValue[]> => {
    const { kind, subject } = p
    const tl = deps.timeline()
    if (kind.type === 'metric') {
      const points = await tl.series({ portal: kind.portal, metric: kind.name, subject, from, to })
      return points.map((r) => ({ day: r.day, value: r.value }))
    }
    if (kind.first === null) return []
    const counts = await tl.eventCounts({ portal: kind.portal, kind: kind.name, subject, from, to })
    const byDay = new Map(counts.map((c) => [c.day, c.value]))
    // From the kind's first row: a day before the portal kept any is no day without one.
    const today = deps.today()
    const end = to < today ? to : today
    const out: DayValue[] = []
    for (let d = kind.first > from ? kind.first : from; d <= end; d = addDays(d, 1)) {
      out.push({ day: d, value: byDay.get(d) ?? 0 })
    }
    return out
  }

  const listed = async (portal: string | undefined) => {
    const kinds = await deps.timeline().kinds()
    const p = portal?.trim().toLowerCase()
    const mine = p === undefined ? kinds : kinds.filter((k) => k.portal.toLowerCase() === p)
    if (p !== undefined && mine.length === 0) {
      throw new ActionError(
        'unknown_metric',
        `No running portal "${clip(portal ?? '')}" keeps metrics on the timeline. Call ` +
          `${toolName(TIMELINE_ACTION)} with no portal for what it holds.`,
        404,
      )
    }
    const seen = mine.filter(visible)
    const hidden = mine.length - seen.length
    // Kinds with data first, so a list too long loses the empty ones.
    const items: KindOutRow[] = [...seen]
      .sort((a, b) => Number(b.days > 0) - Number(a.days > 0))
      .map((k) => ({
        metric: k.entry,
        type: k.type,
        unit: k.unit,
        about: k.about,
        days: k.days,
        first: k.first,
        last: k.last,
      }))
    const size = (xs: readonly object[]) => JSON.stringify(xs).length
    // Too long: the about lines go first, then the last kinds, counted in `more`.
    const brief = (k: KindOutRow): KindOutRow => ({
      metric: k.metric,
      type: k.type,
      unit: k.unit,
      days: k.days,
      first: k.first,
      last: k.last,
    })
    let kept = items
    if (size(kept) > LIST_CHARS) kept = items.map(brief)
    while (kept.length > 0 && size(kept) > LIST_CHARS) kept = kept.slice(0, -1)
    const more = items.length - kept.length
    const portals = new Set(kept.map((k) => k.metric.slice(0, k.metric.indexOf('.')))).size
    log.info({ tool: TIMELINE_ACTION, portals, kinds: kept.length, hidden }, 'listed the timeline')
    return { kinds: kept, ...(hidden > 0 ? { hidden } : {}), ...(more > 0 ? { more } : {}) }
  }

  const list = implement(timelineAction, async (input) => {
    if (input.metric === undefined) return await listed(input.portal)
    const at = rangeOf(input, deps.today(), DAYS_DEFAULT)
    const asked: Asked = {
      name: entryOf(input.metric, input.portal),
      subject: subjectOf(input.subject),
      field: 'subject',
    }
    const [kind] = await kindsFor([asked.name])
    if (kind === undefined) throw unknownMetric(asked.name)
    const picked = await pick(kind, asked, at)
    if (needsOf(picked)) return picked
    const rows = await seriesOf(picked, at.from, at.to)
    const s = worked(() => summary(rows))
    const base = {
      series: seriesOut(kind, picked.subject),
      from: at.from,
      to: at.to,
      n: s.n,
      strength: s.strength,
      tooLittleData: s.tooLittleData,
      ...(s.tooLittleData ? { needed: SUMMARY_MIN } : {}),
      mean: s.mean,
      median: s.median,
      min: s.min,
      max: s.max,
      ...shownOf(unitOf(kind), { mean: s.mean, median: s.median, min: s.min, max: s.max }),
      line: plainLine(s, { a: labelOf(kind) }),
    }
    log.info(
      { tool: TIMELINE_ACTION, portals: [kind.portal], metrics: [kind.entry], n: s.n },
      'read a metric’s days',
    )
    for (const per of PER_STEPS) {
      const out = { ...base, per, values: thinned(rows, at.from, per) }
      if (JSON.stringify(out).length <= RESULT_CHARS) return out
    }
    return {
      ...base,
      per: PER_STEPS[PER_STEPS.length - 1] ?? 1,
      values: [],
      cut: 'Too many days to list here: the summary covers them all. Ask for a shorter stretch.',
    }
  })

  const trendTool = implement(trendAction, async (input) => {
    const at = rangeOf(input, deps.today(), STATS_DEFAULT)
    const asked: Asked = {
      name: entryOf(input.metric),
      subject: subjectOf(input.subject),
      field: 'subject',
    }
    const [kind] = await kindsFor([asked.name])
    if (kind === undefined) throw unknownMetric(asked.name)
    const picked = await pick(kind, asked, at)
    if (needsOf(picked)) return picked
    const rows = await seriesOf(picked, at.from, at.to)
    const t = worked(() => trend(rows))
    const slope = shown(unitOf(kind), t.slopePerWeek)
    log.info(
      { tool: TREND_ACTION, portals: [kind.portal], metrics: [kind.entry], n: t.n },
      'worked out a trend',
    )
    return {
      series: seriesOut(kind, picked.subject),
      from: at.from,
      to: at.to,
      n: t.n,
      strength: t.strength,
      tooLittleData: t.tooLittleData,
      ...(t.tooLittleData ? { needed: TREND_MIN } : {}),
      direction: t.direction,
      slopePerWeek: t.slopePerWeek,
      ...(slope === undefined ? {} : { slopeShown: `${slope} a week` }),
      tau: t.tau,
      line: plainLine(t, { a: labelOf(kind) }),
    }
  })

  const compareTool = implement(compareAction, async (input) => {
    const today = deps.today()
    const a = rangeOf(input, today, STATS_DEFAULT)
    if (input.by !== 'windows' && input.bFrom !== undefined)
      throw bad('`bFrom` goes with by windows.')
    if (input.by !== 'event' && (input.event !== undefined || input.lag !== undefined)) {
      throw bad('`event` and `lag` go with by event.')
    }
    // by windows: a is the stretch asked for; b as long, from bFrom or just before a.
    let at = a
    let b: Range | null = null
    if (input.by === 'windows') {
      const len = span(a.from, a.to)
      const bFrom = input.bFrom ?? addDays(a.from, -len)
      b = windowOf({ from: bFrom, to: addDays(bFrom, len - 1) }, today)
      at = { from: a.from < b.from ? a.from : b.from, to: a.to > b.to ? a.to : b.to }
      if (span(at.from, at.to) > MAX_QUERY_DAYS) {
        throw bad(`The two stretches span more than ${String(MAX_QUERY_DAYS)} days.`)
      }
    }
    const asked: Asked = {
      name: entryOf(input.metric),
      subject: subjectOf(input.subject),
      field: 'subject',
    }
    let eventAsked: Asked | null = null
    if (input.by === 'event') {
      if (input.event === undefined) throw bad('by event needs the event.')
      eventAsked = {
        name: entryOf(input.event),
        subject: subjectOf(input.eventSubject),
        field: 'eventSubject',
      }
    }
    const [kind, eventKind] = await kindsFor(
      eventAsked === null ? [asked.name] : [asked.name, eventAsked.name],
    )
    if (kind === undefined) throw unknownMetric(asked.name)
    const picked = await pick(kind, asked, at)
    if (needsOf(picked)) return picked
    let event: Picked | null = null
    if (eventAsked !== null && eventKind !== undefined) {
      const e = await pick(eventKind, eventAsked, at)
      if (needsOf(e)) return e
      event = e
    }
    const rows = await seriesOf(picked, at.from, at.to)
    let how: Split
    if (b !== null) how = { by: 'windows', a, b }
    else if (event === null) how = { by: 'weekdays' }
    else {
      const lag = input.lag ?? 0
      // Read from `lag` days before the stretch: an event then leads to a day inside it.
      const days = (await seriesOf(event, addDays(at.from, -lag), at.to))
        .filter((r) => r.value > 0)
        .map((r) => addDays(r.day, lag))
      const what = labelOf(event.kind).replace(/ count$/, '')
      const label =
        lag === 0
          ? `days with ${what}`
          : `${lag === 1 ? 'the day' : `${String(lag)} days`} after ${what}`
      how = { by: 'days', days, label }
    }
    const c: CompareResult = worked(() => compare(rows, how))
    const unit = unitOf(kind)
    const group = (g: CompareResult['a']) => {
      const s = shown(unit, g.mean)
      return { ...g, ...(s === undefined ? {} : { shown: s }) }
    }
    const diff = shown(unit, c.meanDiff)
    log.info(
      {
        tool: COMPARE_ACTION,
        by: input.by,
        portals: [...new Set([kind.portal, ...(event === null ? [] : [event.kind.portal])])],
        metrics: [kind.entry, ...(event === null ? [] : [event.kind.entry])],
        n: c.n,
      },
      'compared days',
    )
    return {
      series: seriesOut(kind, picked.subject),
      ...(event === null ? {} : { event: seriesOut(event.kind, event.subject) }),
      by: input.by,
      from: at.from,
      to: at.to,
      n: c.n,
      strength: c.strength,
      tooLittleData: c.tooLittleData,
      ...(c.tooLittleData ? { needed: COMPARE_MIN } : {}),
      a: group(c.a),
      b: group(c.b),
      direction: c.direction,
      meanDiff: c.meanDiff,
      ...(diff === undefined ? {} : { diffShown: diff }),
      medianDiff: c.medianDiff,
      effectSize: c.effectSize,
      line: plainLine(c, { a: labelOf(kind) }),
    }
  })

  const correlateTool = implement(correlateAction, async (input) => {
    const today = deps.today()
    const at = rangeOf(input, today, STATS_DEFAULT)
    const lag = input.lag ?? 0
    const askedA: Asked = {
      name: entryOf(input.a),
      subject: subjectOf(input.aSubject),
      field: 'aSubject',
    }
    const askedB: Asked = {
      name: entryOf(input.b),
      subject: subjectOf(input.bSubject),
      field: 'bSubject',
    }
    const [kindA, kindB] = await kindsFor([askedA.name, askedB.name])
    if (kindA === undefined || kindB === undefined) throw unknownMetric(askedA.name)
    const a = await pick(kindA, askedA, at)
    if (needsOf(a)) return a
    // b's days run `lag` days past a's, never past today.
    const bEnd = addDays(at.to, lag) > today ? today : addDays(at.to, lag)
    const b = await pick(kindB, askedB, { from: at.from, to: bEnd })
    if (needsOf(b)) return b
    const [as, bs] = await Promise.all([
      seriesOf(a, at.from, at.to),
      seriesOf(b, addDays(at.from, lag), bEnd),
    ])
    const r = worked(() => correlate(as, bs, lag))
    let [na, nb] = [labelOf(kindA), labelOf(kindB)]
    if (na === nb) [na, nb] = [`${kindA.portal} ${na}`, `${kindB.portal} ${nb}`]
    log.info(
      {
        tool: CORRELATE_ACTION,
        lag,
        portals: [...new Set([kindA.portal, kindB.portal])],
        metrics: [kindA.entry, kindB.entry],
        n: r.n,
      },
      'worked out a link',
    )
    return {
      a: seriesOut(kindA, a.subject),
      b: seriesOut(kindB, b.subject),
      lag,
      from: at.from,
      to: at.to,
      n: r.n,
      strength: r.strength,
      tooLittleData: r.tooLittleData,
      ...(r.tooLittleData ? { needed: CORRELATE_MIN } : {}),
      direction: r.direction,
      rho: r.rho,
      line: plainLine(r, { a: na, b: nb }),
    }
  })

  return [list, trendTool, compareTool, correlateTool]
}
