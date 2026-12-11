// Quit That's data: habits and their entries in core's database (the only copy, ADR-0013), how a
// habit is found from a name, an alias or an id, and the changes the actions and the Telegram
// command share. Every change emits quit-that.updated, so the widget follows live, and each
// decision logged emits quit-that.logged for other portals (ADR-0026). Logs carry
// habit ids and counts only, never names.
import { ActionError, type PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, gte, inArray, isNull, lte } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { randomBytes } from 'node:crypto'
import type { z } from 'zod'
import {
  MAX_ALIASES,
  MAX_BACKDATE_DAYS,
  MAX_HABITS,
  MAX_PRESETS,
  MAX_UNDOABLE,
  UNDO_MINUTES,
  checkedIn,
  logged,
  updated,
  type Easing,
  type Habit,
  type PlanSettings,
  type Status,
  type Undoable,
} from '../contract.ts'
import { amountOf, amountsByDay, tidy, totalsByDay } from './amount.ts'
import { daysFor } from './decay.ts'
import { addDays, dayRange, minuteOfDay } from './days.ts'
import { easingFor } from './easing.ts'
import { itemsOf, pickEvidence } from './evidence.ts'
import { factsOf, pickLine, remember, type Facts } from './inspiration.ts'
import { byName, normalize, tidyName } from './names.ts'
import { habitStatus, type EntryRow } from './pattern.ts'
import { planFor } from './plan.ts'
import {
  checkTaken,
  defaultSize,
  doseAt,
  findProduct,
  presetsOf,
  presetWrites,
  productsOf,
} from './products.ts'
import { entries, habits, type BenefitRow, type PresetRow } from './schema.ts'
import { keepDays, keepFrom, keepHabit, keepUnpriced } from './timeline.ts'

export { normalize } from './names.ts'

export type HabitRow = typeof habits.$inferSelect
type Plan = z.output<typeof PlanSettings>
/** Some parts of a plan, as a partial zod input gives them: a missing part is undefined. */
type PlanPatch = { [K in keyof Plan]?: Plan[K] | undefined }

export const DEFAULT_PLAN: Plan = {
  mode: 'step-down',
  startLimit: null,
  goal: 0,
  stepBy: 1,
  stepEveryDays: 7,
}

/**
 * `base` with the parts the patch gives; null is a start limit ("measure first"), not a gap. The
 * other parts stay while a habit is tracked only (#1357), so switching back restores them.
 */
function withPlan(base: Plan, patch: PlanPatch = {}): Plan {
  return {
    mode: patch.mode ?? base.mode,
    startLimit: patch.startLimit === undefined ? base.startLimit : patch.startLimit,
    goal: patch.goal ?? base.goal,
    stepBy: patch.stepBy ?? base.stepBy,
    stepEveryDays: patch.stepEveryDays ?? base.stepEveryDays,
  }
}

/** The window of entries a status needs: the averages look 14 days back. */
const STATUS_DAYS = 15

export const newId = (): string => randomBytes(4).toString('hex')
export const newCheckInId = (): string => randomBytes(6).toString('base64url')

export function changed(ctx: PluginContext, habitId: string | null): void {
  ctx.emit(updated, { at: ctx.now().toISOString(), habitId })
}

/** A check-in was opened for a habit (#514): it resolves the habit's cue before its usual hours. */
export function checkedInOn(ctx: PluginContext, habitId: string): void {
  ctx.emit(checkedIn, { habitId, at: ctx.now().toISOString() })
}

/**
 * Every habit still tracked, in the owner's order. A row's `presets` are its first five products
 * at their default size (#1356), never the old column, so every reader of presets (the buttons,
 * the size of "one more") reads the products.
 */
export async function active(ctx: PluginContext): Promise<HabitRow[]> {
  return await withPresets(
    ctx,
    await ctx.db
      .select()
      .from(habits)
      .where(isNull(habits.archivedAt))
      .orderBy(asc(habits.sort), asc(habits.createdAt)),
  )
}

