// What Silas notices by himself (ADR-0095). Once a night `run()` gathers what the portals have on
// the shared timeline, the goals they can judge and the tracked reminders, asks find.ts what passes
// the bar, and keeps it. No AI, no message, no light: telling is the weekly report's (coach/brief.ts)
// or the owner's own question. An entry of `knows.data` takes part only when its portal gave it a
// `notice`, so a new portal adds one line and a new number is never told by accident.
//
// Repeats: a thing told is not told again for TELL_EVERY_DAYS; Not useful keeps it out for good, and
// REST_AFTER of them of one kind rest the kind for REST_DAYS. All of it is read off the rows, so
// taking an answer back undoes both.
//
// Logs hold kinds and counts, never a portal's value, a name or a sentence.
import { describedAs, isCheckIn, type DataClass, type DataEntry, type PluginDef } from '@silas/sdk'
import { and, asc, gte, lte } from 'drizzle-orm'
import type { z } from 'zod'
import type { DailySummary } from '../daily/summary.ts'
import type { Db } from '../db/client.ts'
import { nudgeOutcomes } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { hook, wantsOf, type MasterStore } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { addDays, dayKey, minuteOfDay } from '../time.ts'
import type { Timeline } from '../timeline/timeline.ts'
import {
  find,
  GOAL_BEFORE,
  GOAL_NOW,
  HISTORY_DAYS,
  nearest,
  REMINDER_DAYS,
  RHYTHM_DAYS,
  type Facts,
  type FindInput,
  type GoalDays,
  type NoticeKind,
  type Ref,
  type Reminder,
  type RhythmDays,
  type Signal,
} from './find.ts'
import { NoticeStore, type NoticeRow } from './store.ts'
import { KIND_NAMES, wordsOf, type Fix, type Named, type Names } from './words.ts'

/** A thing told is not told again for this long, while it holds. */
export const TELL_EVERY_DAYS = 28
/** This many Not useful answers to one kind within REST_DAYS rest the kind that long. */
export const REST_AFTER = 2
export const REST_DAYS = 90
/** The most subjects of one entry that are looked at. */
const MAX_SUBJECTS = 12
const DAY_MS = 24 * 60 * 60_000

/** A notice as a door shows it. */
export interface NoticeView {
  id: number
  kind: NoticeKind
  portals: string[]
  text: string
  evidence: string
  strength: 'clear' | 'strong'
  fix: Fix | null
  /** The owner days it was first and last found on. */
  first: string
  last: string
  toldAt: string | null
  answer: 'not-useful' | null
  proposal: number | null
}

export interface RestingKind {
  kind: NoticeKind
  name: string
  until: string
}

export interface NoticesDeps {
  db: Db
  timeline: () => Pick<Timeline, 'series' | 'eventCounts' | 'subjects'>
  host: () => Pick<PluginHost, 'context'>
  masters: Pick<MasterStore, 'values' | 'refresh'>
  /** The running portals. */
  plugins: () => readonly PluginDef[]
  /** Where a portal's data may go (#112). */
  daily: () => Pick<DailySummary, 'mayGoToAi' | 'mayGoTo'>
  timeZone: () => string
  log: Logger
  now?: () => Date
}

/** An entry that takes part, with its portal and its short name on the timeline. */
interface Taking {
  plugin: PluginDef
  entry: DataEntry
  name: string
}

export class Notices {
  readonly store: NoticeStore
  readonly #d: NoticesDeps
  readonly #log: Logger
  readonly #now: () => Date

  constructor(deps: NoticesDeps) {
    this.#d = deps
    this.store = new NoticeStore(deps.db)
    this.#log = deps.log.child({ component: 'notices' })
    this.#now = deps.now ?? (() => new Date())
  }

