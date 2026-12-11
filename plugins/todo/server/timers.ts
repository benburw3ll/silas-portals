// Timed blocks: start, break, pause, resume, stop, more time, done for today, and the todo.tick
// job that says when time is up. Everything lives in todo_sessions, so a timer survives a
// restart: no state in memory. One block runs at most: starting another ends the running one as
// switched.
//
// Alerts: inside an alert's onButton, core holds its alert queue for the press, so a raise or a
// resolve awaited there would wait on itself. Calls made for a button press pass `defer`, and
// their alert calls run once the press is answered.
import { ActionError, type AlertMessage, type AlertStatus, type PluginContext } from '@silas/sdk'
import { and, eq, isNull, ne } from 'drizzle-orm'
import { randomUUIDv7 } from 'node:crypto'
import {
  MAX_BLOCK_MINUTES,
  timerEnded,
  timerStarted,
  timeUp,
  UNTIMED_CAP_MINUTES,
  type SessionOutcome,
} from '../contract.ts'
import { nextUpAlert, overMessage, timeUpAlert, timeUpMessage } from './alerts.ts'
import { blockOf, firstPick } from './board.ts'
import { dailyLine } from './daily.ts'
import { getSettings } from './settings.ts'
import { sessions } from './schema.ts'
import {
  addTask,
  allAreas,
  changed,
  completeTask,
  dayRow,
  lastEnded,
  mustTask,
  notOpen,
  openTaskByTitle,
  putDay,
  runningRow,
  type SessionRow,
  type TaskRow,
  type TaskSource,
} from './store.ts'
import { addMinutes, minutesBetween } from './time.ts'

/** The nudge a time-up starts: a breath of light, when the owner has it on. */
export const TIME_UP_CUE = 'todo.timeUpCue'
/** Ten minutes past the plan, one kind check-in. */
export const OVER_MINUTES = 10
/** A block ends by itself, as ranLong, this far past its plan: twice the plan, an hour at most. */
export const MAX_OVER_MINUTES = 60
/** A timer stopped sooner than this is not kept as a block. */
export const MIN_BLOCK_MS = 60_000

export interface Defer {
  /** Inside an alert's onButton: run the alert calls after the press is answered. */
  defer?: boolean
}

/** The alert key of a block's overtime check-in. */
export const overKey = (id: string) => `${id}/over`

// Per core process: the time-up and check-in keys whose message didn't go (Telegram refused it, or
// the raise threw). The row's mark stays, so the event and the light cue go once; the next tick
// sends the message again (raiseOrKeep). A restart forgets them.
const unsent = new Set<string>()

/** Runs alert calls now, or after the press when deferred; a failure is logged, never thrown. */
export async function alertCalls(
  ctx: PluginContext,
  opts: Defer,
  work: () => Promise<unknown>,
): Promise<void> {
  const run = async () => {
    try {
      await work()
    } catch (err) {
      ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'alert call failed')
    }
  }
  if (opts.defer === true) void run()
  else await run()
}

/**
 * A paused block's start and end as they are once the pause is over at `now`: both move on by its
 * length, so from the start to the end stays the time actually worked. Nothing for a block that
 * is counting.
 */
function afterPause(row: SessionRow, now: Date) {
  if (row.pausedAt === null) return {}
  const ms = Math.max(0, now.getTime() - Date.parse(row.pausedAt))
  const later = (iso: string) => new Date(Date.parse(iso) + ms).toISOString()
  return { pausedAt: null, startedAt: later(row.startedAt), endsAt: later(row.endsAt) }
}

const noTimer = () => new ActionError('no_timer', 'No timer is running.', 409)

const resolveTimeUp = (ctx: PluginContext, id: string) => async () => {
  await ctx.alerts.resolve(timeUpAlert, id)
  await ctx.alerts.resolve(timeUpAlert, overKey(id))
}

