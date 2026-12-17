// The daily summary (#108): one row per owner day with each portal's daily line (ADR-0025),
// built once the day is over, so Silas, the morning brief (#147) and the weekly review (#110)
// read rows instead of calling each portal's tools. Lines are deterministic: each portal's own
// tables, no AI. Today is never stored: `today()` asks the portals and keeps each answer for 5
// minutes. Logs carry days, counts and timings, never a line.
import { COMPACT_STATE_TEXT, MASTER_HOOK_TIMEOUT_MS, type PluginDef } from '@silas/sdk'
import { and, asc, gte, lte } from 'drizzle-orm'
import { abortable } from '../abort.ts'
import type { Consent } from '../consent/consent.ts'
import type { ConsentDestination } from '../consent/grid.ts'
import type { Db } from '../db/client.ts'
import { dailySummary, type DailyLine } from '../db/schema/core.ts'
import type { EventBus } from '../events/bus.ts'
import type { Logger } from '../log.ts'
import { cleanLine, hook, type DayLines } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { addDays, dayKey } from '../time.ts'
import { nudgesLine } from './nudges.ts'

export type { DailyLine }

/** How long each portal's `dailyLine` may take when a past day is built. */
export const DAILY_LINE_TIMEOUT_MS = 2_000
/** How long today's live lines are kept. */
export const TODAY_CACHE_MS = 5 * 60_000
/** The past days a turn gets for each portal it touches. */
export const TURN_DAYS = 7
/** The most past days the nightly job catches up after a long sleep. */
export const CATCH_UP_DAYS = 31
/** The most days a backfill or a range may cover. */
export const MAX_DAYS = 366

export interface DailyRow {
  day: string
  /** Portal id → its line and class, in the plugins' order. No entry: no line that day. */
  lines: Record<string, DailyLine>
  /** When the row was built; null for today (computed live, never stored) or a day not built. */
  builtAt: string | null
}

/**
 * A line from outside the portals' masters, such as core's own line for nudges (#146), which
 * every summary has. It runs under the same time limit as a portal's, and one that fails is left
 * out. A source's class (#112) is its line's: the owner's consent decides whether it goes to AI.
 */
export interface DailySource {
  id: string
  name: string
  class?: string
  line: (day: string, signal: AbortSignal) => Promise<string | null>
}

/** What the daily lines ask of the owner's consent (#112, consent/consent.ts). */
export type LineConsent = Pick<Consent, 'forPortal' | 'model'>

/**
 * Whether portal `id`'s line may go to the model (#112): by the owner's consent for what the
 * model reads now (the AI, and the turn's door), the line's own class when it has one, else its
 * portal's classes in the data catalog (none: it goes). Without consent, as before #112: a
 * classed line stays out and an unclassed one goes.
 */
export const mayGoToAi = (id: string, line: DailyLine, consent?: LineConsent): boolean =>
  consent === undefined
    ? line.class === null
    : consent.forPortal(id, consent.model(), line.class === null ? undefined : [line.class]) ===
      null

export interface DailySummaryDeps {
  db: Db
  /** The running portals, and their contexts for the hooks. */
  host: Pick<PluginHost, 'context'> & {
    readonly registry: { readonly plugins: readonly PluginDef[] }
  }
  log: Logger
  /** The owner's time zone (the profile's), asked each time. */
  timeZone: () => string
  /** A portal's cached line for today is dropped when it says its data changed ("<id>.updated"). */
  bus?: EventBus
  sources?: readonly DailySource[]
  now?: () => Date
  /** Each line's limit when a day is built; DAILY_LINE_TIMEOUT_MS unless a test says. */
  timeoutMs?: number
  /** Which lines may go to the model (#112); without it, only unclassed ones. */
  consent?: LineConsent
}

/** Who gives a line, and the line for a day within a limit: '' for none, late or failing. */
interface LineMaker {
  id: string
  line: (day: string, timeoutMs: number, signal?: AbortSignal) => Promise<string>
}

/**
 * The lines that say something, each with its class (#112): null when the source declares none,
 * so its portal's classes in the data catalog decide (`consent.ts`).
 */
const withClass = (
  lines: readonly (readonly [string, string])[],
  classes: ReadonlyMap<string, string>,
): Record<string, DailyLine> =>
  Object.fromEntries(
    lines
      .filter(([, l]) => l !== '')
      .map(([id, l]) => [id, { line: l, class: classes.get(id) ?? null }]),
  )

