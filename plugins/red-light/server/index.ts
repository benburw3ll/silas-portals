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
import { draftRule, score, updated, type OpenRun, type Score } from '../contract.ts'
import { draft, Lights } from './draft.ts'
import { scoreLine } from '../line.ts'
import { manifest } from '../manifest.ts'
import { runs } from './schema.ts'
import { dailyLineOf, mondayOf, OPEN_FOR_MS, rollingOf, weekOf } from './score.ts'

/**
 * Where open runs start: a run with no end that started before it is no longer open, so a lost
 * end can't hang on; nor can a lock with no "back" event.
 */
const openFromOf = (ctx: PluginContext): string =>
  new Date(ctx.now().getTime() - OPEN_FOR_MS).toISOString()
/** How long the lights portal's "a light is held" answer is kept before it is read again. */
const HELD_FOR_MS = 60_000
/** How long an answer that could not be read is kept before the lights portal is asked again. */
const HELD_RETRY_MS = 10_000
/**
 * How long a score waits for the lights portal before it goes on without it. Well inside the
 * second a glance view has (GLANCE_TIMEOUT_MS), with room left for the score's own reads.
 */
export const HELD_WAIT_MS = 400

// Core's nudge events and the lights portal's lock event, parsed with Red Light's own schemas.
const Nudge = z.object({
  nudge: EventId,
  portal: EventId,
  /**
   * An owner goal's key (ADR-0094): each goal of an `ownerGoals` nudge runs apart. Absent or null
   * for a nudge's own run, and from a core before goals; stored as ''.
   */
  key: EventId.nullish(),
  day: z.iso.date(),
  lock: z.boolean(),
  at: z.iso.datetime(),
})
const Ended = Nudge.extend({
  outcome: z.enum(['acted', 'dismissed', 'expired']),
  seconds: z.int().min(0),
  /**
   * How long a lock held a light in the run (#685): 0 when none did. Absent from an older core,
   * whose run then counts its whole length, as before.
   */
  lockedSeconds: z.int().min(0).optional(),
})
const LockChanged = z.object({ roomId: EventId, locked: z.boolean(), at: z.iso.datetime() })
/**
 * Core's `nudges.list` (#740): the lock rules only, five fields each. A rule with no time set,
 * or switched off, has no next start. With them, whether the rules are paused (ADR-0097) and
 * since when; absent from a core before the pause.
 */