interface EndOptions extends Defer {
  /**
   * When it ended, for a block the tick ends at its limit: the limit itself, so a tick that comes
   * late (core or the PC was down) never counts the time it was down as worked. Now when not given.
   */
  endAt?: Date
}

/** Ends a block, once: null when it had already ended. */
export async function endSession(
  ctx: PluginContext,
  row: SessionRow,
  outcome: SessionOutcome,
  opts: EndOptions = {},
): Promise<SessionRow | null> {
  const now = opts.endAt ?? ctx.now()
  const at = now.toISOString()
  // Ended while paused: the pause is not time worked.
  const held = afterPause(row, now)
  const [ended] = await ctx.db
    .update(sessions)
    .set({
      endedAt: at,
      outcome,
      updatedAt: ctx.now().toISOString(),
      ...held,
      // An untimed block had no plan: what it took stands in for it, so patterns that weigh
      // plan against time read it as on plan.
      ...(row.untimed === 0
        ? {}
        : {
            plannedMinutes: Math.max(1, minutesBetween(held.startedAt ?? row.startedAt, at)),
            endsAt: at,
          }),
    })
    .where(and(eq(sessions.id, row.id), isNull(sessions.endedAt)))
    .returning()
  if (ended === undefined) return null
  unsent.delete(ended.id)
  unsent.delete(overKey(ended.id))
  const kind = ended.kind === 'break' ? 'break' : 'work'
  const minutes = minutesBetween(ended.startedAt, at)
  // A timer stopped within its first minute was a slip of the hand or a change of mind, not a
  // block: its row goes, so it never counts in today's blocks or reads as a pattern. The event
  // still goes out, so whatever the start switched on (a light) is switched back.
  const slip =
    outcome !== 'done' &&
    outcome !== 'ranLong' &&
    Date.parse(at) - Date.parse(ended.startedAt) < MIN_BLOCK_MS
  if (slip) await ctx.db.delete(sessions).where(eq(sessions.id, ended.id))
  ctx.emit(timerEnded, { sessionId: ended.id, kind, outcome, minutes, at })
  ctx.log.info({ session: ended.id, kind, outcome, minutes, kept: !slip }, 'block ended')
  await alertCalls(ctx, opts, resolveTimeUp(ctx, ended.id))
  changed(ctx)
  return ended
}

interface NewBlock {
  kind: 'work' | 'break'
  taskId: string | null
  areaId: string | null
  title: string
  minutes: number
  /** No set length: it counts up, and `minutes` is only the cap a forgotten one ends at. */
  untimed?: boolean
}

/** Starts a block, ending a running one first as switched; a closed day opens again. */
async function begin(ctx: PluginContext, b: NewBlock, opts: Defer): Promise<SessionRow> {
  // The block that ended last may have left a "next up" alert: this start answers it.
  const before = await lastEnded(ctx)
  const running = await runningRow(ctx)
  if (running !== undefined) await endSession(ctx, running, 'switched', opts)
  const now = ctx.now()
  const at = now.toISOString()
  const today = ctx.dayOf(now)
  const minutes = Math.min(Math.max(Math.round(b.minutes), 1), MAX_BLOCK_MINUTES)
  const [row] = await ctx.db
    .insert(sessions)
    .values({
      id: randomUUIDv7(),
      kind: b.kind,
      taskId: b.taskId,
      areaId: b.areaId,
      title: b.title,
      day: today,
      startedAt: at,
      plannedMinutes: minutes,
      endsAt: addMinutes(now, minutes),
      endedAt: null,
      outcome: null,
      timeUpAt: null,
      overAt: null,
      untimed: b.untimed === true ? 1 : 0,
      pausedAt: null,
      createdAt: at,
      updatedAt: at,
    })
    .returning()
  if (row === undefined) throw new Error('the insert returned no row')
  // Two starts at once (a Telegram press and the widget) could each insert: the newest wins and
  // any other open block ends as switched, so no orphan runs on.
  await ctx.db
    .update(sessions)
    .set({ endedAt: row.startedAt, outcome: 'switched', updatedAt: row.startedAt })
    .where(and(isNull(sessions.endedAt), ne(sessions.id, row.id)))
  if ((await dayRow(ctx, today))?.closedAt != null) await putDay(ctx, today, { closedAt: null })
  ctx.emit(timerStarted, { sessionId: row.id, kind: b.kind, minutes, endsAt: row.endsAt })
  ctx.log.info({ session: row.id, kind: b.kind, minutes, task: b.taskId }, 'block started')
  if (before !== undefined) {
    const id = before.id
    await alertCalls(ctx, opts, async () => ctx.alerts.resolve(nextUpAlert, id))
  }
  changed(ctx)
  return row
}

