// The data catalog (#106, ADR-0020 rule 8): each portal describes the data it keeps once, in its
// portal master's `knows.data`, so Silas, the doors and MCP never read a table's schema to learn
// what it holds. An entry's class decides where the data may go (#112). Data only: no Node, so
// widgets and the hub read it too. Not the automation catalog (`GET /v1/catalog`) and not
// `knows.catalog`, the prose lines Silas reads in its prompt.
import { MAX_NAME_LENGTH, QUALIFIED_NAME } from './names.ts'

/**
 * The sensitivity classes, least to most sensitive (ADR-0020 rule 8, ADR-0036 decision 2):
 * - `general`: anything not named below, such as lights, usage counts and layout;
 * - `activity`: where the owner is and what the owner is doing;
 * - `health`: body, sleep, food, mood, habits and the journal;
 * - `finance`: the owner's money: accounts, balances and transactions;
 * - `media`: a table whose rows are photos, clips or audio (it holds the blob ids or the file);
 * - `secret`: keys, tokens and passwords, only in core's `secrets` table, never a plugin's.
 */
export const DATA_CLASSES = ['general', 'activity', 'health', 'finance', 'media', 'secret'] as const
export type DataClass = (typeof DATA_CLASSES)[number]

/** A table of the portal's, or a timeline metric or event kind (#105, timeline.ts). */
export const DATA_KINDS = ['table', 'metric', 'event'] as const
export type DataKind = (typeof DATA_KINDS)[number]

/** How often the data comes: a row per owner day, one per moment, or the latest value only. */
export const DATA_GRANULARITIES = ['day', 'moment', 'latest'] as const
export type DataGranularity = (typeof DATA_GRANULARITIES)[number]

/**
 * The standard units of stored values (ADR-0020 rule 6), one per kind of quantity:
 * - `kg`, `cm`, `celsius` and `ms` (any duration, a night's sleep too);
 * - `percent`, from 0 to 100; `count`, a whole number of things;
 * - `score`: a number on its source's own scale, such as a strain score (ADR-0086);
 * - `minor`: money in whole minor units (cents), with its currency code beside it;
 * - `millionths`: money finer than a cent, in whole millionths of the currency.
 */
export const DATA_UNITS = [
  'kg',
  'cm',
  'celsius',
  'ms',
  'percent',
  'count',
  'score',
  'minor',
  'millionths',
] as const
export type DataUnit = (typeof DATA_UNITS)[number]

/** The longest `about` line: the master's one-line limit (MAX_MASTER_TEXT_CHARS). */
export const MAX_DATA_ABOUT_CHARS = 120

/** The longest `notice.label`: a few of the owner's words. */
export const MAX_NOTICE_LABEL_CHARS = 40

/**
 * What Silas may notice about a daily metric, or a moment, by himself (ADR-0095). An entry without
 * it is never looked at: the portal says which of its numbers are worth the owner's time.
 */
export interface DataNotice {
  /** The owner's words for it, lowercase, to follow "your" or a subject's name: "sleep". */
  label: string
  /**
   * `lever`: something the owner does; `outcome`: something that follows; `both`. Core holds
   * another portal's levers against it. Left out, it is in no link.
   */
  role?: 'lever' | 'outcome' | 'both'
  /**
   * When in its owner day the value is settled: `morning` (a night's sleep, a recovery score) or
   * `day` (the default). A day's lever goes with the next morning's outcome, never the one before.
   */
  part?: 'morning' | 'day'
  /** Which way is better; left out when neither is, and then no change in it is ever told. */
  better?: 'higher' | 'lower'
  /** This metric is a share of another daily metric of the portal's: "meal.items_due". */
  of?: string
  /** The value is 1 or 0: whether it was so that day. */
  flag?: true
  /** The owner does it on a steady rhythm, so a long gap is worth a word. */
  rhythm?: true
}

/** One kind of data a portal keeps, in its master's `knows.data`. */
export interface DataEntry {
  /** A table (`<id>_…`, as its migrations leave it), or a metric or event kind (`<id>.<name>`). */
  name: string
  kind: DataKind
  /** One plain line on what it is, such as "Weigh-ins, one per day". */
  about: string
  /** The unit of a metric's or an event's value (needed there); optional for a table. */
  unit?: DataUnit
  granularity: DataGranularity
  class: DataClass
  /**
   * The plugin's own actions whose result carries this data, so #112 can tell what a tool result
   * holds. Every tool (`tool: true`) is named by some entry; an action that returns only general
   * state, such as a switch reading back its room, names a general entry. May be empty.
   */
  readBy: readonly string[]
  /** What Silas may notice about it by himself (ADR-0095): a metric's or an event's only. */
  notice?: DataNotice
}

const rank = (c: DataClass): number => DATA_CLASSES.indexOf(c)

/** The most sensitive class among `entries` (DATA_CLASSES' order); null when there are none. */
export function mostSensitiveClass(
  entries: readonly { readonly class: DataClass }[],
): DataClass | null {
  let most: DataClass | null = null
  for (const { class: c } of entries) if (most === null || rank(c) > rank(most)) most = c
  return most
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value)

/** A table name a plugin may own: its id with "_" for "-", then "_" and a lowercase name. */
const isOwnTable = (id: string, name: string): boolean =>
  name.startsWith(`${id.replaceAll('-', '_')}_`) && /^[a-z][a-z0-9_]*$/.test(name)

