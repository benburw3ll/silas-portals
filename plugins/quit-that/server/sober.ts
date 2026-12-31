// The sober counter on the server: counters the owner starts with a sober date, each a list of
// streaks in quit_that_sober_streaks, the last one open. With no AI anywhere.
// - A reset ends the open streak, keeps it, and starts the next at the same moment, not yet
//   confirmed. From the next owner's day the counter is `asking`: the body, the console card and
//   the quit-that.soberCheck alert ask "Still not sober?". "Yes" moves the open streak's start to
//   now (the lapse grew, and it asks again the day after); "No" confirms it, so the sober date is
//   the last moment the owner was known not sober.
// - A reset while that question is open is the same "yes": no confirmed streak ran, so none ends.
// - The last reset can be taken back until it is answered.
// Names live in the database only: buttons, the alert's key, events and logs carry counter ids.
import {
  ActionError,
  answering,
  defineAlert,
  defineCommand,
  squash,
  uuidv7,
  type CommandReply,
  type LineGlance,
  type PluginContext,
} from '@silas/sdk'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { z } from 'zod'
import {
  MAX_SOBER_COUNTERS,
  MAX_SOBER_STREAKS,
  MAX_SOBER_YEARS,
  SOBER_DEFAULT_NAME,
  soberReset,
  type SoberCounter,
  type SoberStreak,
} from '../contract.ts'
import {
  dayCount,
  milestoneAt,
  momentWords,
  nextLine,
  nextMilestone,
  patternLines,
  resetsByWeekday,
  soberState,
  soberStats,
  spanMinutes,
  spanWords,
  statsLine,
  STILL_NO,
  STILL_QUESTION,
  STILL_YES,
} from '../sober.ts'
import { hourOf, minuteOfDay } from './days.ts'
import { changed } from './habits.ts'
import { normalize } from './names.ts'
import { soberCounters, soberStreaks } from './schema.ts'

export type CounterRow = typeof soberCounters.$inferSelect
export type StreakRow = typeof soberStreaks.$inferSelect
type CounterOut = z.output<typeof SoberCounter>
type StreakOut = z.output<typeof SoberStreak>

/** A moment a little ahead of core's clock is "now": the widget's clock may run ahead of it. */
const AHEAD_SLACK_MS = 2 * 60_000
const YEAR_MS = 365.25 * 86_400_000

/** Every counter still kept, in the owner's order. */
export async function counters(ctx: PluginContext): Promise<CounterRow[]> {
  return await ctx.db
    .select()
    .from(soberCounters)
    .where(isNull(soberCounters.archivedAt))
    .orderBy(asc(soberCounters.sort), asc(soberCounters.createdAt))
}

/** These counters' streaks, each list oldest first: the last one is the open one. */
async function streaksOf(
  ctx: PluginContext,
  ids: readonly string[],
): Promise<Map<string, StreakRow[]>> {
  const by = new Map<string, StreakRow[]>(ids.map((id) => [id, []]))
  if (ids.length === 0) return by
  const rows = await ctx.db
    .select()
    .from(soberStreaks)
    .where(inArray(soberStreaks.counterId, [...ids]))
    .orderBy(asc(soberStreaks.startedAt), asc(soberStreaks.id))
  for (const r of rows) by.get(r.counterId)?.push(r)
  // The open one last, whatever its start: a date set back before an ended streak can't be saved,
  // but the order must never depend on it.
  for (const list of by.values())
    list.sort((a, b) => Number(a.endedAt === null) - Number(b.endedAt === null))
  return by
}

/** A counter's open streak and the one before it. */
function ends(
  row: CounterRow,
  list: readonly StreakRow[],
): { open: StreakRow; prev: StreakRow | undefined } {
  const open = list.at(-1)
  if (open?.endedAt !== null) {
    // Never written: every change keeps one open streak (the table's unique index holds it).
    throw new Error(`Sober counter ${row.id} has no open streak.`)
  }
  return { open, prev: list.at(-2) }
}

const names = (list: readonly CounterRow[]): string => list.map((c) => c.name).join(', ')