export class DailySummary {
  readonly #db: Db
  readonly #host: DailySummaryDeps['host']
  readonly #log: Logger
  readonly #timeZone: () => string
  readonly #sources: readonly DailySource[]
  readonly #now: () => Date
  readonly #timeoutMs: number
  readonly #consent: LineConsent | undefined
  /** Today's lines, per portal: the day and time each was asked, and its answer. */
  readonly #live = new Map<string, { day: string; at: number; line: Promise<string> }>()
  /** The day a reader last made sure of, and that check: readers at the same time share it. */
  #early: { day: string; done: Promise<void> } | null = null

  constructor(deps: DailySummaryDeps) {
    this.#db = deps.db
    this.#host = deps.host
    this.#log = deps.log.child({ component: 'daily' })
    this.#timeZone = deps.timeZone
    // Core's own line for nudges first (#146), then any other source.
    this.#sources = [nudgesLine(deps.db), ...(deps.sources ?? [])]
    this.#now = deps.now ?? (() => new Date())
    this.#timeoutMs = deps.timeoutMs ?? DAILY_LINE_TIMEOUT_MS
    this.#consent = deps.consent
    // Only that portal's line is asked again, so a chatty one (one that says it changed every
    // minute) never makes a turn wait for the others.
    for (const { id } of this.#makers()) {
      deps.bus?.subscribe([`${id}.updated`], () => {
        this.#live.delete(id)
      })
    }
  }

