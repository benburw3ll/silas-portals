// Red Light on the server (#491): listeners that record core's lock nudges and the lights portal's
// locks, the score, and drafting a lock rule the owner typed (ADR-0037): one capped AI call that
// ends in a proposal for the owner to approve. It reads the lights portal's rooms and writes only
// its own table.
import {
  ActionError,
  defineListener,
  definePlugin,
  EventId,
  implement,
  READY,
  type GlanceHook,
  type PluginContext,
} from '@silas/sdk'
import { and, eq, gte, isNotNull, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { draftRule, score, updated, type Score } from '../contract.ts'
import { draft, Lights } from './draft.ts'
import { scoreLine } from '../line.ts'
import { manifest } from '../manifest.ts'
import { runs } from './schema.ts'
import { allTimeOf, cleanWeeksOf, dailyLineOf, mondayOf, weekOf } from './score.ts'

/** A run longer than a nudge's longest window is no longer open, so a lost end can't hang on. */
const OPEN_FOR_MS = 86_400_000
/** How long the lights portal's "a light is held" answer is kept before it is read again. */
const HELD_FOR_MS = 60_000

// Core's nudge events and the lights portal's lock event, parsed with Red Light's own schemas.
const Nudge = z.object({
  nudge: EventId,
  portal: EventId,
  day: z.iso.date(),
  lock: z.boolean(),
  at: z.iso.datetime(),
})
const Ended = Nudge.extend({
  outcome: z.enum(['acted', 'dismissed', 'expired']),
  seconds: z.int().min(0),
})
const LockChanged = z.object({ roomId: EventId, locked: z.boolean(), at: z.iso.datetime() })
/** Core's `nudges.list` (#740): the lock rules only, five fields each. */
const LockRules = z.object({
  rules: z.array(
    z.object({
      name: EventId,
      goal: z.string(),
      time: z.string(),
      nextStart: z.iso.datetime(),
      on: z.boolean(),
    }),
  ),
})

/** A fresh Red Light, with its own memory of which rooms are locked. */
export function redLightPlugin() {
  /** Locked rooms (bridge id → since), from hue.lockChanged since core started. */
  const locked = new Map<string, string>()
  /** Whether a hue.lockChanged came since core started; until then the open runs stand in. */
  let seenLock = false
  /** Whether a rule is being drafted now. */
  let drafting = false
  /**
   * The lights portal's last answer to "is a light held", when it was read (#673), and the names
   * of the lights it held then, for the due view's title (#701).
   */
  let held: { at: number; value: boolean | null; names: readonly string[] } | null = null

  const touched = (ctx: PluginContext) => {
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  /** Lock runs started within a day and not yet ended. */
  const openRuns = async (ctx: PluginContext) => {
    const cutoff = new Date(ctx.now().getTime() - OPEN_FOR_MS).toISOString()
    return ctx.db
      .select({ nudge: runs.nudge, startedAt: runs.startedAt })
      .from(runs)
      .where(and(isNull(runs.outcome), isNotNull(runs.startedAt), gte(runs.startedAt, cutoff)))
  }

  /**
   * Whether the lights portal holds a light now (`hue.lights`' `locked`), or null when it can't
   * be read (then the open runs and the lock events stand in, as before #673).
   */
  const heldNow = async (ctx: PluginContext): Promise<boolean | null> => {
    const at = ctx.now().getTime()
    // Kept a minute, so the scene's glance and the widget don't each ask the bridge.
    if (held !== null && at - held.at >= 0 && at - held.at < HELD_FOR_MS) return held.value
    let value: boolean | null
    let names: string[] = []
    try {
      const lit = (await ctx.call('hue.lights', {}, { output: Lights })).choices.filter(
        (l) => l.locked,
      )
      value = lit.length > 0
      names = lit.map((l) => l.label)
    } catch {
      value = null
    }
    held = { at, value, names }
    return value
  }

  /**
   * The due view's title while a light is red (#701), in plain words from what the lights portal
   * said last: "<bulb> is red", "<n> lights are red", or "A light is red" when it named none.
   */
  const redTitle = (): string => {
    const names = held?.names ?? []
    if (names.length === 1) return `${names[0] ?? ''} is red`
    return names.length > 1 ? `${String(names.length)} lights are red` : 'A light is red'
  }

  /**
   * Red is only what a lock holds (#673): an open run with no light held is a goal overdue, never
   * a red light (a lock step that didn't run, say). Read from the lights portal only when the open
   * runs or the lock events would say red.
   */
  const redNow = async (ctx: PluginContext): Promise<Pick<Score, 'red' | 'overdue'>> => {
    const open = await openRuns(ctx)
    const nudges = [...new Set(open.map((r) => r.nudge))]
    // A lock older than a day is a lost "back" event, like a lost end: it no longer counts.
    const cutoff = new Date(ctx.now().getTime() - OPEN_FOR_MS).toISOString()
    const runStarts = open.map((r) => r.startedAt ?? '').sort()
    const starts = seenLock
      ? [...locked.values()].filter((since) => since >= cutoff).sort()
      : runStarts
    const since = starts[0] ?? runStarts[0]
    if (since === undefined) return { red: null, overdue: [] }
    // The lights portal's word wins; without it, the lock events (or the open runs) stand in.
    const red = (await heldNow(ctx)) ?? starts.length > 0
    return red
      ? { red: { since, open: open.length > 0, nudges }, overdue: [] }
      : { red: null, overdue: nudges }
  }

  const scoreOf = async (ctx: PluginContext, week?: string): Promise<Score> => {
    const today = ctx.dayOf()
    const rows = await ctx.db.select().from(runs)
    // Whether a light is red now comes first: today's open run makes its bulb red only then (#685).
    const now = await redNow(ctx)
    return {
      ...weekOf(rows, mondayOf(week ?? today), today, now.red !== null),
      cleanWeeks: cleanWeeksOf(rows, today),
      anyRuns: rows.length > 0,
      ...allTimeOf(rows),
      ...now,
      at: ctx.now().toISOString(),
    }
  }

  /**
   * The nearest deadline among the lock rules that are on (#740), from core's `nudges.list`: the
   * goal's name and its next start, which the strip counts down to (T-). Null with no such rule,
   * or when core doesn't answer the action (an older core).
   */
  const nextDeadline = async (ctx: PluginContext) => {
    let rules: z.infer<typeof LockRules>['rules']
    try {
      rules = (await ctx.call('nudges.list', {}, { output: LockRules })).rules
    } catch {
      return null
    }
    const now = ctx.now().getTime()
    const armed = rules
      .filter((r) => r.on && Date.parse(r.nextStart) > now)
      .sort((a, b) => Date.parse(a.nextStart) - Date.parse(b.nextStart))[0]
    return armed === undefined ? null : { title: armed.goal, at: armed.nextStart, state: 'Armed' }
  }

  /**
   * The line: nothing until a lock nudge has counted once or a light is red, as it ships with
   * nothing on. The due view `next` (#701): while a light is red, what is red, since when (the
   * strip counts T+ from it) and "Red"; else the nearest armed rule's deadline (#740); nothing
   * with neither.
   */
  const glance: GlanceHook = async (viewId, ctx) => {
    if (viewId !== 'line' && viewId !== 'next') return null
    const s = await scoreOf(ctx)
    if (viewId === 'next') {
      return s.red === null
        ? await nextDeadline(ctx)
        : { title: redTitle(), at: s.red.since, state: 'Red' }
    }
    return s.anyRuns || s.red !== null || s.overdue.length > 0
      ? { ...scoreLine(s, ctx.now()), state: '' }
      : null
  }

  return definePlugin({
    manifest,
    status: () => READY,
    knows: {
      dailyLine: async (day, ctx) =>
        dailyLineOf(await ctx.db.select().from(runs).where(eq(runs.day, day)), day),
    },
    glance,
    actions: [
      implement(score, (input, ctx) => scoreOf(ctx, input.week)),
      implement(draftRule, async ({ text, goals, light }, ctx) => {
        // One draft at a time, so a stuck box or a loop can't spend the AI cap twice at once.
        if (drafting) {
          throw new ActionError('busy', 'A rule is being drafted already: wait for it.', 409)
        }
        drafting = true
        try {
          return await draft(ctx, text, goals, light)
        } finally {
          drafting = false
        }
      }),
    ],
    listeners: [
      defineListener({
        topic: 'core.nudgeDodged',
        description: 'Records a lock nudge whose goal was met before its time: a dodge.',
        run: async (event, ctx) => {
          const e = Nudge.parse(event.payload)
          if (!e.lock) return
          const now = ctx.now().toISOString()
          await ctx.db
            .insert(runs)
            .values({
              day: e.day,
              nudge: e.nudge,
              portal: e.portal,
              outcome: 'dodged',
              endedAt: e.at,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing()
          touched(ctx)
        },
      }),
      defineListener({
        topic: 'core.nudgeStarted',
        description: 'Opens a run for a lock nudge that started.',
        run: async (event, ctx) => {
          const e = Nudge.parse(event.payload)
          if (!e.lock) return
          const now = ctx.now().toISOString()
          await ctx.db
            .insert(runs)
            .values({
              day: e.day,
              nudge: e.nudge,
              portal: e.portal,
              startedAt: e.at,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing()
          touched(ctx)
        },
      }),
      defineListener({
        topic: 'core.nudgeEnded',
        description: 'Closes a lock nudge run as fixed or given up, with its red seconds.',
        run: async (event, ctx) => {
          const e = Ended.parse(event.payload)
          if (!e.lock) return
          const now = ctx.now().toISOString()
          const outcome = e.outcome === 'acted' ? 'fixed' : 'gave_up'
          const closed = { outcome, endedAt: e.at, seconds: e.seconds, updatedAt: now } as const
          // An end with no open row (Red Light was off when it started) inserts a closed one; a
          // repeated end leaves a closed row as it is.
          const startedAt = new Date(Date.parse(e.at) - e.seconds * 1000).toISOString()
          await ctx.db
            .insert(runs)
            .values({
              day: e.day,
              nudge: e.nudge,
              portal: e.portal,
              startedAt,
              createdAt: now,
              ...closed,
            })
            .onConflictDoUpdate({
              target: [runs.nudge, runs.day],
              set: closed,
              setWhere: isNull(runs.outcome),
            })
          touched(ctx)
        },
      }),
      defineListener({
        topic: 'hue.lockChanged',
        description: "Keeps whether a room is locked red, and since when, for the widget's timer.",
        run: (event, ctx) => {
          const e = LockChanged.parse(event.payload)
          seenLock = true
          if (!e.locked) locked.delete(e.roomId)
          else if (!locked.has(e.roomId)) locked.set(e.roomId, e.at)
          // A lock changed: the next score asks the lights portal again.
          held = null
          touched(ctx)
        },
      }),
    ],
    events: [updated],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default redLightPlugin()