export interface StartInput {
  id?: string | undefined
  title?: string | undefined
  area?: string | undefined
  minutes?: number | undefined
  /** No set length: count up until stopped. A given `minutes` wins. */
  untimed?: boolean | undefined
  /** Where a task added by its title came from. */
  source: TaskSource
}

/**
 * Starts a work block: on a task by id, on any day or in the Backlog (it stays where it is); on
 * an open task by its title, or a new one on today with that title; else on the first pick from
 * today's list. Nothing left on today is an ActionError.
 */
export async function startBlock(
  ctx: PluginContext,
  input: StartInput,
  opts: Defer = {},
): Promise<SessionRow> {
  let task: TaskRow | undefined
  if (input.id !== undefined) {
    task = await mustTask(ctx, input.id)
    if (task.status !== 'open') {
      throw notOpen()
    }
  } else if (input.title !== undefined && input.title.trim() !== '') {
    // The open task with that title, wherever it is planned; else a new one on today.
    task =
      (await openTaskByTitle(ctx, input.title)) ??
      (
        await addTask(
          ctx,
          { title: input.title, area: input.area ?? null, minutes: input.minutes ?? null },
          input.source,
        )
      ).task
  } else {
    task = await firstPick(ctx, { reopening: true })
    if (task === undefined) {
      throw new ActionError(
        'nothing_queued',
        'Nothing is left on today. Start one from the Backlog, or add a task.',
        409,
      )
    }
  }
  const untimed = input.untimed === true && input.minutes === undefined
  const minutes = untimed
    ? UNTIMED_CAP_MINUTES
    : (input.minutes ?? blockOf(task, await allAreas(ctx), await getSettings(ctx)))
  return await begin(
    ctx,
    { kind: 'work', taskId: task.id, areaId: task.areaId, title: task.title, minutes, untimed },
    opts,
  )
}

/** Starts a break, the owner's length unless given. */
export async function takeBreak(
  ctx: PluginContext,
  minutes: number | undefined,
  opts: Defer = {},
): Promise<SessionRow> {
  const length = minutes ?? (await getSettings(ctx)).breakMinutes
  return await begin(
    ctx,
    { kind: 'break', taskId: null, areaId: null, title: 'Break', minutes: length },
    opts,
  )
}

/** Ends the running block; "done" marks its task done too. Answers the block and the next pick. */
export async function stopBlock(
  ctx: PluginContext,
  outcome: SessionOutcome,
  opts: Defer = {},
): Promise<{ ended: SessionRow | null; next: TaskRow | undefined }> {
  const running = await runningRow(ctx)
  if (running === undefined) return { ended: null, next: await firstPick(ctx) }
  const ended = await endSession(ctx, running, outcome, opts)
  if (outcome === 'done' && running.kind === 'work' && running.taskId !== null) {
    try {
      await completeTask(ctx, running.taskId)
    } catch (err) {
      // Deleted while its block ran: the block still ends as done.
      if (!(err instanceof ActionError)) throw err
    }
  }
  return { ended, next: await firstPick(ctx) }
}

/** Marks a task done, ending its block first when it is the one running. */
export async function finishTask(ctx: PluginContext, id: string, opts: Defer = {}) {
  const running = await runningRow(ctx)
  if (running?.taskId === id) await endSession(ctx, running, 'done', opts)
  return await completeTask(ctx, id)
}