  #taking(): Taking[] {
    return this.#d.plugins().flatMap((plugin) =>
      (plugin.manifest.master?.knows?.data ?? [])
        .filter((e) => e.notice !== undefined)
        .map((entry) => ({
          plugin,
          entry,
          name: entry.name.slice(plugin.manifest.id.length + 1),
        })),
    )
  }

  /** The job (core.notices), and the report just before it goes: looks, and keeps what holds. */
  async run(at: Date, signal?: AbortSignal): Promise<{ found: number; gone: number }> {
    const input = await this.gather(at, signal)
    signal?.throwIfAborted()
    const found = find(input)
    const { fresh, held, gone } = this.store.sync(found, input.to)
    this.#log.info(
      {
        day: input.to,
        signals: input.signals.length,
        goals: input.goals.length,
        rhythms: input.rhythms.length,
        reminders: input.reminders.length,
        fresh,
        held,
        gone,
        kinds: [...new Set(found.map((f) => f.kind))],
      },
      'looked for something to notice',
    )
    return { found: found.length, gone }
  }

  /** Everything find.ts looks at, up to yesterday: core's tables and the portals' own answers. */
  async gather(at: Date, signal?: AbortSignal): Promise<FindInput> {
    const today = dayKey(at, this.#d.timeZone())
    const to = addDays(today, -1)
    await this.#d.masters.refresh()
    const signals: Signal[] = []
    const rhythms: RhythmDays[] = []
    for (const t of this.#taking()) {
      signal?.throwIfAborted()
      signals.push(...(await this.#signals(t, to, signal)))
      if (t.entry.notice?.rhythm === true) rhythms.push(await this.#rhythm(t, today))
    }
    const goals: GoalDays[] = []
    for (const p of this.#d.plugins()) goals.push(...(await this.#goals(p, to, signal)))
    return { to, signals, goals, rhythms, reminders: await this.#reminders(to) }
  }

  /** An entry's daily series, one per subject that still has a name; a share of `of` as a %. */
  async #signals(t: Taking, to: string, signal?: AbortSignal): Promise<Signal[]> {
    const { plugin, entry, name } = t
    const n = entry.notice
    if (n === undefined || (n.role === undefined && n.better === undefined)) return []
    const portal = plugin.manifest.id
    const timeline = this.#d.timeline()
    const range = { from: addDays(to, 1 - HISTORY_DAYS), to }
    const subjects = await timeline.subjects({
      portal,
      type: 'metric',
      name,
      ...range,
      limit: MAX_SUBJECTS,
    })
    const out: Signal[] = []
    for (const subject of subjects) {
      if (subject !== '' && (await this.#subject(plugin, entry.name, subject, signal)) === null) {
        continue
      }
      let points = await timeline.series({ portal, metric: name, subject, ...range })
      if (n.of !== undefined) {
        const metric = n.of.slice(portal.length + 1)
        const due = await timeline.series({ portal, metric, subject, ...range })
        const whole = new Map(due.map((p) => [p.day, p.value]))
        points = points.flatMap((p) => {
          const all = whole.get(p.day) ?? 0
          return all > 0 ? [{ day: p.day, value: (100 * p.value) / all }] : []
        })
      }
      out.push({
        portal,
        entry: entry.name,
        subject,
        role: n.role ?? null,
        part: n.part ?? 'day',
        better: n.better ?? null,
        points,
      })
    }
    return out
  }

  /** The days a rhythm's thing happened on, today included: done this morning is done. */
  async #rhythm({ plugin, entry, name }: Taking, today: string): Promise<RhythmDays> {
    const portal = plugin.manifest.id
    const range = { from: addDays(today, -RHYTHM_DAYS), to: today }
    const rows =
      entry.kind === 'event'
        ? await this.#d.timeline().eventCounts({ portal, kind: name, ...range })
        : await this.#d.timeline().series({ portal, metric: name, ...range })
    const days = rows.filter((r) => r.value > 0).map((r) => r.day)
    return { portal, entry: entry.name, subject: '', days }
  }

  /**
   * Each goal the owner set, judged by its portal on every day; a day it can't judge is left out.
   * A want only a nudge's `startAt` reads is the nudge's start time, not a goal: its `met` says
   * whether the nudge has anything to say that day (People's `textAt`), so it is not asked.
   */
  async #goals(p: PluginDef, to: string, signal?: AbortSignal): Promise<GoalDays[]> {
    const { id, master } = p.manifest
    const met = p.knows?.met
    if (master === undefined || met === undefined) return []
    const wants = wantsOf(master, this.#d.masters.values(id))
    const nudges = (master.nudges ?? []).flatMap((n) => (isCheckIn(n) ? [] : [n]))
    const startTime = (want: string) =>
      nudges.some((n) => n.startAt?.want === want) &&
      !nudges.some((n) => n.resolveOn?.want === want)
    const all = GOAL_NOW + GOAL_BEFORE
    const days = Array.from({ length: all }, (_, i) => addDays(to, i + 1 - all))
    const out: GoalDays[] = []
    for (const want of Object.keys(wants)) {
      const value = wants[want]
      if (value === null || value === undefined || value === false || startTime(want)) continue
      signal?.throwIfAborted()
      const ask = (day: string) =>
        hook(
          this.#d.host(),
          this.#log,
          id,
          'met',
          (ctx) => met({ name: want, value }, day, ctx),
          signal === undefined ? {} : { signal },
        )
      // The last day first: a want that is a setting answers null, and is asked no more.
      const last = await ask(to)
      if (last === null) continue
      const answers = [...(await Promise.all(days.slice(0, -1).map(ask))), last]
      out.push({
        portal: id,
        want,
        days: days.flatMap((day, i) => {
          const a = answers[i]
          return a === null || a === undefined ? [] : [{ day, met: a }]
        }),
      })
    }
    return out
  }

  /**
   * The reminders that are on, with their tracked runs (#146). A `dismissed` run counts as ignored
   * only when the owner pressed its button: one its portal closed (#1216, "neither acted nor
   * ignored") or that ended with its switch has no outcome here, so it counts neither way.
   */
  async #reminders(to: string): Promise<Reminder[]> {
    const t = nudgeOutcomes
    const rows = await this.#d.db.orm
      .select({
        name: t.name,
        steps: t.steps,
        outcome: t.outcome,
        resolvedBy: t.resolvedBy,
        firstSentAt: t.firstSentAt,
        seconds: t.seconds,
      })
      .from(t)
      .where(and(gte(t.day, addDays(to, 1 - REMINDER_DAYS)), lte(t.day, to)))
      .orderBy(asc(t.day))
    const tz = this.#d.timeZone()
    return this.#d.plugins().flatMap((p): Reminder[] => {
      const { id, master } = p.manifest
      const values = this.#d.masters.values(id)
      const wants = wantsOf(master, values)
      return (master?.nudges ?? []).flatMap((n): Reminder[] => {
        // One whose runs are the owner's own goals (ADR-0094) is several reminders under one name.
        if (isCheckIn(n) || n.ownerGoals === true || values.nudges[n.name]?.on !== true) return []
        const want = n.startAt?.want
        const time = want === undefined ? undefined : wants[want]
        const runs = rows
          .filter((r) => r.name === n.name)
          .map((r) => ({
            sent: r.steps > 0,
            outcome: r.outcome === 'dismissed' && r.resolvedBy !== 'button' ? null : r.outcome,
            minute: r.firstSentAt === null ? null : minuteOfDay(new Date(r.firstSentAt), tz),
            seconds: r.seconds,
          }))
        const at = want !== undefined && typeof time === 'string' ? { want, time } : null
        return [{ portal: id, nudge: n.name, at, runs }]
      })
    })
  }

  /** A subject's name from its portal, or null when it has none now. Never kept or logged. */
  async #subject(
    plugin: PluginDef,
    entry: string,
    subject: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const label = plugin.knows?.subjectLabel
    if (label === undefined) return null
    const name = await hook(
      this.#d.host(),
      this.#log,
      plugin.manifest.id,
      'subjectLabel',
      (ctx) => label(entry, subject, ctx),
      signal === undefined ? {} : { signal },
    )
    const line = typeof name === 'string' ? name.replace(/\s+/g, ' ').trim().slice(0, 60) : ''
    return line === '' ? null : line
  }

  /** The names `refs` need, asked of the portals once for a whole list. */
  async #names(refs: readonly Ref[]): Promise<Names> {
    const plugins = this.#d.plugins()
    const taking = new Map(this.#taking().map((t) => [t.entry.name, t]))
    const series = new Map<string, Named>()
    for (const ref of refs) {
      const t = taking.get(ref.entry)
      const key = `${ref.entry}/${ref.subject}`
      if (t?.entry.notice === undefined || t.entry.unit === undefined || series.has(key)) continue
      const { notice, unit } = t.entry
      const subject =
        ref.subject === '' ? '' : await this.#subject(t.plugin, ref.entry, ref.subject)
      if (subject === null) continue
      const label = subject === '' ? notice.label : `${subject} ${notice.label}`
      series.set(key, { label, unit, notice })
    }
    const of = (id: string) => plugins.find((p) => p.manifest.id === id)
    return {
      series: (ref) => series.get(`${ref.entry}/${ref.subject}`) ?? null,
      goal: (portal, want) => {
        const shape = (of(portal)?.manifest.master?.wants?.shape ?? {}) as Record<string, z.ZodType>
        const field = shape[want]
        return field === undefined ? null : (describedAs(field) ?? want)
      },
      nudge: (name) => {
        const plugin = of(portalIn(name))
        const nudge = plugin?.manifest.master?.nudges?.find((n) => n.name === name)
        return plugin === undefined || nudge === undefined
          ? null
          : { title: nudge.title, portal: plugin.manifest.name }
      },
      portal: (id) => of(id)?.manifest.name ?? id,
    }
  }

  /** The data a notice is made of, for the owner's consent (#112): null is all its portal's. */
  #classes(facts: Facts): { portal: string; class: DataClass | null }[] {
    const refs = refsOf(facts)
    if (refs.length === 0) return portalsOf(facts).map((portal) => ({ portal, class: null }))
    const taking = new Map(this.#taking().map((t) => [t.entry.name, t.entry.class]))
    return refs.map((r) => ({ portal: portalIn(r.entry), class: taking.get(r.entry) ?? null }))
  }

  /** Whether data of a portal may go to the AI (and the turn's door), and to Telegram too. */
  #mayGo(portal: string, cls: DataClass | null, toTelegram: boolean): boolean {
    const line = { line: '', class: cls }
    const daily = this.#d.daily()
    return daily.mayGoToAi(portal, line) && (!toTelegram || daily.mayGoTo(portal, line, 'telegram'))
  }

  async #views(rows: readonly NoticeRow[], at: Date): Promise<NoticeView[]> {
    const names = await this.#names(rows.flatMap((r) => refsOf(r.facts)))
    const today = dayKey(at, this.#d.timeZone())
    return rows.flatMap((r): NoticeView[] => {
      const words = wordsOf(r.facts, names, today)
      if (words === null) return []
      const { id, kind, strength, first, last, toldAt, answer, proposal } = r
      const portals = portalsOf(r.facts)
      return [{ id, kind, portals, ...words, strength, first, last, toldAt, answer, proposal }]
    })
  }

  /** Everything that holds, the most useful first: the hub's card and `cli coach notices`. */
  async list(at = this.#now()): Promise<{ notices: NoticeView[]; resting: RestingKind[] }> {
    return {
      notices: await this.#views(await this.store.holding(), at),
      resting: await this.resting(at),
    }
  }

  /**
   * What Silas may say: what holds, less what the owner called not useful, the kinds that rest and
   * what the owner's consent keeps from the AI, the turn's door or (for a report) Telegram.
   * `untold`: less what a report told in the last TELL_EVERY_DAYS days too.
   */
  async tellable(
    at = this.#now(),
    opts: { toTelegram?: boolean; untold?: boolean } = {},
  ): Promise<NoticeView[]> {
    // Half a day's grace: a report four weeks on goes a little earlier some weeks.
    const since = new Date(at.getTime() - (TELL_EVERY_DAYS - 0.5) * DAY_MS).toISOString()
    const rest = new Set((await this.resting(at)).map((r) => r.kind))
    const rows = (await this.store.holding()).filter(
      (r) =>
        r.answer === null &&
        !rest.has(r.kind) &&
        (opts.untold !== true || r.toldAt === null || r.toldAt < since) &&
        this.#classes(r.facts).every((c) =>
          this.#mayGo(c.portal, c.class, opts.toTelegram === true),
        ),
    )
    return await this.#views(rows, at)
  }

  /** The kinds that rest, and until when. */
  async resting(at = this.#now()): Promise<RestingKind[]> {
    const since = new Date(at.getTime() - REST_DAYS * DAY_MS).toISOString()
    const by = new Map<string, string[]>()
    for (const { kind, at: answered } of await this.store.declined()) {
      if (answered > since) by.set(kind, [...(by.get(kind) ?? []), answered])
    }
    return [...by].flatMap(([kind, answers]) => {
      // Newest first: the rest ends when the answer that made it enough is REST_DAYS old.
      const enough = answers[REST_AFTER - 1]
      if (enough === undefined || !(kind in KIND_NAMES)) return []
      const until = new Date(Date.parse(enough) + REST_DAYS * DAY_MS)
      const k = kind as NoticeKind
      return [{ kind: k, name: KIND_NAMES[k], until: dayKey(until, this.#d.timeZone()) }]
    })
  }

  async view(id: number, at = this.#now()): Promise<NoticeView | null> {
    const row = await this.store.get(id)
    return row === null ? null : ((await this.#views([row], at))[0] ?? null)
  }

  /** The owner's answer to one; false when there is no such notice. */
  async answer(id: number, answer: 'not-useful' | null, at = this.#now()): Promise<boolean> {
    const known = await this.store.answer(id, answer, at)
    if (known) this.#log.info({ id, answer }, 'a notice was answered')
    return known
  }

  /**
   * For a week with nothing to tell: what a few more days recorded would let Silas compare. The
   * report's `signal` cuts this second look too.
   */
  async missing(
    at = this.#now(),
    toTelegram = false,
    signal?: AbortSignal,
  ): Promise<string | null> {
    signal?.throwIfAborted()
    const input = await this.gather(at, signal)
    signal?.throwIfAborted()
    const classes = new Map(this.#taking().map((t) => [t.entry.name, t.entry.class]))
    const near = nearest({
      ...input,
      signals: input.signals.filter((s) =>
        this.#mayGo(s.portal, classes.get(s.entry) ?? null, toTelegram),
      ),
    })
    if (near === null) return null
    const name = (await this.#names([near])).series(near)
    if (name === null) return null
    const more = `${String(near.more)} more ${near.more === 1 ? 'day' : 'days'}`
    return `${more} of your ${name.label} and I can hold it against everything else (${String(near.days)} so far).`
  }
}

/** The portal in "<portal>.<name>". */
const portalIn = (name: string): string => name.slice(0, name.indexOf('.'))

/** The daily series a notice is about, its lever first. */
function refsOf(f: Facts): Ref[] {
  if (f.kind === 'link') return [f.lever, f.outcome]
  if (f.kind === 'change' || f.kind === 'weekday') return [f.metric]
  return f.kind === 'rhythm' ? [f.of] : []
}

/** The portals a notice is about, each once. */
function portalsOf(f: Facts): string[] {
  if (f.kind === 'goal') return [f.portal]
  if (f.kind === 'reminder-ignored' || f.kind === 'reminder-late') return [portalIn(f.nudge)]
  return [...new Set(refsOf(f).map((r) => portalIn(r.entry)))]
}