/** These habits, archived ones too, in the owner's order, with their presets as active() has. */
export async function habitsByIds(ctx: PluginContext, ids: readonly string[]): Promise<HabitRow[]> {
  if (ids.length === 0) return []
  return await withPresets(
    ctx,
    await ctx.db
      .select()
      .from(habits)
      .where(inArray(habits.id, [...ids]))
      .orderBy(asc(habits.sort), asc(habits.createdAt)),
  )
}

/** Rows with their presets read from their products (#1356). */
async function withPresets(ctx: PluginContext, rows: HabitRow[]): Promise<HabitRow[]> {
  const list = await productsOf(
    ctx,
    rows.map((r) => r.id),
  )
  return rows.map((r) => ({
    ...r,
    presets: presetsOf(
      list.filter((p) => p.habitId === r.id),
      r.amountUnit,
    ),
  }))
}

/**
 * The tracked habit with this id, name or alias, if any. An exact name or alias wins; then a
 * singular or plural form of the ref finds a habit, but only when exactly one habit has it.
 */
export async function find(ctx: PluginContext, ref: string): Promise<HabitRow | undefined> {
  const list = await active(ctx)
  return list.find((h) => h.id === ref.trim()) ?? byName(list, ref)
}

export async function resolve(ctx: PluginContext, ref: string): Promise<HabitRow> {
  const found = await find(ctx, ref)
  if (found !== undefined) return found
  const names = (await active(ctx)).map((h) => h.name)
  throw new ActionError(
    'unknown_habit',
    names.length === 0
      ? 'There are no habits yet. Add one in the Quit That widget.'
      : `No habit called "${ref.trim()}". Yours: ${names.join(', ')}.`,
    404,
  )
}

export function toHabit(row: HabitRow): z.input<typeof Habit> {
  return {
    id: row.id,
    name: row.name,
    aliases: row.aliases,
    plan: planOf(row),
    planStart: row.planStart,
    benefits: row.benefits,
    freshAi: row.freshAi,
    wakeStart: row.wakeStart,
    wakeEnd: row.wakeEnd,
    amountUnit: row.amountUnit,
    presets: row.presets,
    limitBy: row.limitBy,
    easingLine: row.easingLine,
    cueBefore: row.cueBefore,
    cueLadder: row.cueLadder,
    byPotency: row.byPotency,
    halfLifeMinutes: row.halfLifeMinutes,
  }
}

/** A unit label, trimmed; empty is none. */
const cleanUnit = (unit: string | null): string | null => {
  const t = tidyName(unit ?? '')
  return t === '' ? null : t
}

/** Presets with trimmed names, none empty and no two alike (a log names one by its name). */
function checkPresets(presets: readonly PresetRow[]): PresetRow[] {
  if (presets.length > MAX_PRESETS) {
    throw new ActionError('bad_presets', `At most ${String(MAX_PRESETS)} presets.`)
  }
  const keys = new Set<string>()
  return presets.map((p) => {
    const name = tidyName(p.name)
    const key = normalize(name)
    if (key === '') throw new ActionError('bad_presets', 'A preset needs a name.')
    if (keys.has(key)) throw new ActionError('bad_presets', 'Two presets cannot share a name.')
    keys.add(key)
    return { name, amount: p.amount }
  })
}

/** The waking window a new habit's pacing uses: 07:00 to 23:00 in the owner's day. */
export const DEFAULT_WAKE = { start: 420, end: 1380 }

/** A waking window, with the ends the patch gives; it must start before it ends. */
function withWake(
  base: { wakeStart: number; wakeEnd: number },
  patch: { wakeStart?: number | undefined; wakeEnd?: number | undefined },
): { wakeStart: number; wakeEnd: number } {
  const wakeStart = patch.wakeStart ?? base.wakeStart
  const wakeEnd = patch.wakeEnd ?? base.wakeEnd
  if (wakeStart >= wakeEnd)
    throw new ActionError('bad_window', 'The day must start before it ends.')
  return { wakeStart, wakeEnd }
}