/** The counter a ref names (its id or its name); with none given, the only one. */
export async function resolveCounter(
  ctx: PluginContext,
  ref: string | undefined,
): Promise<CounterRow> {
  const list = await counters(ctx)
  const [only] = list
  if (only === undefined) {
    throw new ActionError(
      'no_counter',
      'There is no sober counter yet. Start one with a sober date.',
      404,
    )
  }
  if (ref === undefined) {
    if (list.length === 1) return only
    throw new ActionError('which_counter', `Which sober counter? Yours: ${names(list)}.`)
  }
  const key = normalize(ref)
  const found = list.find((c) => c.id === ref.trim()) ?? list.find((c) => normalize(c.name) === key)
  if (found === undefined) {
    throw new ActionError(
      'unknown_counter',
      `No sober counter called "${ref.trim()}". Yours: ${names(list)}.`,
      404,
    )
  }
  return found
}

/** "yesterday at 9:14 PM", "Mon, Dec 14 at 9:14 PM": a moment, on the owner's day it fell on. */
function when(ctx: PluginContext, iso: string): string {
  return momentWords(iso, ctx.dayOf(new Date(iso)), ctx.dayOf(), ctx.owner().timeZone)
}

/** The moment an input names, or now: never ahead of core's clock, never further back than kept. */
function momentOf(ctx: PluginContext, input: string | undefined, what: string): Date {
  const now = ctx.now()
  if (input === undefined) return now
  const t = new Date(input)
  if (t.getTime() > now.getTime() + AHEAD_SLACK_MS) {
    throw new ActionError('in_future', `${what} can't be in the future.`)
  }
  if (t.getTime() < now.getTime() - MAX_SOBER_YEARS * YEAR_MS) {
    throw new ActionError(
      'too_far_back',
      `${what} can be at most ${String(MAX_SOBER_YEARS)} years back.`,
    )
  }
  return t.getTime() > now.getTime() ? now : t
}

/** One streak as the board lists it. */
const toStreak = (s: StreakRow, now: Date): StreakOut => ({
  id: s.id,
  startedAt: s.startedAt,
  startDay: s.startDay,
  endedAt: s.endedAt,
  endDay: s.endDay,
  minutes: spanMinutes(s, now),
})

/** A counter as every door reads it: its state, the open streak, its numbers and its patterns. */
export function toCounter(
  ctx: PluginContext,
  row: CounterRow,
  list: readonly StreakRow[],
  now: Date,
): CounterOut {
  const { open, prev } = ends(row, list)
  const today = ctx.dayOf(now)
  const timeZone = ctx.owner().timeZone
  const minutes = spanMinutes(open, now)
  const stats = soberStats(list, now, today, open.confirmedAt === null)
  const byWeekday = resetsByWeekday(list)
  const byHour = Array.from({ length: 24 }, () => 0)
  for (const s of list) {
    if (s.endedAt === null) continue
    const h = hourOf(s.endedAt, timeZone)
    byHour[h] = (byHour[h] ?? 0) + 1
  }
  const next = nextMilestone(minutes)
  return {
    id: row.id,
    name: row.name,
    state: soberState({ startDay: open.startDay, confirmed: open.confirmedAt !== null }, today),
    since: open.startedAt,
    sinceDay: open.startDay,
    minutes,
    lastResetAt: prev?.endedAt ?? null,
    lastStreakMinutes: prev === undefined ? null : spanMinutes(prev, now),
    // Only the reset itself: once "still not sober" moved the start, the lapse is the owner's word.
    undoable: open.confirmedAt === null && prev?.endedAt === open.startedAt,
    next: {
      days: next.days,
      label: next.label,
      minutesLeft: next.minutesLeft,
      at: milestoneAt(open.startedAt, next.days).toISOString(),
    },
    stats,
    byWeekday,
    byHour,
    patterns: patternLines({ stats, byWeekday, byHour, currentMinutes: minutes }),
  }
}

/** Every counter, for quit-that.sober; with `streaks`, each one's list too (the newest kept). */
export async function soberViews(
  ctx: PluginContext,
): Promise<(CounterOut & { streaks: StreakOut[] })[]> {
  const list = await counters(ctx)
  const by = await streaksOf(
    ctx,
    list.map((c) => c.id),
  )
  const now = ctx.now()
  return list.map((row) => {
    const streaks = by.get(row.id) ?? []
    return {
      ...toCounter(ctx, row, streaks, now),
      streaks: streaks.slice(-MAX_SOBER_STREAKS).map((s) => toStreak(s, now)),
    }
  })
}