  /** Each running portal with a master and a daily line, then the other sources. */
  #makers(): LineMaker[] {
    const portals = this.#host.registry.plugins.flatMap((p): LineMaker[] => {
      const knows = p.knows
      if (knows === null || p.manifest.master === undefined) return []
      const id = p.manifest.id
      const line = async (day: string, timeoutMs: number, signal?: AbortSignal) => {
        const opts = { timeoutMs, ...(signal === undefined ? {} : { signal }) }
        const raw = await hook(
          this.#host,
          this.#log,
          id,
          'dailyLine',
          (ctx) => knows.dailyLine(day, ctx),
          opts,
        )
        return cleanLine(raw, id, this.#log)
      }
      return [{ id, line }]
    })
    const others = this.#sources.map((s): LineMaker => ({
      id: s.id,
      line: async (day, timeoutMs, signal) => {
        const limit = AbortSignal.timeout(timeoutMs)
        const stop = signal === undefined ? limit : AbortSignal.any([limit, signal])
        try {
          return cleanLine(await abortable(s.line(day, stop), stop), s.id, this.#log)
        } catch (err) {
          this.#log.warn(
            { source: s.id, err: err instanceof Error ? err.name : 'unknown' },
            'daily line left out',
          )
          return ''
        }
      },
    }))
    return [...portals, ...others]
  }

  /** Whether portal `id`'s line may go to the model now (#112, `mayGoToAi`). */
  mayGoToAi(id: string, line: DailyLine): boolean {
    return mayGoToAi(id, line, this.#consent)
  }

  /**
   * Whether portal `id`'s line may go to `to`, such as Telegram for /day (#112): by the owner's
   * consent for the line's own class when it has one, else its portal's classes. Without
   * consent, as before #112: every line goes.
   */
  mayGoTo(id: string, line: DailyLine, to: ConsentDestination): boolean {
    const consent = this.#consent
    if (consent === undefined) return true
    return consent.forPortal(id, [to], line.class === null ? undefined : [line.class]) === null
  }

  /** Each line's owner and the name the owner knows it by. */
  names(): Map<string, string> {
    return new Map([
      ...this.#host.registry.plugins.map((p) => [p.manifest.id, p.manifest.name] as const),
      ...this.#sources.map((s) => [s.id, s.name] as const),
    ])
  }

  /**
   * Every running portal that gives a daily line, in the plugins' order (core's own sources, such
   * as the nudges' line, are no portal): the ones /day counts as having had nothing when they gave
   * no line (#1439).
   */
  lineOwners(): string[] {
    return this.#host.registry.plugins
      .filter((p) => p.knows !== null && p.manifest.master !== undefined)
      .map((p) => p.manifest.id)
  }

  /**
   * Whether `line` is portal `id`'s empty line (#1439, #1452): one of the lines its `knows`
   * declares empty, or the words its `line` glance shows for nothing, else core's "No data yet".
   * /day folds such a line into its count.
   */
  isEmptyLine(id: string, line: string): boolean {
    const plugin = this.#host.registry.plugins.find((p) => p.manifest.id === id)
    const said = line.trim()
    if (plugin?.knows?.emptyLines?.includes(said) === true) return true
    const view = plugin?.manifest.scene?.glance?.find((v) => v.shape === 'line')
    return said === (view?.empty ?? COMPACT_STATE_TEXT.empty)
  }

  /** The owner's day of a time (#1439: whether a late message came on the day it is now). */
  dayOf(at: Date): string {
    return dayKey(at, this.#timeZone())
  }

  /** The owner's day now. */
  todayKey(): string {
    return dayKey(this.#now(), this.#timeZone())
  }

  /**
   * Builds a past day's row from every portal's line and stores it, replacing the day's row if
   * there was one. Today and later are refused: today is never stored.
   */
  async build(day: string, signal?: AbortSignal): Promise<DailyRow> {
    if (day >= this.todayKey()) throw new Error(`${day} isn't over yet, so it isn't stored`)
    const t0 = performance.now()
    const makers = this.#makers()
    const lines = withClass(
      await Promise.all(
        makers.map(async (m) => [m.id, await m.line(day, this.#timeoutMs, signal)] as const),
      ),
      this.#classes(),
    )
    // Stopped midway (core stopping): no row with lines missing for that reason.
    signal?.throwIfAborted()
    const builtAt = this.#now().toISOString()
    await this.#db.orm
      .insert(dailySummary)
      .values({ day, lines, builtAt })
      .onConflictDoUpdate({ target: dailySummary.day, set: { lines, builtAt } })
    this.#log.info(
      {
        day,
        lines: Object.keys(lines).length,
        of: makers.length,
        ms: Math.round(performance.now() - t0),
      },
      'daily summary built',
    )
    return { day, lines, builtAt }
  }

  /**
   * The nightly job's run (`core.dailySummary`): yesterday's row, and on a catch-up after the PC
   * slept or was off, every day since the missed run (at most CATCH_UP_DAYS). Answers the days.
   */
  async nightly(scheduledFor: Date, signal: AbortSignal): Promise<string[]> {
    const timeZone = this.#timeZone()
    const last = addDays(dayKey(this.#now(), timeZone), -1)
    const days: string[] = []
    for (let d = addDays(dayKey(scheduledFor, timeZone), -1); d <= last; d = addDays(d, 1)) {
      days.push(d)
    }
    const built = days.slice(-CATCH_UP_DAYS)
    for (const day of built) await this.build(day, signal)
    return built
  }

  /**
   * Yesterday's row for a reader who comes before the nightly job built it: in the first 15
   * minutes of a day, or after the PC was off through the job's time. It is looked for once a day
   * and built when it isn't there, readers at the same time sharing the one build; the job's own
   * runs replace it as before. A build that fails is logged (the day and the error's name) and
   * left to the job.
   */
  ensureYesterday(): Promise<void> {
    const day = addDays(this.todayKey(), -1)
    if (this.#early?.day !== day) this.#early = { day, done: this.#buildIfMissing(day) }
    return this.#early.done
  }

  async #buildIfMissing(day: string): Promise<void> {
    try {
      const [row] = await this.rows(day, day)
      if (row === undefined) await this.build(day)
    } catch (err) {
      this.#log.warn(
        { day, err: err instanceof Error ? err.name : 'unknown' },
        "yesterday's daily summary was not built early",
      )
    }
  }

  /** `cli daily backfill`: the `days` days before today, oldest first, each one replaced. */
  async backfill(days: number, signal?: AbortSignal): Promise<string[]> {
    const today = this.todayKey()
    const built: string[] = []
    for (let n = Math.min(days, MAX_DAYS); n >= 1; n--) {
      built.push((await this.build(addDays(today, -n), signal)).day)
    }
    return built
  }

  /** Today's lines, computed live and kept for TODAY_CACHE_MS. Never stored. */
  async today(): Promise<DailyRow> {
    const day = this.todayKey()
    return { day, lines: await this.#today(day, null), builtAt: null }
  }

  /** `day`'s live lines, of only the portals in `only` (all when null), each cached on its own. */
  async #today(day: string, only: ReadonlySet<string> | null): Promise<Record<string, DailyLine>> {
    const at = this.#now().getTime()
    const asked = this.#makers()
      .filter((m) => only === null || only.has(m.id))
      .map(async (m) => {
        let live = this.#live.get(m.id)
        if (live?.day !== day || at - live.at >= TODAY_CACHE_MS) {
          // A turn waits for these, so each has a hook's usual second, not a build's two.
          live = { day, at, line: m.line(day, MASTER_HOOK_TIMEOUT_MS) }
          this.#live.set(m.id, live)
        }
        return [m.id, await live.line] as const
      })
    return withClass(await Promise.all(asked), this.#classes())
  }

  /** The sources' classes, by id (#112). */
  #classes(): Map<string, string> {
    return new Map(this.#sources.flatMap((s) => (s.class === undefined ? [] : [[s.id, s.class]])))
  }

  /** The stored rows from `from` to `to`, oldest first, read leniently (a hand edit). */
  async rows(from: string, to: string): Promise<DailyRow[]> {
    const rows = await this.#db.orm
      .select()
      .from(dailySummary)
      .where(and(gte(dailySummary.day, from), lte(dailySummary.day, to)))
      .orderBy(asc(dailySummary.day))
    return rows.map((r) => ({ ...r, lines: cleanLines(r.lines) }))
  }

  /**
   * One day's row: today's live, a past day's stored one (yesterday's built now when the nightly
   * job hasn't yet), or null when it was never built.
   */
  async day(day: string): Promise<DailyRow | null> {
    const today = this.todayKey()
    if (day === today) return await this.today()
    if (day === addDays(today, -1)) await this.ensureYesterday()
    const [row] = await this.rows(day, day)
    return row ?? null
  }

  /**
   * Every day from `from` to `to` (no later than today), newest first: today live, the others
   * stored (yesterday's built now when the nightly job hasn't yet), and a day never built with no
   * lines and `builtAt` null.
   */
  async range(from: string, to: string): Promise<DailyRow[]> {
    const today = this.todayKey()
    const end = to > today ? today : to
    const yesterday = addDays(today, -1)
    if (from <= yesterday && yesterday <= end) await this.ensureYesterday()
    const stored = new Map((await this.rows(from, end)).map((r) => [r.day, r]))
    const days: DailyRow[] = []
    for (let d = end; d >= from && days.length < MAX_DAYS; d = addDays(d, -1)) {
      if (d === today) days.push(await this.today())
      else days.push(stored.get(d) ?? { day: d, lines: {}, builtAt: null })
    }
    return days
  }

  /**
   * What a Silas turn gets for the portals it touches (#140): today's line and the last
   * TURN_DAYS days' stored ones, only those that may go to AI (#112). `day` is the turn's day.
   * Only the touched portals are asked for today's line; none touched asks nothing.
   */
  async forTurn(ids: readonly string[], day: string): Promise<DayLines> {
    if (ids.length === 0) return { today: new Map(), past: new Map() }
    const touched = new Set(ids)
    const fits = ([id, l]: [string, DailyLine]) => touched.has(id) && this.mayGoToAi(id, l)
    // Asked together: just after midnight the day that ended has no row until the nightly job.
    const [live] = await Promise.all([this.#today(day, touched), this.ensureYesterday()])
    const today = Object.entries(live).filter(fits)
    const past = new Map<string, { day: string; line: string }[]>()
    const rows = await this.rows(addDays(day, -TURN_DAYS), addDays(day, -1))
    for (const row of rows.reverse()) {
      for (const [id, l] of Object.entries(row.lines).filter(fits)) {
        past.set(id, [...(past.get(id) ?? []), { day: row.day, line: l.line }])
      }
    }
    return { today: new Map(today.map(([id, l]) => [id, l.line])), past }
  }
}

/** Stored lines with whatever doesn't fit dropped, never an error. */
function cleanLines(raw: unknown): Record<string, DailyLine> {
  const lines: Record<string, DailyLine> = {}
  if (typeof raw !== 'object' || raw === null) return lines
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const l = (typeof v === 'object' && v !== null ? v : {}) as { line?: unknown; class?: unknown }
    if (typeof l.line !== 'string' || l.line === '') continue
    lines[id] = { line: l.line, class: typeof l.class === 'string' ? l.class : null }
  }
  return lines
}