/**
 * A name and aliases, cleaned and checked against every other tracked habit's and every active
 * product's (#1356): one name means one thing across both. A name the habit already holds
 * (`held`) is never refused, so one shared since before products doesn't block a save.
 */
async function cleanNames(
  ctx: PluginContext,
  name: string,
  aliases: readonly string[],
  self: string | null,
  held: readonly string[] = [],
): Promise<{ name: string; aliases: string[] }> {
  const clean = tidyName(name)
  if (normalize(clean) === '') throw new ActionError('bad_name', 'The name is empty.')
  const keys = new Set([normalize(clean)])
  const kept: string[] = []
  for (const alias of aliases) {
    const a = tidyName(alias)
    const key = normalize(a)
    if (key === '' || keys.has(key)) continue
    keys.add(key)
    kept.push(a)
  }
  if (kept.length > MAX_ALIASES) {
    throw new ActionError('too_many_aliases', `At most ${String(MAX_ALIASES)} aliases.`)
  }
  await checkTaken(ctx, keys, self === null ? null : { habitId: self }, held)
  return { name: clean, aliases: kept }
}

/** A habit's plan settings, from its row. */
export const planOf = (row: HabitRow): Plan => ({
  mode: row.planMode,
  startLimit: row.startLimit,
  goal: row.goal,
  stepBy: row.stepBy,
  stepEveryDays: row.stepEveryDays,
})

/** A plan as the row's columns. */
const planColumns = ({ mode, ...parts }: Plan) => ({ planMode: mode, ...parts })

function checkPlan(plan: Plan): Plan {
  if (plan.startLimit !== null && plan.goal > plan.startLimit) {
    throw new ActionError('bad_plan', 'The goal must be at or below the starting limit.')
  }
  return plan
}

export async function create(
  ctx: PluginContext,
  input: {
    name: string
    aliases?: readonly string[]
    plan?: PlanPatch
    wakeStart?: number
    wakeEnd?: number
    amountUnit?: string | null
    presets?: readonly PresetRow[]
    limitBy?: 'uses' | 'amount'
    byPotency?: boolean
    halfLifeMinutes?: number | null
  },
): Promise<HabitRow> {
  const list = await active(ctx)
  if (list.length >= MAX_HABITS) {
    throw new ActionError('too_many', `At most ${String(MAX_HABITS)} habits at a time.`, 409)
  }
  const names = await cleanNames(ctx, input.name, input.aliases ?? [], null)
  const plan = checkPlan(withPlan(DEFAULT_PLAN, input.plan))
  const wake = withWake({ wakeStart: DEFAULT_WAKE.start, wakeEnd: DEFAULT_WAKE.end }, input)
  const presets = checkPresets(input.presets ?? [])
  const row: HabitRow = {
    id: newId(),
    ...names,
    sort: Math.max(0, ...list.map((h) => h.sort + 1)),
    ...planColumns(plan),
    planStart: ctx.dayOf(),
    benefits: [],
    freshAi: false,
    ...wake,
    amountUnit: cleanUnit(input.amountUnit ?? null),
    // The old column stays empty: presets are products (#1356).
    presets: [],
    limitBy: input.limitBy ?? 'uses',
    easingLine: true,
    cueBefore: false,
    cueLadder: 'message',
    byPotency: input.byPotency ?? false,
    halfLifeMinutes: input.halfLifeMinutes ?? null,
    recentLines: [],
    createdAt: ctx.now().toISOString(),
    archivedAt: null,
  }
  // The habit and the products its presets make land together.
  const own = { id: row.id, amountUnit: row.amountUnit, names: [names.name, ...names.aliases] }
  await ctx.db.batch([
    ctx.db.insert(habits).values(row),
    ...(await presetWrites(ctx, own, presets)),
  ])
  ctx.log.info(
    {
      habit: row.id,
      measuring: plan.startLimit === null,
      tracking: plan.mode === 'track',
      products: presets.length,
    },
    'habit added',
  )
  // Tracked from today (#105): its first day reads 0 until something is logged.
  await keepDays(ctx, [row.planStart])
  changed(ctx, row.id)
  return { ...row, presets: presetsOf(await productsOf(ctx, [row.id]), row.amountUnit) }
}