const LockRules = z.object({
  rules: z.array(
    z.object({
      name: z.string(),
      goal: z.string(),
      time: z.string().nullable(),
      nextStart: z.iso.datetime().nullable(),
      on: z.boolean(),
    }),
  ),
  paused: z.object({ since: z.iso.datetime() }).nullish(),
})
type LockRules = z.infer<typeof LockRules>
/** The pause's event (ADR-0097): only that it changed is used; core is asked how it is. */
const PauseChanged = z.object({ paused: z.boolean(), at: z.iso.datetime() })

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
  let held: {
    at: number
    /** How long this answer is kept: a minute, or less for one that could not be read. */
    keep: number
    value: boolean | null
    names: readonly string[]
  } | null = null
  /** The read of the lights portal that is under way, if one is. */
  let reading: Promise<void> | null = null
  /** Goes up with each lock change: a read begun before one is out of date when it lands. */
  let heldGen = 0

  const touched = (ctx: PluginContext) => {
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  /** Lock runs started within a day and not yet ended. */
  const openRuns = async (ctx: PluginContext) =>
    ctx.db
      .select({ nudge: runs.nudge, key: runs.key, startedAt: runs.startedAt })
      .from(runs)
      .where(
        and(isNull(runs.outcome), isNotNull(runs.startedAt), gte(runs.startedAt, openFromOf(ctx))),
      )

  /**
   * Whether the lights portal holds a light now (`hue.lights`' `locked`), or null when it can't
   * be read (then the open runs and the lock events stand in, as before #673).
   */
  const heldNow = async (ctx: PluginContext): Promise<boolean | null> => {
    const at = ctx.now().getTime()
    // Kept a minute, so the scene's glance and the widget don't each ask the bridge.
    if (held !== null && at - held.at >= 0 && at - held.at < held.keep) return held.value
    // One read at a time: the line, the due view and the widget's score share it.
    if (reading === null) {
      const mine = readHeld(ctx, at).finally(() => {
        // A lock change may have let a newer read start since: only its own place is cleared.
        if (reading === mine) reading = null
      })
      reading = mine
    }
    // The bridge can take longer than a glance view's whole second, and a view that is late
    // reads "Not responding" in the rail and the tiles while the light is red and all is well.
    // So the answer never waits long for it: past HELD_WAIT_MS the last answer stands (or, with
    // none, the lock events and the open runs). A read that lands in its caller's time is kept
    // for the next score; one cut off by its caller's deadline is asked again by the next.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, HELD_WAIT_MS)
    })
    const read = reading
    const gen = heldGen
    await Promise.race([read, late])
    clearTimeout(timer)
    const answered = held?.value ?? null
    // A read that lands later with another answer says so, and the views are built again. A lock
    // change in between has said so already.
    void read.then(() => {
      if (gen !== heldGen || (held?.value ?? null) === answered) return
      try {
        touched(ctx)
      } catch {
        // The caller's context is over: the next score has the answer anyway.
      }
    })
    return answered
  }

  /** Asks the lights portal which lights a lock holds, and keeps the answer in `held`. */
  const readHeld = async (ctx: PluginContext, at: number): Promise<void> => {
    const gen = heldGen
    try {
      const lit = (await ctx.call('hue.lights', {}, { output: Lights })).choices.filter(
        (l) => l.locked,
      )
      // A lock changed while it was asked: what it says is from before, and is not kept.
      if (gen !== heldGen) return
      held = { at, keep: HELD_FOR_MS, value: lit.length > 0, names: lit.map((l) => l.label) }
    } catch {
      // Out of date, or cut off by its caller's deadline (the call ends with the caller's
      // signal, a glance view's after a second): nothing was learned, so nothing is kept and
      // the next score asks again.
      if (gen !== heldGen || ctx.signal.aborted) return
      // It can't be read: the last answer stands, with none the lock events and the open runs
      // do, and it is asked again sooner than a good answer.
      held = { at, keep: HELD_RETRY_MS, value: held?.value ?? null, names: held?.names ?? [] }
    }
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
  const redNow = async (
    ctx: PluginContext,
  ): Promise<Pick<Score, 'red' | 'overdue' | 'overdueRuns'>> => {
    const open = await openRuns(ctx)
    const nudges = [...new Set(open.map((r) => r.nudge))]
    // Each open run by nudge and goal key (#1476): two goals of one nudge are two runs; a run
    // left open from the day before is the same goal, named once.
    const byRun = new Map<string, OpenRun>()
    for (const { nudge, key } of open) {
      byRun.set(`${nudge} ${key}`, key === '' ? { nudge } : { nudge, key })
    }
    const named = [...byRun.values()]
    // A lock older than a day is a lost "back" event, like a lost end: it no longer counts.
    const cutoff = openFromOf(ctx)
    const runStarts = open.map((r) => r.startedAt ?? '').sort()
    const starts = seenLock
      ? [...locked.values()].filter((since) => since >= cutoff).sort()
      : runStarts
    const since = starts[0] ?? runStarts[0]
    if (since === undefined) return { red: null, overdue: [], overdueRuns: [] }
    // The lights portal's word wins; without it, the lock events (or the open runs) stand in.
    const red = (await heldNow(ctx)) ?? starts.length > 0
    return red
      ? { red: { since, open: open.length > 0, nudges, runs: named }, overdue: [], overdueRuns: [] }
      : { red: null, overdue: nudges, overdueRuns: named }
  }

  /**
   * Core's lock rules and their pause, or null when core doesn't answer the action (an older
   * core, or its `may` set to Never): then nothing is known to be paused, and no deadline shows.
   */
  const lockRules = async (ctx: PluginContext): Promise<LockRules | null> => {
    try {
      return await ctx.call('nudges.list', {}, { output: LockRules })
    } catch {
      return null
    }
  }

  /**
   * The score: the rolling 7 days always, and a calendar week's numbers only for a `week`. The
   * pause comes from core each time (`read`, or asked here): it is core's switch, never kept.
   */
  const scoreOf = async (
    ctx: PluginContext,
    week?: string,
    read?: LockRules | null,
  ): Promise<Score> => {
    const today = ctx.dayOf()
    const openFrom = openFromOf(ctx)
    const rules = read === undefined ? await lockRules(ctx) : read
    const rows = await ctx.db.select().from(runs)
    // Whether a light is red now comes first: an open run marks its day red only then (#685).
    const now = await redNow(ctx)
    const rolling = rollingOf(rows, today, openFrom, now.red !== null)
    return {
      ...rolling,
      anyRuns: rows.length > 0,
      ...now,
      paused: rules?.paused ?? null,
      at: ctx.now().toISOString(),
      ...(week === undefined
        ? {}
        : weekOf(rows, mondayOf(week), today, now.red !== null, rolling.allTime)),
    }
  }

  /**
   * The nearest deadline among the lock rules that are on (#740), from core's `nudges.list`: the
   * goal's name and its next start, which the strip counts down to (T-). Null with no such rule,
   * when core doesn't answer the action (an older core), and while the rules are paused
   * (ADR-0097): nothing is armed then.
   */
  const nextDeadline = (ctx: PluginContext, read: LockRules | null) => {
    if (read === null || read.paused != null) return null
    const now = ctx.now().getTime()
    const armed = read.rules
      .flatMap((r) => (r.on && r.nextStart !== null ? [{ goal: r.goal, at: r.nextStart }] : []))
      .filter((r) => Date.parse(r.at) > now)
      .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0]
    return armed === undefined ? null : { title: armed.goal, at: armed.at, state: 'Armed' }
  }

  /**
   * The line: nothing until a lock nudge has counted once or a light is red, as it ships with
   * nothing on. The due view `next` (#701): while a light is red, what is red, since when (the
   * strip counts T+ from it) and "Red"; else the nearest armed rule's deadline (#740); nothing
   * with neither.
   */
  const glance: GlanceHook = async (viewId, ctx) => {
    if (viewId !== 'line' && viewId !== 'next') return null
    const read = await lockRules(ctx)
    const s = await scoreOf(ctx, undefined, read)
    if (viewId === 'next') {
      return s.red === null
        ? nextDeadline(ctx, read)
        : { title: redTitle(), at: s.red.since, state: 'Red' }
    }
    // A pause shows from the first day (ADR-0097), before any run has counted.
    const some = s.anyRuns || s.red !== null || s.overdue.length > 0 || s.paused !== null
    return some ? scoreLine(s, ctx.now()) : null
  }

  return definePlugin({
    manifest,
    status: () => READY,
    knows: {
      dailyLine: async (day, ctx) => {
        const rows = await ctx.db.select().from(runs).where(eq(runs.day, day))
        return dailyLineOf(rows, day, openFromOf(ctx))
      },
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
              key: e.key ?? '',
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
              key: e.key ?? '',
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
        description: 'Closes a lock nudge run as late, failed or unlit, with its red seconds.',
        run: async (event, ctx) => {
          const e = Ended.parse(event.payload)
          if (!e.lock) return
          const now = ctx.now().toISOString()
          // A run whose lock never held a light was never red (#685): `unlit`, 0 red seconds.
          // Red counts from when the lock held; an older core's end counts the whole run.
          const red = e.lockedSeconds ?? e.seconds
          const outcome =
            e.lockedSeconds === 0 ? 'unlit' : e.outcome === 'acted' ? 'fixed' : 'gave_up'
          const closed = { outcome, endedAt: e.at, seconds: red, updatedAt: now } as const
          // An end with no open row (Red Light was off when it started) inserts a closed one; a
          // repeated end leaves a closed row as it is.
          const startedAt = new Date(Date.parse(e.at) - e.seconds * 1000).toISOString()
          await ctx.db
            .insert(runs)
            .values({
              day: e.day,
              nudge: e.nudge,
              key: e.key ?? '',
              portal: e.portal,
              startedAt,
              createdAt: now,
              ...closed,
            })
            .onConflictDoUpdate({
              target: [runs.nudge, runs.key, runs.day],
              set: closed,
              setWhere: isNull(runs.outcome),
            })
          touched(ctx)
        },
      }),
      defineListener({
        topic: 'core.lockPauseChanged',
        description: 'Tells the widget the lock rules were paused or resumed, so it reads again.',
        run: (event, ctx) => {
          PauseChanged.parse(event.payload)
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
          // A lock changed: the next score asks the lights portal again, and a read under way
          // from before the change is not waited for or believed.
          held = null
          reading = null
          heldGen++
          touched(ctx)
        },
      }),
    ],
    events: [updated],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default redLightPlugin()