/** How a counter stands after a change, with the line that says what happened. */
async function result(ctx: PluginContext, row: CounterRow, message: string) {
  const list = (await streaksOf(ctx, [row.id])).get(row.id) ?? []
  return { counter: toCounter(ctx, row, list, ctx.now()), message }
}

async function load(ctx: PluginContext, row: CounterRow) {
  return ends(row, (await streaksOf(ctx, [row.id])).get(row.id) ?? [])
}

// ── The changes ─────────────────────────────────────────────────────────────────────────────

/** A new counter from a sober date (now when none is given), confirmed: the owner set it. */
export async function startCounter(
  ctx: PluginContext,
  input: { name?: string | undefined; at?: string | undefined },
) {
  const list = await counters(ctx)
  if (list.length >= MAX_SOBER_COUNTERS) {
    throw new ActionError(
      'too_many',
      `At most ${String(MAX_SOBER_COUNTERS)} sober counters. Remove one first.`,
    )
  }
  const name = squash(input.name ?? SOBER_DEFAULT_NAME)
  if (name === '') throw new ActionError('bad_name', 'A sober counter needs a name.')
  const taken = list.find((c) => normalize(c.name) === normalize(name))
  if (taken !== undefined) {
    throw new ActionError(
      'name_taken',
      `A sober counter called "${taken.name}" already runs. Set its sober date, or pick another name.`,
    )
  }
  const now = ctx.now()
  const iso = now.toISOString()
  const start = momentOf(ctx, input.at, 'A sober date')
  const row: CounterRow = {
    id: uuidv7(now),
    name,
    sort: Math.max(0, ...list.map((c) => c.sort + 1)),
    createdAt: iso,
    updatedAt: iso,
    archivedAt: null,
  }
  await ctx.db.batch([
    ctx.db.insert(soberCounters).values(row),
    ctx.db.insert(soberStreaks).values({
      id: uuidv7(now),
      counterId: row.id,
      startedAt: start.toISOString(),
      startDay: ctx.dayOf(start),
      confirmedAt: iso,
      createdAt: iso,
      updatedAt: iso,
    }),
  ])
  changed(ctx, null)
  ctx.log.info({ counter: row.id }, 'sober counter started')
  return await result(ctx, row, `Counting from ${when(ctx, start.toISOString())}.`)
}

/** Moves the open streak's start to the owner's date and confirms it; after the last reset only. */
export async function setDate(ctx: PluginContext, row: CounterRow, at: string) {
  const { open, prev } = await load(ctx, row)
  const start = momentOf(ctx, at, 'A sober date')
  if (prev?.endedAt != null && start.getTime() < Date.parse(prev.endedAt)) {
    throw new ActionError(
      'before_reset',
      `That is before the last reset (${when(ctx, prev.endedAt)}). Pick a later time.`,
    )
  }
  const iso = ctx.now().toISOString()
  await ctx.db
    .update(soberStreaks)
    .set({
      startedAt: start.toISOString(),
      startDay: ctx.dayOf(start),
      confirmedAt: open.confirmedAt ?? iso,
      updatedAt: iso,
    })
    .where(and(eq(soberStreaks.id, open.id), isNull(soberStreaks.endedAt)))
  // A date the owner set answers the open question.
  await ctx.alerts.resolve(soberCheck, row.id)
  changed(ctx, null)
  ctx.log.info({ counter: row.id }, 'sober date set')
  const done = await result(ctx, row, '')
  return {
    ...done,
    message: `Sober since ${when(ctx, done.counter.since)}: ${spanWords(done.counter.minutes)} so far.`,
  }
}

/**
 * A reset at `at` (now when not given). A confirmed streak ends and the next starts at that
 * moment, to be asked about tomorrow; with the question still open the start moves instead.
 */