export async function update(
  ctx: PluginContext,
  row: HabitRow,
  input: {
    name?: string
    aliases?: readonly string[]
    plan?: PlanPatch
    freshAi?: boolean
    benefits?: BenefitRow[]
    wakeStart?: number
    wakeEnd?: number
    amountUnit?: string | null
    presets?: readonly PresetRow[]
    limitBy?: 'uses' | 'amount'
    easingLine?: boolean
    cueBefore?: boolean
    cueLadder?: 'message' | 'cue'
    byPotency?: boolean
    halfLifeMinutes?: number | null
  },
): Promise<HabitRow> {
  const next: HabitRow = { ...row }
  if (input.name !== undefined || input.aliases !== undefined) {
    Object.assign(
      next,
      await cleanNames(ctx, input.name ?? row.name, input.aliases ?? row.aliases, row.id, [
        row.name,
        ...row.aliases,
      ]),
    )
  }
  // A plan change, a switch to or from tracking only (#1357) too, restarts the plan from today.
  if (input.plan !== undefined) {
    const plan = checkPlan(withPlan(planOf(row), input.plan))
    Object.assign(next, planColumns(plan), { planStart: ctx.dayOf() })
  }
  // The waking window only paces the day: changing it keeps the plan and its start.
  const wakeChanged = input.wakeStart !== undefined || input.wakeEnd !== undefined
  if (wakeChanged) Object.assign(next, withWake(row, input))
  // The unit and the presets keep the plan; what the limit counts changes what its numbers mean,
  // so a change of it restarts the plan from today, as a plan change does.
  if (input.amountUnit !== undefined) next.amountUnit = cleanUnit(input.amountUnit)
  // Presets add or re-dose products by name, never archive one (#1356).
  const presets = input.presets === undefined ? [] : checkPresets(input.presets)
  const own = { id: row.id, amountUnit: next.amountUnit, names: [next.name, ...next.aliases] }
  const productWrites = await presetWrites(ctx, own, presets)
  // Where its products' doses come from keeps the plan too.
  if (input.byPotency !== undefined) next.byPotency = input.byPotency
  // So does the half-life for the "in you now" estimate (#1362); null clears it.
  if (input.halfLifeMinutes !== undefined) next.halfLifeMinutes = input.halfLifeMinutes
  const limitByChanged = input.limitBy !== undefined && input.limitBy !== row.limitBy
  if (input.limitBy !== undefined && limitByChanged) {
    next.limitBy = input.limitBy
    next.planStart = ctx.dayOf()
  }
  if (input.freshAi !== undefined) next.freshAi = input.freshAi
  // The easing line only changes what a check-in shows: it keeps the plan.
  if (input.easingLine !== undefined) next.easingLine = input.easingLine
  // The cue before the usual hours (#514) keeps the plan too.
  if (input.cueBefore !== undefined) next.cueBefore = input.cueBefore
  if (input.cueLadder !== undefined) next.cueLadder = input.cueLadder
  if (input.benefits !== undefined) next.benefits = input.benefits
  const { id, ...rest } = next
  // The lines check-ins showed are written by rememberLine() alone, never back from this read;
  // the presets column is the products' now, never written again (#1356).
  const set: Partial<HabitRow> = rest
  delete set.recentLines
  delete set.presets
  await ctx.db.batch([ctx.db.update(habits).set(set).where(eq(habits.id, id)), ...productWrites])
  // The shared timeline (#105): a restarted plan moves today's limit, from today on (the days
  // before keep the limit they had); a new unit moves the dose of every day it is tracked on, and
  // written presets may move the default dose a use logged without an amount counts.
  if (input.plan !== undefined || limitByChanged) await keepDays(ctx, [next.planStart])
  if (next.amountUnit !== row.amountUnit) await keepHabit(ctx, id)
  else if (productWrites.length > 0) await keepUnpriced(ctx, id)
  next.presets = presetsOf(await productsOf(ctx, [id]), next.amountUnit)
  ctx.log.info(
    {
      habit: id,
      renamed: next.name !== row.name,
      plan: input.plan !== undefined,
      wake: wakeChanged,
      limitBy: limitByChanged,
      presets: next.presets.length,
      productWrites: productWrites.length,
      freshAi: next.freshAi,
      easingLine: next.easingLine,
      cueBefore: next.cueBefore,
      cueLadder: next.cueLadder,
      byPotency: next.byPotency,
      halfLife: next.halfLifeMinutes !== null,
      benefits: next.benefits.length,
    },
    'habit changed',
  )
  changed(ctx, id)
  return next
}