/** More time on the running block; time already up counts on from now. */
export async function extendBlock(
  ctx: PluginContext,
  minutes: number,
  opts: Defer = {},
): Promise<SessionRow> {
  const running = await runningRow(ctx)
  if (running === undefined) throw noTimer()
  if (running.untimed !== 0) {
    throw new ActionError('untimed', 'That timer has no set length: it runs until stopped.', 409)
  }
  const now = ctx.now()
  // A paused clock stands where it was paused.
  const clockAt = running.pausedAt === null ? now.getTime() : Date.parse(running.pausedAt)
  const from = Math.max(Date.parse(running.endsAt), clockAt)
  const [row] = await ctx.db
    .update(sessions)
    .set({
      endsAt: addMinutes(new Date(from), minutes),
      timeUpAt: null,
      overAt: null,
      updatedAt: now.toISOString(),
    })
    .where(and(eq(sessions.id, running.id), isNull(sessions.endedAt)))
    .returning()
  if (row === undefined) throw new ActionError('no_timer', 'That timer just ended.', 409)
  ctx.log.info({ session: row.id, minutes }, 'block extended')
  // The time-up is over, so the next one sends afresh.
  await alertCalls(ctx, opts, resolveTimeUp(ctx, row.id))
  changed(ctx)
  return row
}

/** Pauses the running block; one already paused is answered as it is. */
export async function pauseBlock(ctx: PluginContext): Promise<SessionRow> {
  const running = await runningRow(ctx)
  if (running === undefined) throw noTimer()
  if (running.pausedAt !== null) return running
  const at = ctx.now().toISOString()
  const [row] = await ctx.db
    .update(sessions)
    .set({ pausedAt: at, updatedAt: at })
    .where(and(eq(sessions.id, running.id), isNull(sessions.endedAt)))
    .returning()
  if (row === undefined) throw new ActionError('no_timer', 'That timer just ended.', 409)
  ctx.log.info({ session: row.id }, 'block paused')
  changed(ctx)
  return row
}

/** Carries a paused block on with the time it had left; one that is counting is left alone. */
export async function resumeBlock(ctx: PluginContext): Promise<SessionRow> {
  const running = await runningRow(ctx)
  if (running === undefined) throw noTimer()
  if (running.pausedAt === null) return running
  const now = ctx.now()
  const [row] = await ctx.db
    .update(sessions)
    .set({ ...afterPause(running, now), updatedAt: now.toISOString() })
    // Two presses at once move it on only once.
    .where(
      and(
        eq(sessions.id, running.id),
        eq(sessions.pausedAt, running.pausedAt),
        isNull(sessions.endedAt),
      ),
    )
    .returning()
  if (row === undefined) return (await runningRow(ctx)) ?? running
  ctx.log.info({ session: row.id }, 'block resumed')
  changed(ctx)
  return row
}

/** The line closeDay answers on a day with nothing timed or done. */
export const QUIET_DAY = 'Nothing timed today, and that is fine.'

/** "Done for today": ends a running block, closes the day and answers its line. */
export async function closeDay(ctx: PluginContext, opts: Defer = {}): Promise<{ line: string }> {
  const running = await runningRow(ctx)
  if (running !== undefined) await endSession(ctx, running, 'stopped', opts)
  const today = ctx.dayOf()
  await putDay(ctx, today, { closedAt: ctx.now().toISOString() })
  ctx.log.info({}, 'day closed')
  changed(ctx)
  return { line: (await dailyLine(today, ctx)) ?? QUIET_DAY }
}

/**
 * The todo.tick job, every 30 seconds: a running block past its end gets its time-up (the alert,
 * and the light cue when the owner has it on), ten minutes later one check-in, and past twice its
 * plan (an hour over at most) it ends by itself as ranLong. Each step is marked on the row first,
 * so a second tick, or a restart, sends nothing twice.
 */