export async function resetCounter(ctx: PluginContext, row: CounterRow, at?: string) {
  const { open } = await load(ctx, row)
  const t = momentOf(ctx, at, 'A reset')
  if (t.getTime() < Date.parse(open.startedAt)) {
    throw new ActionError(
      'before_start',
      `That is before this streak began (${when(ctx, open.startedAt)}).`,
    )
  }
  const now = ctx.now()
  const iso = now.toISOString()
  const moment = t.toISOString()
  const day = ctx.dayOf(t)
  if (open.confirmedAt === null) {
    await ctx.db
      .update(soberStreaks)
      .set({ startedAt: moment, startDay: day, updatedAt: iso })
      .where(and(eq(soberStreaks.id, open.id), isNull(soberStreaks.confirmedAt)))
    // The question is asked afresh the day after this moment.
    await ctx.alerts.resolve(soberCheck, row.id)
    changed(ctx, null)
    ctx.log.info({ counter: row.id }, 'sober lapse went on')
    return await result(
      ctx,
      row,
      `Still not sober: the count starts again from ${when(ctx, moment)}. It asks again tomorrow.`,
    )
  }
  const ran = spanMinutes({ ...open, endedAt: moment }, now)
  try {
    await ctx.db.batch([
      ctx.db
        .update(soberStreaks)
        .set({ endedAt: moment, endDay: day, updatedAt: iso })
        .where(and(eq(soberStreaks.id, open.id), isNull(soberStreaks.endedAt))),
      ctx.db.insert(soberStreaks).values({
        id: uuidv7(now),
        counterId: row.id,
        startedAt: moment,
        startDay: day,
        confirmedAt: null,
        createdAt: iso,
        updatedAt: iso,
      }),
    ])
  } catch (err) {
    // Two resets at once: the first ended the streak, and the index refused a second open one.
    const after = await load(ctx, row)
    if (after.open.id === open.id) throw err
    return await result(ctx, row, 'Already reset.')
  }
  ctx.emit(soberReset, { counterId: row.id, at: moment, day, streakDays: Math.floor(ran / 1440) })
  changed(ctx, null)
  ctx.log.info({ counter: row.id, days: Math.floor(ran / 1440) }, 'sober counter reset')
  const done = await result(ctx, row, '')
  // A reset dated on an earlier day is due its question already.
  const asks = done.counter.state === 'asking' ? 'it asks now' : 'tomorrow it asks'
  return {
    ...done,
    message: `Reset. That streak ran ${spanWords(ran)}. The count starts again from ${when(ctx, moment)}; ${asks} whether you are still not sober.`,
  }
}

/**
 * The answer to "Still not sober?": `sober` confirms the open streak from where it stands; not
 * sober moves its start to now. `pressed` is the alert's own button, whose answer ends the alert:
 * a resolve from here would wait on that press until it timed out.
 */
export async function answerCheck(
  ctx: PluginContext,
  row: CounterRow,
  sober: boolean,
  opts: { pressed?: boolean } = {},
) {
  const { open } = await load(ctx, row)
  if (open.confirmedAt !== null) {
    throw new ActionError(
      'not_asked',
      sober
        ? 'Nothing to answer: the counter is running.'
        : 'The counter is running. Reset it to say you are not sober.',
      409,
    )
  }
  const now = ctx.now()
  const iso = now.toISOString()
  await ctx.db
    .update(soberStreaks)
    .set(
      sober
        ? { confirmedAt: iso, updatedAt: iso }
        : { startedAt: iso, startDay: ctx.dayOf(now), updatedAt: iso },
    )
    .where(and(eq(soberStreaks.id, open.id), isNull(soberStreaks.confirmedAt)))
  if (opts.pressed !== true) await ctx.alerts.resolve(soberCheck, row.id)
  changed(ctx, null)
  ctx.log.info({ counter: row.id, sober }, 'sober check answered')
  const done = await result(ctx, row, '')
  return {
    ...done,
    message: sober
      ? `Sober since ${when(ctx, done.counter.since)}: ${spanWords(done.counter.minutes)} so far.`
      : 'OK. The count starts again from now, and it asks again tomorrow.',
  }
}

/** Takes the last reset back while nothing answered it: the streak it ended runs again. */
export async function undoReset(ctx: PluginContext, row: CounterRow) {
  const { open, prev } = await load(ctx, row)
  if (open.confirmedAt !== null || prev === undefined) {
    throw new ActionError('nothing_to_undo', 'There is no open reset to take back.', 409)
  }
  if (prev.endedAt !== open.startedAt) {
    throw new ActionError(
      'too_late',
      "That reset can't be taken back: you said you were still not sober after it.",
      409,
    )
  }
  const iso = ctx.now().toISOString()
  await ctx.db.batch([
    ctx.db
      .delete(soberStreaks)
      .where(and(eq(soberStreaks.id, open.id), isNull(soberStreaks.confirmedAt))),
    ctx.db
      .update(soberStreaks)
      .set({ endedAt: null, endDay: null, updatedAt: iso })
      .where(eq(soberStreaks.id, prev.id)),
  ])
  await ctx.alerts.resolve(soberCheck, row.id)
  changed(ctx, null)
  ctx.log.info({ counter: row.id }, 'sober reset taken back')
  const done = await result(ctx, row, '')
  return { ...done, message: `Taken back. Still sober since ${when(ctx, done.counter.since)}.` }
}