export async function archive(ctx: PluginContext, row: HabitRow): Promise<void> {
  await ctx.db
    .update(habits)
    .set({ archivedAt: ctx.now().toISOString() })
    .where(eq(habits.id, row.id))
  ctx.log.info({ habit: row.id }, 'habit archived')
  changed(ctx, row.id)
}

/** The habit's entries from `fromDay` to `toDay` (inclusive), oldest first. */
export async function entriesOf(
  ctx: PluginContext,
  habitId: string,
  fromDay: string,
  toDay?: string,
): Promise<EntryRow[]> {
  return await ctx.db
    .select({
      kind: entries.kind,
      at: entries.at,
      day: entries.day,
      amount: entries.amount,
      productId: entries.productId,
    })
    .from(entries)
    .where(
      and(
        eq(entries.habitId, habitId),
        gte(entries.day, fromDay),
        ...(toDay === undefined ? [] : [lte(entries.day, toDay)]),
      ),
    )
    .orderBy(asc(entries.at), asc(entries.id))
}

/** Uses and the total per day over a range, and each day's limit under the habit's plan. */
export async function daysOf(ctx: PluginContext, row: HabitRow, from: string, to: string) {
  const start = row.planStart < from ? row.planStart : from
  return daysFrom(row, await entriesOf(ctx, row.id, start, to), from, to)
}

/** daysOf() from entries that cover the plan's start, or `from` if earlier, to `to`. */
function daysFrom(row: HabitRow, list: readonly EntryRow[], from: string, to: string) {
  const had = new Map<string, number>()
  const waited = new Map<string, number>()
  for (const e of list) {
    const m = e.kind === 'had' ? had : waited
    m.set(e.day, (m.get(e.day) ?? 0) + 1)
  }
  // The plan reads each day's total, as the check-in does (amount.ts).
  const uses = list.filter((e) => e.kind === 'had')
  const totals = totalsByDay(uses, row)
  const hadOn = (day: string) => totals.get(day) ?? 0
  // The day's dose total, whatever the limit counts (#1358); none with no unit.
  const doses = amountsByDay(uses, row)
  // A habit tracked only has no limit on any day (#1357).
  const plan = planOf(row)
  return dayRange(from, to).map((day) => ({
    day,
    had: had.get(day) ?? 0,
    waited: waited.get(day) ?? 0,
    total: hadOn(day),
    amount: doses === null ? null : (doses.get(day) ?? 0),
    limit: day < row.planStart ? null : planFor(day, row.planStart, plan, hadOn).limit,
  }))
}

/** How far back a streak is counted. */
const MAX_STREAK_DAYS = 366

/**
 * The ended days in a row, up to today, at or under each day's limit: it stops at a day over its
 * limit, a day without one (measuring, tracking only) or the plan's start. `list` covers the
 * plan's start on.
 */
