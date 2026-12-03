// Weight's reads and its writes: the weigh-in, shared by weight.log and /weight (#680), so one
// saved either way gets the same checks, the same row, the same timeline day (#105), the same
// export and the same two events; and the goal weight. Logs carry counts and states only, never
// weights.
import { ActionError, type PluginContext } from '@silas/sdk'
import { asc, eq } from 'drizzle-orm'
import { logged, updated } from '../contract.ts'
import { LOG_FILE, renderLog, type WeightRow } from './csv.ts'
import { entries, goal } from './schema.ts'
import * as stats from './stats.ts'
import { afterSave } from './timeline.ts'

const MIN_LBS = 50
const MAX_LBS = 700
/** The goal table's one row. */
const GOAL_ID = 1

export const unitOf = (ctx: PluginContext) => ctx.owner().units.weight

/** "2026-11-03T07:12:34.567+01:00": local time in the zone, as v0.1's hub writes logged_at. */
export function localIso(at: Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(at)
      .map((p) => [p.type, p.value]),
  )
  const local = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`
  const offset = Math.round(
    (Date.parse(`${local}Z`) - Math.floor(at.getTime() / 1000) * 1000) / 60_000,
  )
  const pad = (n: number) => String(Math.floor(Math.abs(n))).padStart(2, '0')
  const ms = String(at.getUTCMilliseconds()).padStart(3, '0')
  return `${local}.${ms}${offset < 0 ? '-' : '+'}${pad(offset / 60)}:${pad(offset % 60)}`
}

export async function readRows(ctx: PluginContext): Promise<WeightRow[]> {
  const rows = await ctx.db.select().from(entries).orderBy(asc(entries.day))
  return rows.map((r) => ({ day: r.day, lbs: r.lbs, loggedAt: r.loggedAtText }))
}

const loggedAtUtc = async (ctx: PluginContext) => {
  const rows = await ctx.db.select({ day: entries.day, at: entries.loggedAt }).from(entries)
  const utc = new Map(rows.map((r) => [r.day, r.at]))
  return (row: WeightRow) => utc.get(row.day) ?? null
}

/** The file in every export folder, in v0.1's format. */
export async function exportLog(ctx: PluginContext): Promise<void> {
  const results = await ctx.exports.write(LOG_FILE, renderLog(await readRows(ctx)))
  const failed = results.filter((r) => r.status === 'failed')
  const log = failed.length > 0 ? ctx.log.warn.bind(ctx.log) : ctx.log.info.bind(ctx.log)
  log({ results: results.map((r) => `${String(r.folder)}:${r.status}`) }, 'exported weight log')
}

/** The goal weight as stored; null when none is set. */
export async function readGoal(ctx: PluginContext): Promise<stats.GoalRow | null> {
  const [row] = await ctx.db.select().from(goal).limit(1)
  return row === undefined ? null : { lbs: row.lbs, fromLbs: row.fromLbs }
}

export async function dashboardOf(ctx: PluginContext) {
  return {
    ...stats.dashboard(await readRows(ctx), {
      today: ctx.dayOf(),
      unit: unitOf(ctx),
      loggedAtUtc: await loggedAtUtc(ctx),
      goal: await readGoal(ctx),
    }),
    updatedAt: ctx.now().toISOString(),
  }
}

const outOfRange = (unit: 'kg' | 'lb') => {
  const range =
    unit === 'lb'
      ? '50 and 700 lbs'
      : `${stats.toUnit(MIN_LBS, 'kg').toFixed(1)} and ${stats.toUnit(MAX_LBS, 'kg').toFixed(1)} kg`
  return new ActionError('out_of_range', `Weight must be between ${range}`)
}

/**
 * A held goal in words: "Set the goal weight to 190 lb", with what it replaces, or "Clear the
 * goal weight" with what it was. The weight is said as given, so the line says all the input
 * holds.
 */
export async function goalLine(
  ctx: PluginContext,
  { weight }: { weight: number | null },
): Promise<string> {
  const unit = unitOf(ctx)
  const prev = await readGoal(ctx)
  const was = prev === null ? null : `${String(stats.toUnit(prev.lbs, unit))} ${unit}`
  if (weight === null)
    return was === null ? 'Clear the goal weight' : `Clear the goal weight (${was})`
  return `Set the goal weight to ${String(weight)} ${unit}${was === null ? '' : `, in place of ${was}`}`
}

/**
 * Sets the goal weight in the owner's unit, or clears it with null: weight.setGoal's body. It
 * keeps beside it where the owner stood then, by the measure the goal is held against (the
 * 7-day average, or the latest weigh-in when the last 7 days have none), which says whether
 * the way to the goal is down or up. Throws `out_of_range` before it writes anything.
 */
export async function saveGoal(
  ctx: PluginContext,
  { weight }: { weight: number | null },
): Promise<{ unit: 'kg' | 'lb'; goal: number | null; replaced?: number }> {
  const unit = unitOf(ctx)
  const prev = await readGoal(ctx)
  const replaced = prev === null ? {} : { replaced: stats.toUnit(prev.lbs, unit) }
  const rows = await readRows(ctx)
  const now = ctx.now()
  if (weight === null) {
    await ctx.db.delete(goal).where(eq(goal.id, GOAL_ID))
  } else {
    const lbs = stats.toLbs(weight, unit)
    if (!(lbs >= MIN_LBS && lbs <= MAX_LBS)) throw outOfRange(unit)
    const fromLbs = stats.average7(rows, ctx.dayOf(), 'lb')?.weight ?? rows.at(-1)?.lbs ?? null
    const set = { lbs, fromLbs, setAt: now.toISOString() }
    await ctx.db
      .insert(goal)
      .values({ id: GOAL_ID, ...set })
      .onConflictDoUpdate({ target: goal.id, set })
  }
  ctx.log.info({ cleared: weight === null, replaced: prev !== null }, 'goal weight saved')
  ctx.emit(updated, { at: now.toISOString(), count: rows.length })
  return {
    unit,
    goal: weight === null ? null : stats.toUnit(stats.toLbs(weight, unit), unit),
    ...replaced,
  }
}

/** What weight.log and /weight are given: the weight in the owner's unit, and its day. */
interface WeighIn {
  weight: number
  /** Its day; today when absent. */
  date?: string | undefined
  /** Replace the weigh-in a past day already has (#1398); today's is replaced without it. */
  replace?: boolean | undefined
}

/**
 * Whether a weigh-in for `day` keeps the one that day has (#1398): a past day's stays unless the
 * call says to replace it, so a reading meant for today can't overwrite the day before's. Today's
 * is replaced without asking (#1144).
 */
const keepsPast = (day: string, today: string, replace: boolean | undefined) =>
  day < today && replace !== true

/**
 * A held weigh-in in words (#1117): "Log 180.4 lb for today", or "for 2026-03-02", and what it
 * replaces when that day has one, or that it saves nothing when a past day's stays (#1398). The
 * weight is said as given, so the line says all the input holds.
 */
export async function weighInLine(
  ctx: PluginContext,
  { weight, date, replace }: WeighIn,
): Promise<string> {
  const unit = unitOf(ctx)
  const today = ctx.dayOf()
  const day = date ?? today
  const on = date === undefined ? 'today' : date === today ? `today, ${date}` : date
  const line = `Log ${String(weight)} ${unit} for ${on}`
  const prev = (await readRows(ctx)).find((r) => r.day === day)
  if (prev === undefined) return line
  const was = `${String(stats.toUnit(prev.lbs, unit))} ${unit}`
  return keepsPast(day, today, replace)
    ? `${line}: it already has ${was}, so this saves nothing`
    : `${line}, in place of ${was}`
}

/**
 * Saves a weigh-in in the owner's unit, for `date` or today: weight.log's body, and /weight's.
 * It replaces today's; a past day's only with `replace` (#1398). Throws `out_of_range`,
 * `future_date` or `day_has_weigh_in` before it writes anything.
 */
export async function saveWeighIn(
  ctx: PluginContext,
  { weight, date, replace }: WeighIn,
): Promise<{
  unit: 'kg' | 'lb'
  saved: { date: string; weight: number }
  replaced?: number
  streak: number
  avg7?: number
  avg7Change?: number
}> {
  const unit = unitOf(ctx)
  const lbs = stats.toLbs(weight, unit)
  if (!(lbs >= MIN_LBS && lbs <= MAX_LBS)) throw outOfRange(unit)
  const today = ctx.dayOf()
  const day = date ?? today
  if (day > today) {
    throw new ActionError('future_date', 'Date must be YYYY-MM-DD and not in the future')
  }
  const rows = await readRows(ctx)
  const prev = rows.find((r) => r.day === day)
  if (prev !== undefined && keepsPast(day, today, replace)) {
    // Its weigh-in goes back to Silas, so it can ask; the log line carries none (host.ts).
    throw new ActionError(
      'day_has_weigh_in',
      `${day} already has a weigh-in, ${String(stats.toUnit(prev.lbs, unit))} ${unit}, so nothing was saved. A past day's weigh-in is replaced only with replace: true, when the owner's message named that day or the owner said yes.`,
      409,
      `To change it, tell Silas to replace ${day}'s weigh-in.`,
    )
  }
  const now = ctx.now()
  const loggedAt = localIso(now, ctx.owner().timeZone)
  await ctx.db
    .insert(entries)
    .values({ day, lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt })
    .onConflictDoUpdate({
      target: entries.day,
      set: { lbs, loggedAt: now.toISOString(), loggedAtText: loggedAt },
    })
  ctx.log.info({ replaced: prev !== undefined }, 'weigh-in saved')
  // The day's rows on the shared timeline (#105), rewritten from the row just saved.
  await afterSave(ctx, day)
  await exportLog(ctx)
  ctx.emit(updated, {
    at: now.toISOString(),
    count: rows.length + (prev === undefined ? 1 : 0),
  })
  ctx.emit(logged, { day, replaced: prev !== undefined, at: now.toISOString() })
  const after = [...rows.filter((r) => r.day !== day), { day, lbs, loggedAt }]
  return {
    unit,
    saved: { date: day, weight: stats.toUnit(lbs, unit) },
    ...(prev === undefined ? {} : { replaced: stats.toUnit(prev.lbs, unit) }),
    streak: stats.streakOf(after, today),
    ...stats.average7Change(after, today, unit),
  }
}