export async function renameCounter(ctx: PluginContext, row: CounterRow, to: string) {
  const name = squash(to)
  if (name === '') throw new ActionError('bad_name', 'A sober counter needs a name.')
  const taken = (await counters(ctx)).find(
    (c) => c.id !== row.id && normalize(c.name) === normalize(name),
  )
  if (taken !== undefined) {
    throw new ActionError('name_taken', `Another sober counter is called "${taken.name}".`)
  }
  const iso = ctx.now().toISOString()
  await ctx.db
    .update(soberCounters)
    .set({ name, updatedAt: iso })
    .where(eq(soberCounters.id, row.id))
  changed(ctx, null)
  return await result(ctx, { ...row, name }, `Renamed to ${name}.`)
}

export async function archiveCounter(
  ctx: PluginContext,
  row: CounterRow,
): Promise<{ counterId: string }> {
  const iso = ctx.now().toISOString()
  await ctx.db
    .update(soberCounters)
    .set({ archivedAt: iso, updatedAt: iso })
    .where(eq(soberCounters.id, row.id))
  await ctx.alerts.resolve(soberCheck, row.id)
  changed(ctx, null)
  ctx.log.info({ counter: row.id }, 'sober counter archived')
  return { counterId: row.id }
}

// ── A held change in words (#1117) ──────────────────────────────────────────────────────────

/** The counter's name for a ref, as the owner knows it; the ref itself when none matches. */
async function nameOf(ctx: PluginContext, ref: string | undefined): Promise<string> {
  try {
    return (await resolveCounter(ctx, ref)).name
  } catch {
    return ref?.trim() ?? 'the sober counter'
  }
}

export const startLine = (
  ctx: PluginContext,
  input: { name?: string | undefined; at?: string | undefined },
): string =>
  `Start a sober counter called ${squash(input.name ?? SOBER_DEFAULT_NAME)}, counting from ${input.at === undefined ? 'now' : when(ctx, input.at)}`

export const dateLine = async (
  ctx: PluginContext,
  input: { counter?: string | undefined; at: string },
) => `Set the sober date of ${await nameOf(ctx, input.counter)} to ${when(ctx, input.at)}`

export const resetLine = async (
  ctx: PluginContext,
  input: { counter?: string | undefined; at?: string | undefined },
) =>
  `Reset the sober counter ${await nameOf(ctx, input.counter)}${input.at === undefined ? '' : `, as of ${when(ctx, input.at)}`}`

export const answerLine = async (
  ctx: PluginContext,
  input: { counter?: string | undefined; sober: boolean },
) =>
  `${await nameOf(ctx, input.counter)}: ${input.sober ? 'sober again, the count keeps running' : 'still not sober, the count starts again from now'}`

export const undoResetLine = async (ctx: PluginContext, input: { counter?: string | undefined }) =>
  `Take back the last reset of ${await nameOf(ctx, input.counter)}`

// ── The question, the day after a reset ─────────────────────────────────────────────────────

export const soberCheck = defineAlert({
  name: 'quit-that.soberCheck',
  title: 'Still not sober?',
  description:
    'Sent the day after you reset a sober counter, and each day after a "yes", to ask whether you are still not sober.',
  options: z.object({
    hour: z
      .number()
      .int()
      .min(0)
      .max(23)
      .default(9)
      .describe('The hour of the day the question is sent, 0 to 23'),
  }),
  onButton: async ({ key, button }, ctx) => {
    const row = (await counters(ctx)).find((c) => c.id === key)
    if (row === undefined) return { text: "That sober counter isn't kept any more.", resolve: true }
    if (button !== 'yes' && button !== 'no') {
      return { text: "That button isn't one of this question's.", resolve: true }
    }
    try {
      const done = await answerCheck(ctx, row, button === 'no', { pressed: true })
      return { text: `**${row.name}**: ${done.message}`, resolve: true }
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      return { text: err.message, resolve: true }
    }
  },
})