function streakFrom(row: HabitRow, list: readonly EntryRow[], today: string): number {
  const yesterday = addDays(today, -1)
  const window = addDays(today, -MAX_STREAK_DAYS)
  const from = row.planStart > window ? row.planStart : window
  if (from > yesterday) return 0
  const days = daysFrom(row, list, from, yesterday)
  let n = 0
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i]
    if (d === undefined || d.limit === null || d.total > d.limit) break
    n++
  }
  return n
}

/**
 * The habit's entries undoEntry() can still take back, newest first (#1166): Silas's chat keeps
 * no tool results between messages, so "oops, that was a mistake" finds the entry's id here.
 */
export async function undoableOf(
  ctx: PluginContext,
  habitId: string,
): Promise<z.output<typeof Undoable>[]> {
  const since = new Date(ctx.now().getTime() - UNDO_MINUTES * 60_000).toISOString()
  return await ctx.db
    .select({ entryId: entries.id, kind: entries.kind, at: entries.at })
    .from(entries)
    .where(and(eq(entries.habitId, habitId), gte(entries.createdAt, since)))
    .orderBy(desc(entries.createdAt), desc(entries.id))
    .limit(MAX_UNDOABLE)
}

export async function statusOf(
  ctx: PluginContext,
  row: HabitRow,
): Promise<
  z.output<typeof Status> & {
    easing: z.output<typeof Easing>
    facts: Facts
    undoable: z.output<typeof Undoable>[]
  }
> {
  const now = ctx.now()
  const today = ctx.dayOf(now)
  // The averages look 15 days back; a long half-life (#1362) further, up to its 5 half-lives.
  const back = Math.max(
    STATUS_DAYS,
    row.halfLifeMinutes === null ? 0 : daysFor(row.halfLifeMinutes),
  )
  const window = addDays(today, -back)
  const from = row.planStart < window ? row.planStart : window
  const createdDay = ctx.dayOf(new Date(row.createdAt))
  const list = await entriesOf(ctx, row.id, from)
  const status = habitStatus({
    habit: {
      id: row.id,
      name: row.name,
      plan: planOf(row),
      planStart: row.planStart,
      benefits: row.benefits,
      createdDay,
      limitBy: row.limitBy,
      presets: row.presets,
      amountUnit: row.amountUnit,
      halfLifeMinutes: row.halfLifeMinutes,
    },
    entries: list,
    now,
    today,
    minuteOfDay: minuteOfDay(now, ctx.owner().timeZone),
    wake: { start: row.wakeStart, end: row.wakeEnd },
  })
  // The approved research for the time since the last use (#444); the benefits when none fits.
  const approved = await itemsOf(ctx, row.id, 'approved')
  // Whether the pull is easing (#445), from the averages above, two weeks' gaps and the research.
  const easing = easingFor({ ...status, entries: list, now, createdDay, items: approved })
  const evidence = pickEvidence(approved, status.minutesSinceLast)
  // The owner's numbers for the inspiring line and the fresh take (#446); no streak while
  // measuring or tracking only (#1357): there is no limit to stay under.
  const noLimit = status.plan.phase === 'measuring' || status.plan.phase === 'tracking'
  const facts = factsOf({
    status,
    longestGapThisWeek: easing.longestGapThisWeek,
    entries: list,
    now,
    // From the entries already read: they start at the plan's start, or earlier.
    streakDays: noLimit ? null : streakFrom(row, list, today),
  })
  // The check-in's "If you wait": the research, else this line, else the saved benefits.
  const inspiration = evidence === null ? pickLine(facts, row.recentLines) : null
  // Only quit-that.habits' output keeps it; the other outputs' schemas leave it out.
  const undoable = await undoableOf(ctx, row.id)
  return { ...status, evidence, easing, facts, inspiration, undoable }
}

/**
 * Remembers the inspiring line a check-in showed, or NO_LINE for none (#446). Only a check-in calls
 * it; a failed write is logged and the check-in goes on, the line then free to show again.
 */