/** A metric or event kind's name: "<id>.<name>", as actions and events are named. */
const isOwnTimelineName = (id: string, name: string): boolean =>
  name.startsWith(`${id}.`) && QUALIFIED_NAME.test(name) && name.length <= MAX_NAME_LENGTH

/** Problems with an entry's `notice` (ADR-0095), each as the end of "entry … ". */
function noticeProblems(e: Partial<DataEntry>, entries: readonly Partial<DataEntry>[]): string[] {
  const n: unknown = e.notice
  if (n === undefined) return []
  if (typeof n !== 'object' || n === null) return ['has a "notice" that is not an object']
  const { label, role, part, better, of, flag, rhythm } = n as Partial<DataNotice>
  const out: string[] = []
  if (e.kind === 'table') out.push('is a table: only a metric or an event has a "notice"')
  if (
    typeof label !== 'string' ||
    label.trim() === '' ||
    label.length > MAX_NOTICE_LABEL_CHARS ||
    /[\r\n\d]/.test(label)
  ) {
    out.push(
      `needs a "notice.label" of one line with no digits, ${String(MAX_NOTICE_LABEL_CHARS)} characters at most`,
    )
  }
  if (role !== undefined && !isOneOf(['lever', 'outcome', 'both'] as const, role)) {
    out.push('has a "notice.role" that is not lever, outcome or both')
  }
  if (part !== undefined && !isOneOf(['morning', 'day'] as const, part)) {
    out.push('has a "notice.part" that is not morning or day')
  }
  if (better !== undefined && !isOneOf(['higher', 'lower'] as const, better)) {
    out.push('has a "notice.better" that is not higher or lower')
  }
  const daily = e.kind === 'metric' && e.granularity === 'day'
  if ([role, better, of, flag].some((v) => v !== undefined) && !daily) {
    out.push('has a "notice" with a role, better, of or flag, which only a daily metric can have')
  }
  if (of !== undefined) {
    const whole = entries.find((o) => o.name === of)
    if (of === e.name || whole?.kind !== 'metric' || whole.granularity !== 'day') {
      out.push(`is a share ("notice.of") of "${String(of)}", not another of its daily metrics`)
    }
  }
  if (role === undefined && better === undefined && rhythm !== true) {
    out.push('has a "notice" that says nothing: give it a role, better or rhythm')
  }
  return out
}

/**
 * Problems with a plugin's `knows.data`, for masterProblems() (core's startup check and
 * `pnpm check`): each entry's name, kind, about line, unit, granularity and class; no `secret`
 * (keys live only in core's `secrets` table); one entry per name; `readBy` names only the plugin's
 * own actions; `notice` fits (ADR-0095). Whether every table and tool has an entry is `pnpm check`'s (check-plugins.ts).
 */
export function dataEntryProblems(
  id: string,
  entries: readonly DataEntry[],
  actions: readonly string[],
): string[] {
  const problems: string[] = []
  const at = (name: unknown, problem: string) =>
    problems.push(`master "knows.data" entry "${String(name)}" ${problem}`)
  const seen = new Set<string>()
  for (const e of entries as readonly Partial<DataEntry>[]) {
    const name = e.name
    if (!isOneOf(DATA_KINDS, e.kind)) {
      at(name, `has the kind "${String(e.kind)}"; use ${DATA_KINDS.join(', ')}`)
    } else if (typeof name !== 'string') {
      at(name, 'needs a name')
    } else if (e.kind === 'table' && !isOwnTable(id, name)) {
      at(name, `must name one of its tables, which start with "${id.replaceAll('-', '_')}_"`)
    } else if (e.kind !== 'table' && !isOwnTimelineName(id, name)) {
      at(name, `must be named "${id}.<name>", as a ${e.kind}`)
    }
    if (typeof name === 'string') {
      if (seen.has(name)) at(name, 'is listed twice; give each name one entry')
      seen.add(name)
    }
    const about = e.about
    if (
      typeof about !== 'string' ||
      about.trim() === '' ||
      about.length > MAX_DATA_ABOUT_CHARS ||
      /[\r\n]/.test(about)
    ) {
      at(name, `needs "about" of one line, ${String(MAX_DATA_ABOUT_CHARS)} characters at most`)
    }
    if (e.unit !== undefined && !isOneOf(DATA_UNITS, e.unit)) {
      at(name, `has the unit "${String(e.unit)}"; use ${DATA_UNITS.join(', ')}`)
    } else if (e.unit === undefined && (e.kind === 'metric' || e.kind === 'event')) {
      at(name, `needs a unit, as a ${e.kind}: one of ${DATA_UNITS.join(', ')}`)
    }
    if (!isOneOf(DATA_GRANULARITIES, e.granularity)) {
      at(
        name,
        `has the granularity "${String(e.granularity)}"; use ${DATA_GRANULARITIES.join(', ')}`,
      )
    }
    if (e.class === 'secret') {
      at(name, 'is secret; a plugin keeps keys only in ctx.secrets, never in its own data')
    } else if (!isOneOf(DATA_CLASSES, e.class)) {
      at(name, `has the class "${String(e.class)}"; use ${DATA_CLASSES.slice(0, -1).join(', ')}`)
    }
    for (const problem of noticeProblems(e, entries)) at(name, problem)
    if (!Array.isArray(e.readBy)) {
      at(name, 'needs "readBy", the actions that return it (an empty list when none do)')
      continue
    }
    for (const action of e.readBy as unknown[]) {
      if (typeof action !== 'string' || !actions.includes(action)) {
        at(name, `is read by "${String(action)}", not one of its actions`)
      }
    }
  }
  return problems
}