/** The alert's words: what the count runs from, then the question. */
function questionText(ctx: PluginContext, row: CounterRow, c: CounterOut): string {
  const from = when(ctx, c.since)
  return `**${row.name}**: ${c.undoable ? 'reset' : 'not sober'} ${from}. ${STILL_QUESTION}`
}

/**
 * The quit-that.soberChecks job's work, every 5 minutes: each counter whose question is due gets
 * the alert once its hour has come (core keeps one open per counter, so an unanswered one is never
 * sent twice), and the first tick of a day that finds one due says so to the widgets, whose card
 * and body then show the question. `asked` and `told` are the job's memory for the day.
 */
export async function askDue(
  ctx: PluginContext,
  memory: { asked: Set<string>; told: Set<string> },
): Promise<void> {
  const now = ctx.now()
  const today = ctx.dayOf(now)
  for (const set of [memory.asked, memory.told]) {
    for (const k of set) if (!k.startsWith(`${today} `)) set.delete(k)
  }
  const list = await counters(ctx)
  if (list.length === 0) return
  const by = await streaksOf(
    ctx,
    list.map((c) => c.id),
  )
  const due = list.flatMap((row) => {
    const c = toCounter(ctx, row, by.get(row.id) ?? [], now)
    return c.state === 'asking' ? [{ row, c }] : []
  })
  if (due.length === 0) return
  if (due.some(({ row }) => !memory.told.has(`${today} ${row.id}`))) {
    for (const { row } of due) memory.told.add(`${today} ${row.id}`)
    changed(ctx, null)
  }
  const { hour } = await ctx.alerts.options(soberCheck)
  if (minuteOfDay(now, ctx.owner().timeZone) < hour * 60) return
  for (const { row, c } of due) {
    // By the start it asks about: a reset later the same day is a question of its own.
    const key = `${today} ${row.id} ${c.since}`
    if (memory.asked.has(key)) continue
    const status = await ctx.alerts.raise(soberCheck, row.id, {
      text: questionText(ctx, row, c),
      buttons: [
        [
          { text: STILL_YES, id: 'yes' },
          { text: STILL_NO, id: 'no' },
        ],
      ],
    })
    // Sent, or still open from an earlier day: either way it is asked. Anything else (the bot is
    // off, Telegram refused it) is tried again at the next tick.
    if (status === 'sent' || status === 'open') memory.asked.add(key)
    ctx.log.info({ counter: row.id, status }, 'sober check')
  }
}

// ── The glance line and the daily line ──────────────────────────────────────────────────────

/** The `line` view with a counter: the first one's clock and numbers; null with none. */
export async function soberLine(ctx: PluginContext): Promise<LineGlance | null> {
  const [first] = await soberViews(ctx)
  if (first === undefined) return null
  if (first.state === 'asking') {
    return { value: STILL_QUESTION, state: `${first.name}: answer in Quit That`, tone: 'warn' }
  }
  if (first.state === 'waiting') {
    return {
      value: `${spanWords(first.minutes)} since the reset`,
      state: 'Tomorrow it asks whether you are still not sober',
      tone: 'neutral',
    }
  }
  return {
    value: `Sober ${spanWords(first.minutes)}`,
    state: `${statsLine(first.stats)} · ${nextLine(first.minutes)}`,
    tone: 'neutral',
  }
}

/**
 * What the counters add to a day's line: "Sober 12 days." on a day inside a streak, "Sober counter
 * reset after 12 days." on a day one ended; a counter's name leads its words when there are
 * several. Null with no counter, and on a day that says nothing: before the first sober date, the
 * day a streak began, or a day inside a streak whose day-after question is still unanswered (a
 * stored line would keep "sober" for a day nobody confirmed).
 */
export async function soberDayWords(day: string, ctx: PluginContext): Promise<string | null> {
  const list = await counters(ctx)
  if (list.length === 0) return null
  const by = await streaksOf(
    ctx,
    list.map((c) => c.id),
  )
  const whole = (from: string, to: string) =>
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
  const parts = list.flatMap((row) => {
    const streaks = by.get(row.id) ?? []
    const lead = list.length > 1 ? `${row.name}: ` : ''
    const ended = streaks.find((s) => s.endDay === day)
    if (ended !== undefined) {
      const ran = whole(ended.startDay, day)
      return [`${lead}${lead === '' ? 'Sober' : 'sober'} counter reset after ${dayCount(ran)}.`]
    }
    const inside = streaks.find(
      (s) => s.confirmedAt !== null && s.startDay < day && (s.endDay === null || s.endDay > day),
    )
    if (inside === undefined) return []
    return [`${lead}${lead === '' ? 'Sober' : 'sober'} ${dayCount(whole(inside.startDay, day))}.`]
  })
  return parts.length === 0 ? null : parts.join(' ')
}