export async function rememberLine(ctx: PluginContext, row: HabitRow, id: string): Promise<void> {
  const recentLines = remember(row.recentLines, id)
  // Five check-ins in a row with no line change nothing more.
  const same =
    recentLines.length === row.recentLines.length &&
    recentLines.every((r, i) => r === row.recentLines[i])
  if (same) return
  try {
    await ctx.db.update(habits).set({ recentLines }).where(eq(habits.id, row.id))
  } catch (err) {
    ctx.log.warn({ err, habit: row.id }, 'inspiring line not remembered')
  }
}

/** When an entry happened: now, or a time said, never ahead of now nor over a week back. */
export function whenOf(ctx: PluginContext, at?: string): Date {
  const now = ctx.now()
  const when = at === undefined ? now : new Date(at)
  if (when.getTime() > now.getTime() + 60_000) {
    throw new ActionError('future_time', "That time hasn't happened yet.")
  }
  if (now.getTime() - when.getTime() > MAX_BACKDATE_DAYS * 86_400_000) {
    throw new ActionError(
      'too_old',
      `Entries can be logged up to ${String(MAX_BACKDATE_DAYS)} days back.`,
    )
  }
  return when
}

/**
 * Logs `uses` uses of a product at once (#1360): an entry each, with the dose of one, the product
 * and its size, in one statement with the writes that go with it (a size saved, a waiting dose
 * settled), then a quit-that.logged event each, counted up from the day before them. The time
 * is checked by the caller (whenOf).
 */
export async function logUses(
  ctx: PluginContext,
  row: HabitRow,
  use: {
    at: Date
    productId: number
    method: string
    size: number | null
    dose: number
    uses: number
  },
  alongside: BatchItem<'sqlite'>[] = [],
): Promise<number[]> {
  const day = ctx.dayOf(use.at)
  const [before] = await daysOf(ctx, row, day, day)
  const at = use.at.toISOString()
  const values = Array.from({ length: use.uses }, () => ({
    habitId: row.id,
    kind: 'had' as const,
    at,
    day,
    checkInId: null,
    amount: use.dose,
    method: use.method,
    productId: use.productId,
    size: use.size,
    createdAt: ctx.now().toISOString(),
  }))
  // The batch answers each statement's result in order: the first is the entries' ids.
  const [saved] = (await ctx.db.batch([
    ctx.db.insert(entries).values(values).returning({ id: entries.id }),
    ...alongside,
  ])) as [{ id: number }[], ...unknown[]]
  const ids = saved.map((s) => s.id)
  ctx.log.info({ habit: row.id, product: use.productId, uses: ids.length }, 'uses logged')
  await keepFrom(ctx, day)
  changed(ctx, row.id)
  // The limit of a day never moves with its own entries; the count and the dose climb a use each.
  const limit = before?.limit ?? null
  const step = amountOf({ amount: use.dose }, row)
  let count = before?.total ?? 0
  let amount = before?.amount ?? null
  for (const entryId of ids) {
    const was = count
    count = tidy(count + step)
    amount = amount === null ? null : tidy(amount + use.dose)
    ctx.emit(logged, {
      habitId: row.id,
      entryId,
      kind: 'had',
      day,
      at,
      count,
      limit,
      overLimit: limit !== null && count > limit && was <= limit,
      amount,
      productId: use.productId,
    })
  }
  return ids
}

/**
 * Logs a decision. With a check-in id, a second log for the same check-in changes nothing and
 * returns the first one.
 */