export async function tick(ctx: PluginContext): Promise<void> {
  const row = await runningRow(ctx)
  if (row === undefined) return
  const now = ctx.now()
  const t = now.getTime()
  // A paused block has no time's-up; one left paused as long as the longest block just ends.
  // Each ends at its limit, not at a late tick's time.
  if (row.pausedAt !== null) {
    const limit = Date.parse(row.pausedAt) + MAX_BLOCK_MINUTES * 60_000
    if (t >= limit) await endSession(ctx, row, 'stopped', { endAt: new Date(limit) })
    return
  }
  const ends = Date.parse(row.endsAt)
  if (t < ends) return
  // An untimed block has no time's-up: at its cap, a forgotten one just ends.
  if (row.untimed !== 0) {
    await endSession(ctx, row, 'ranLong', { endAt: new Date(ends) })
    return
  }
  const limit = ends + Math.min(row.plannedMinutes, MAX_OVER_MINUTES) * 60_000
  if (t >= limit) {
    await endSession(ctx, row, 'ranLong', { endAt: new Date(limit) })
    return
  }
  const at = now.toISOString()
  const over = t >= ends + OVER_MINUTES * 60_000
  if (row.timeUpAt === null) {
    // Late (core was down): the time-up stands for the check-in too.
    const [marked] = await ctx.db
      .update(sessions)
      .set({ timeUpAt: at, ...(over ? { overAt: at } : {}), updatedAt: at })
      .where(and(eq(sessions.id, row.id), isNull(sessions.timeUpAt), isNull(sessions.endedAt)))
      .returning()
    if (marked === undefined) return
    const kind = marked.kind === 'break' ? 'break' : 'work'
    ctx.emit(timeUp, { sessionId: marked.id, kind, at })
    changed(ctx)
    const status = await raiseOrKeep(ctx, marked.id, () => timeUpMessage(ctx, marked))
    let cue = 'failed'
    try {
      const answer = await ctx.nudges.start(TIME_UP_CUE, marked.id)
      cue = answer.started ? 'started' : answer.reason
    } catch (err) {
      ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'cue failed')
    }
    ctx.log.info({ session: marked.id, kind, alert: status, cue }, "time's up")
    return
  }
  if (unsent.has(row.id)) {
    // The time-up didn't go: it goes now, and stands for the check-in once that is due too.
    if (over && row.overAt === null) {
      await ctx.db
        .update(sessions)
        .set({ overAt: at, updatedAt: at })
        .where(and(eq(sessions.id, row.id), isNull(sessions.endedAt)))
    }
    const status = await raiseOrKeep(ctx, row.id, () => timeUpMessage(ctx, row))
    ctx.log.info({ session: row.id, alert: status }, "time's up, sent again")
    return
  }
  if (row.kind === 'work' && over && (row.overAt === null || unsent.has(overKey(row.id)))) {
    let marked = row
    if (row.overAt === null) {
      const [set] = await ctx.db
        .update(sessions)
        .set({ overAt: at, updatedAt: at })
        .where(and(eq(sessions.id, row.id), isNull(sessions.overAt), isNull(sessions.endedAt)))
        .returning()
      if (set === undefined) return
      marked = set
    }
    const status = await raiseOrKeep(ctx, overKey(marked.id), () => overMessage(marked))
    ctx.log.info({ session: marked.id, alert: status }, 'overtime check-in')
  }
}

/** Raises the time-up or the check-in for `key`; one that didn't go is kept for the next tick. */
async function raiseOrKeep(
  ctx: PluginContext,
  key: string,
  message: () => AlertMessage | Promise<AlertMessage>,
): Promise<AlertStatus> {
  let status: AlertStatus
  try {
    status = await ctx.alerts.raise(timeUpAlert, key, await message())
  } catch (err) {
    ctx.log.warn({ error: err instanceof Error ? err.name : 'unknown' }, 'time-up alert failed')
    status = 'failed'
  }
  if (status === 'failed') unsent.add(key)
  else unsent.delete(key)
  return status
}