// ── /sober ──────────────────────────────────────────────────────────────────────────────────

const ID = '([0-9a-f-]{36})'
const VERB = new RegExp(`^(reset|reset!|yes|no|undo) ${ID}$`)

/** One counter's lines for /sober. */
function statusText(ctx: PluginContext, c: CounterOut): string {
  const since = when(ctx, c.since)
  if (c.state === 'asking') {
    return `**${c.name}**: ${spanWords(c.minutes)} since ${since}. ${STILL_QUESTION}`
  }
  if (c.state === 'waiting') {
    return `**${c.name}**: reset, ${spanWords(c.minutes)} ago. Tomorrow it asks whether you are still not sober.`
  }
  return `**${c.name}**: sober ${spanWords(c.minutes)}, since ${since}.\n${statsLine(c.stats)} · next: ${nextLine(c.minutes)}`
}

/** ↩ Undo under a reply, while the counter's last reset can still be taken back. */
const undoButton = (c: CounterOut): Pick<CommandReply, 'buttons'> =>
  c.undoable ? { buttons: [[{ text: '↩ Undo', command: `/sober undo ${c.id}` }]] } : {}

/**
 * `/sober`: every counter with its clock, numbers and next milestone, with no AI. Its buttons
 * carry ids only: Reset asks once more before it resets, a counter that is asking offers the
 * question's two answers, and one reset today offers Undo.
 */
export const soberCommand = defineCommand({
  command: 'sober',
  description: 'Quit That: your sober counter, its numbers and the next milestone.',
  run: async (arg, ctx): Promise<CommandReply> =>
    await answering(async () => {
      const m = VERB.exec(arg.trim())
      if (m !== null) {
        const [, verb = '', id = ''] = m
        const row = (await counters(ctx)).find((c) => c.id === id)
        if (row === undefined) return { text: "That sober counter isn't kept any more." }
        if (verb === 'reset' || verb === 'reset!') {
          // An old button pressed again: a reset of a reset would move its start and lose Undo.
          const c = (await result(ctx, row, '')).counter
          if (c.state !== 'sober') {
            return { text: `**${row.name}** is already reset.`, ...undoButton(c) }
          }
        }
        if (verb === 'reset') {
          const c = (await result(ctx, row, '')).counter
          return {
            text: `Reset **${row.name}** now? It ends a streak of ${spanWords(c.minutes)}.`,
            buttons: [
              [
                { text: 'Yes, reset', command: `/sober reset! ${row.id}` },
                { text: 'Cancel', command: '/sober' },
              ],
            ],
          }
        }
        if (verb === 'reset!') {
          const done = await resetCounter(ctx, row)
          return { text: `**${row.name}**: ${done.message}`, ...undoButton(done.counter) }
        }
        if (verb === 'undo')
          return { text: `**${row.name}**: ${(await undoReset(ctx, row)).message}` }
        return { text: `**${row.name}**: ${(await answerCheck(ctx, row, verb === 'no')).message}` }
      }
      const list = await soberViews(ctx)
      if (list.length === 0) {
        return { text: 'No sober counter yet. Start one in Quit That, or tell me your sober date.' }
      }
      return {
        text: list.map((c) => statusText(ctx, c)).join('\n\n'),
        buttons: list.flatMap((c) => {
          const named = list.length > 1 ? ` ${c.name}` : ''
          if (c.state === 'sober') {
            return [[{ text: `Reset${named}`, command: `/sober reset ${c.id}` }]]
          }
          if (c.state === 'asking') {
            return [
              [
                { text: STILL_YES, command: `/sober yes ${c.id}` },
                { text: STILL_NO, command: `/sober no ${c.id}` },
              ],
            ]
          }
          // The day of a reset: nothing is asked yet, and the reset can still be taken back.
          return c.undoable ? [[{ text: `↩ Undo${named}`, command: `/sober undo ${c.id}` }]] : []
        }),
      }
    }),
})