export async function logEntry(
  ctx: PluginContext,
  row: HabitRow,
  input: {
    kind: 'had' | 'waited'
    at?: string
    checkInId?: string
    amount?: number
    method?: string
  },
): Promise<{ entryId: number; at: string; alreadyLogged: boolean; kind: 'had' | 'waited' }> {
  // A product (a preset before #1356), by name, alias or id, gives its default size's dose; one
  // the habit doesn't have is refused before any write. An amount given is kept as given, with
  // no size, so a product's later correction (`fixPast`) never rewrites it.
  let amount = input.amount ?? null
  let method: string | null = null
  let productId: number | null = null
  let size: number | null = null
  if (input.kind === 'waited' && (input.amount !== undefined || input.method !== undefined)) {
    throw new ActionError('bad_amount', 'An amount goes with a use, not an urge waited out.')
  }
  if (input.method !== undefined) {
    const product = await findProduct(ctx, input.method, row.id)
    if (product === undefined) {
      throw new ActionError('unknown_preset', 'This habit has no preset by that name.')
    }
    method = product.name
    productId = product.id
    if (amount === null) {
      size = defaultSize(product).size
      amount = doseAt(product, size, row.amountUnit)
    }
  }
  if (input.checkInId !== undefined) {
    const [before] = await ctx.db
      .select({ id: entries.id, at: entries.at, kind: entries.kind })
      .from(entries)
      .where(and(eq(entries.habitId, row.id), eq(entries.checkInId, input.checkInId)))
    if (before !== undefined) {
      return { entryId: before.id, at: before.at, alreadyLogged: true, kind: before.kind }
    }
  }
  const now = ctx.now()
  const at = whenOf(ctx, input.at)
  const day = ctx.dayOf(at)
  // The day's total before this entry, so the event can say whether it crossed the limit (#1067).
  const before = input.kind === 'had' ? ((await daysOf(ctx, row, day, day))[0]?.total ?? 0) : 0
  const [saved] = await ctx.db
    .insert(entries)
    .values({
      habitId: row.id,
      kind: input.kind,
      at: at.toISOString(),
      day,
      checkInId: input.checkInId ?? null,
      amount,
      method,
      productId,
      size,
      createdAt: now.toISOString(),
    })
    .returning({ id: entries.id })
  if (saved === undefined) throw new Error('the insert returned no row')
  ctx.log.info(
    { habit: row.id, kind: input.kind, backdated: input.at !== undefined, preset: method !== null },
    'entry logged',
  )
  await keepFrom(ctx, day)
  changed(ctx, row.id)
  const after = (await daysOf(ctx, row, day, day))[0]
  const count = after?.total ?? 0
  const limit = after?.limit ?? null
  ctx.emit(logged, {
    habitId: row.id,
    entryId: saved.id,
    kind: input.kind,
    day,
    at: at.toISOString(),
    count,
    limit,
    overLimit: input.kind === 'had' && limit !== null && count > limit && before <= limit,
    // The day's dose total and the product, by id (#1358): an automation's condition reads them.
    amount: after?.amount ?? null,
    productId,
  })
  return { entryId: saved.id, at: at.toISOString(), alreadyLogged: false, kind: input.kind }
}

/** Removes an entry logged in the last UNDO_MINUTES minutes. */
export async function undoEntry(
  ctx: PluginContext,
  entryId: number,
): Promise<{ undone: boolean; message: string }> {
  const [entry] = await ctx.db
    .select({
      id: entries.id,
      habitId: entries.habitId,
      day: entries.day,
      createdAt: entries.createdAt,
    })
    .from(entries)
    .where(eq(entries.id, entryId))
  if (entry === undefined) return { undone: false, message: 'Already undone.' }
  const age = ctx.now().getTime() - Date.parse(entry.createdAt)
  if (age > UNDO_MINUTES * 60_000) {
    return {
      undone: false,
      message: `Too late to undo: that's only possible for ${String(UNDO_MINUTES)} minutes.`,
    }
  }
  await ctx.db.delete(entries).where(eq(entries.id, entryId))
  ctx.log.info({ habit: entry.habitId }, 'entry undone')
  await keepFrom(ctx, entry.day)
  changed(ctx, entry.habitId)
  return { undone: true, message: 'Undone.' }
}
