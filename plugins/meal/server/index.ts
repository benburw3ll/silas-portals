// Meal on the server (a port of v0.1's meal widget and its hub tools). The plan is a list of
// foods with optional folders (ADR-0043). The actions change the tables, which are the only copy
// (ADR-0013). If the owner set export folders, the plan, the week and the history are written
// there in v0.1's shapes.
// Logs carry counts and states only, never plan items or answers.
import {
  ActionError,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  READY,
  squash,
  type CommandReply,
  type PluginContext,
  uuidv7,
} from '@silas/sdk'
import { and, asc, desc, eq, gte } from 'drizzle-orm'
import { z } from 'zod'
import {
  addExtra,
  ask,
  changePlan,
  check,
  checked,
  clearWeek,
  dashboard,
  day as dayAction,
  DAYS,
  dayEnded,
  dayFailed,
  editPlan,
  endDay,
  undoEndDay,
  estimateExtras,
  EXTRA_MAX_CHARS,
  extraLogged,
  EXTRAS_MAX_LISTED,
  extrasRead,
  FAIL_MAX_DAYS,
  FAIL_WINDOW_DAYS,
  failDay,
  failDaysRead,
  history as historyAction,
  importPdf,
  markCheat,
  move,
  PINS,
  plan as planAction,
  recent,
  removeExtra,
  split as splitAction,
  tick as tickAction,
  today,
  todayCheck,
  toggle,
  TRAIN_MAX_DAYS,
  train,
  trainingLogged,
  updated,
  type Dashboard,
  type Day,
  type DayView,
  type ExtraFood,
  type ExtraReason,
} from '../contract.ts'
import { failDaysWords, MEAL_NEXT_VIEW, nextFood } from '../glance.ts'
import { manifest } from '../manifest.ts'
import { active, dailyLine } from './daily.ts'
import { findInDay, listOfRecord, matchesInDay, recordIndex } from './day.ts'
import { applyChanges, changesLine } from './change.ts'
import {
  HISTORY_FILE,
  PLAN_FILE,
  renderHistory,
  TRACKER_FILE,
  trackerOf,
  type StateRow,
  type TickRow,
} from './export.ts'
import {
  EMPTY_PLAN,
  fromLegacy,
  idsOf,
  newId,
  normalise,
  planAt,
  readPlan,
  savePlan,
  sectionsOf,
  toLegacy,
  type Plan,
} from './plan.ts'
import { cleanFoods, estimateMissing, kcalOf } from './estimate.ts'
import {
  counting,
  eatenAtOn,
  excusedDays,
  extrasBetween,
  extrasByDay,
  extrasOn,
  extrasStats,
  extraView,
  MAX_WEEKS,
  offPlanWeeks,
  recordExtras,
  recordWithExtras,
  utcOfLocal,
  type ExtraRow,
} from './extras.ts'
import { allTicked, mealDayOf, met, nudgeText, REMINDER_NUDGE } from './remind.ts'
import { checks, extras, failDays, history, perfect, state, training } from './schema.ts'
import { recentFrom, recentOf, weighInsOf, whoopDaysOf } from './recent.ts'
import { historyStats, MAX_STATS_CHARS } from './stats.ts'
import { claimMeal, countWords, mealArg, mealNumber, mealsWords } from './telegram.ts'
import { afterChange, backfill } from './timeline.ts'
import {
  isRest,
  pastTime,
  TRAINING_ASK_AFTER,
  TRAINING_AT,
  TRAINING_NUDGE,
  trainingFrom,
  trainingMet,
  trainingNudgeText,
  trainingQuestion,
} from './training.ts'
import {
  addDays,
  DAY_TURNS_AT_HOUR,
  dayDate,
  dayNamed,
  dueOn,
  endOfDay,
  findDue,
  itemsIn,
  localSeconds,
  mealDayAt,
  mondayOf,
  nextDay,
  optionalForPerfect,
  optionalItem,
  pinDue,
  recordWithFail,
  recordWithTick,
  recordWithTraining,
  streak,
  trainedIn,
  weekdayOf,
  type Tick,
} from './week.ts'

export { DAY_TURNS_AT_HOUR }

/** v0.1's adherence question looks at this many ended days. */
const ASK_DAYS = 120

/** Every fail day's date, newest first (a row a day: a small table). */
const readFailDates = async (ctx: PluginContext): Promise<string[]> =>
  (await ctx.db.select({ date: failDays.date }).from(failDays).orderBy(desc(failDays.date))).map(
    (r) => r.date,
  )

/** The fail days among `dates` in the `days` days up to `today`, today included, in their order. */
export const failDatesIn = (dates: readonly string[], today: string, days: number): string[] => {
  const from = addDays(today, 1 - days)
  return dates.filter((d) => d >= from && d <= today)
}

const isFailed = async (ctx: PluginContext, date: string): Promise<boolean> =>
  (await ctx.db.select({ date: failDays.date }).from(failDays).where(eq(failDays.date, date)))
    .length > 0

/** Whether a food of the day's list is ticked, by its id. */
const isDoneIn = (m: { foods: { id: string; done: boolean }[] }, id: string): boolean =>
  m.foods.some((f) => f.id === id && f.done)

/** The plan as Claude sees it for an edit: foods with ids and folders, every pin field present. */
const PlanWithIds = z.object({
  split: z.array(z.string()),
  foods: z.array(
    z.object({ id: z.string().nullable(), text: z.string(), folder: z.string().nullable() }),
  ),
  folders: z.array(z.string()),
  pins: z.array(
    z.object({
      id: z.string().nullable(),
      name: z.string(),
      days: z.array(z.string()).nullable(),
      everyDays: z.int().nullable(),
      start: z.string().nullable(),
    }),
  ),
})
type PlanWithIds = z.output<typeof PlanWithIds>

const EditReply = z.object({ plan: PlanWithIds, summary: z.string() })

/** A PDF as Claude reads it: its meals become folders, foods outside any meal go on the list. */
const PdfReply = z.object({
  split: z.array(z.string()),
  meals: z.array(z.object({ name: z.string(), foods: z.array(z.string()) })),
  foods: z.array(z.string()),
  pins: z.array(
    z.object({
      name: z.string(),
      days: z.array(z.string()).nullable(),
      everyDays: z.int().nullable(),
      start: z.string().nullable(),
    }),
  ),
})

const EDIT_SYSTEM = `You edit a meal plan, given as JSON, following the owner's request. Answer with the whole updated plan and a summary: one or two plain sentences saying exactly what changed.
Rules: keep the same structure: split (the training split's day names, in order), foods (the day's list of foods, in order, each with its id, its text and the folder it is in, or null for none), folders (the names of the folders, in order; a folder is a meal the owner made, and may be empty), pins (supplements and medication, each due on listed days, or every so many days from a start date). Change only what the request asks. Keep every food you keep or move exactly as it is, with its id; give foods you add the id null and the folder null unless the request puts them in one. Foods are short strings with their amount in parentheses, like "Rice (1/2 cup)". Never change pins, their doses or their schedules, unless the request asks for it explicitly. Follow the owner's food rules from what you know about them. If the request is unclear or impossible, return the plan unchanged and say why in the summary.`

const PDF_SYSTEM = `You turn a coach's plan (the PDF) into JSON for a daily checklist.
- split: the training split's day names, in the order given, including Rest.
- meals: one per meal of the plan, in order, named "Meal N" (add " - post workout" if the plan says so), each with its foods as short strings with their amount in parentheses. Put supplements with the meal they go with (for example a multivitamin with breakfast). Where a meal offers a choice of vegetables, join them with "/" in one food. Follow the owner's food rules from what you know about them: where a meal offers a choice (rice or potatoes or beans, say) and the owner has a rule about it, list only what the rule allows. The last meal, "Training", holds pre-workout and intra-workout supplements, cardio, and water goals.
- foods: foods the plan lists outside any meal (a daily item with no meal), as short strings with their amount; usually empty.
- pins: medication, with its dose in the name. For "N times a week" spread the days evenly: Mon/Wed/Fri for 3, Mon/Thu for 2, every day for 7; give them as days, with everyDays and start null. For "every N days" use everyDays N and start: the plan's start date for it (YYYY-MM-DD), or today; days null. Skip medication marked as on hold.
Skip workouts and exercise lists, macro lines and phone numbers. Days are Mon Tue Wed Thu Fri Sat Sun.`

const ASK_SYSTEM = `You analyze adherence to a coach's meal plan. Data: the plan JSON (groups are the plan's folders; the group named "" holds the foods outside any folder); a day-by-day history log (JSON lines, one per ended day: each item with group, due, checked, optional and the local time it was checked, plus which split days were trained, whether the day was perfect, failed: true on a fail day (off the plan; never perfect: the owner counted it as one, or it had extra food), extras on a day with food off the plan (each with its reason when one was given and the local time it was eaten; cheat: true on an allowed cheat meal, which doesn't make the day a fail day), and when the day was ended); and the in-progress week state. Answer the question directly and concretely, citing dates, items and counts from the data. Look for misses, patterns (weekday, meal timing, pins skipped, late eating), and streaks. Never invent data; if history is thin, say so. You are not a doctor: for medication questions, stick to adherence facts and suggest asking the coach. Plain text, short paragraphs or brief bullet lists, under 250 words.`

/**
 * Claude's edited plan with ids: known ids kept once each, everything else given a new one; a
 * folder a food names that Claude left out of `folders` is listed too.
 */
export function applyEdit(current: Plan, edited: PlanWithIds): Plan {
  const known = idsOf(current)
  const taken = new Set<string>()
  const idFor = (id: string | null) => {
    const keep =
      id !== null && known.has(id) && !taken.has(id) ? id : newId(new Set([...known, ...taken]))
    taken.add(keep)
    return keep
  }
  return normalise({
    split: [...edited.split],
    foods: edited.foods.map((f) => ({
      id: idFor(f.id),
      text: f.text,
      ...(f.folder === null || f.folder === '' ? {} : { folder: f.folder }),
    })),
    folders: [...new Set(edited.folders.filter((name) => name !== ''))],
    pins: edited.pins.map((p) => ({
      id: idFor(p.id),
      name: p.name,
      ...(p.days === null ? {} : { days: p.days }),
      ...(p.everyDays === null ? {} : { everyDays: p.everyDays }),
      ...(p.start === null ? {} : { start: p.start }),
    })),
  })
}

const withIds = (plan: Plan): PlanWithIds => ({
  split: plan.split,
  foods: plan.foods.map((f) => ({ id: f.id, text: f.text, folder: f.folder ?? null })),
  folders: plan.folders,
  pins: plan.pins.map((p) => ({
    id: p.id,
    name: p.name,
    days: p.days ?? null,
    everyDays: p.everyDays ?? null,
    start: p.start ?? null,
  })),
})

/** The foods a meal.check names, by the words given: its item, its items, or both. */
const foodsOf = (i: { item?: string | undefined; items?: string[] | undefined }): string[] => [
  ...(i.item === undefined ? [] : [i.item]),
  ...(i.items ?? []),
]

/** The want that names the cheat meal's weekday: a setting, never a goal to meet. */
const CHEAT_DAY = 'cheatDay'

/**
 * End day's answer, as a person would say it (#1435): "Ended Mon: 5 of 6 foods. Now on Tue.", or
 * "Ended Mon: a perfect day, 4 in a row. Now on Tue."; a day with extra food says so in its own
 * words. No ISO date and no True or False.
 */
export function endedWords(
  was: string,
  record: { perfect: boolean; dueCount: number; doneCount: number },
  run: number,
  extraFoods: number,
  now: string,
): string {
  const how = record.perfect
    ? `: a perfect day${run > 1 ? `, ${String(run)} in a row` : ''}.`
    : record.dueCount === 0
      ? '.'
      : `: ${String(record.doneCount)} of ${String(record.dueCount)} foods.`
  const fail =
    extraFoods === 0
      ? ''
      : ` A fail day: ${String(extraFoods)} extra ${extraFoods === 1 ? 'food' : 'foods'}.`
  return `Ended ${was}${how}${fail} Now on ${now}.`
}

export function mealPlugin() {
  // Per core process: whether an edit is in progress.
  let editing = false
  // Per core process: the meal day meal.check last asked Silas to ask about training, so it asks
  // once a day (a restart may ask once more).
  let askedOn: string | null = null

  /** Saves a changed plan; ticks for foods it no longer has go (v0.1's Remap-Checks). */
  const replacePlan = async (ctx: PluginContext, next: Plan, source: string) => {
    await savePlan(ctx, next, source)
    const keep = idsOf(next)
    for (const t of await readTicks(ctx)) {
      if (!keep.has(t.item)) await ctx.db.delete(checks).where(eq(checks.item, t.item))
    }
  }

  /** The state as stored, without catching up (catchUp's own read). */
  const loadState = async (ctx: PluginContext): Promise<StateRow> => {
    const [row] = await ctx.db.select().from(state).where(eq(state.id, 1))
    if (row !== undefined) {
      return {
        week: row.week,
        cur: row.cur as Day,
        split: row.split,
        trained: row.trained,
        left: row.left,
        top: row.top,
      }
    }
    // As v0.1 starts: this week, on today; the meal day, so before 04:00 it is the day before.
    const today = mealDayAt(ctx.now(), ctx.owner().timeZone)
    return {
      week: mondayOf(today),
      cur: weekdayOf(today),
      split: {},
      trained: [],
      left: null,
      top: null,
    }
  }

  /** The meal day the calendar is on: today's date, until DAY_TURNS_AT_HOUR the next morning. */
  const calendarDay = (ctx: PluginContext): string => mealDayAt(ctx.now(), ctx.owner().timeZone)

  // Per core process: the catch-up running now, so two reads at once don't log a day twice.
  let catching: Promise<void> | null = null

  /**
   * Moves the meal day in progress up to the calendar's. Before, it only moved on End day, so a
   * day nobody ended collected every later tick. The day left behind is logged as End day logs
   * it, marked `auto`, when anything on it was ticked; skipped days with nothing ticked aren't
   * logged, so history shows them as not tracked. A new week starts with no ticks.
   */
  const catchUp = (ctx: PluginContext): Promise<void> => {
    catching ??= (async () => {
      const s = await loadState(ctx)
      const target = calendarDay(ctx)
      if (dayDate(s.week, s.cur) >= target) return
      const ticks = tickMap(await readTicks(ctx), s.cur)
      // A fail day is logged with nothing ticked too, so History and Silas see it. A day with
      // extra food is one (#1344), marked here as it ends.
      const left = dayDate(s.week, s.cur)
      const eaten = await extrasOn(ctx, left)
      const marked = await isFailed(ctx, left)
      const failed = marked || counting(eaten).length > 0
      const tracked = failed || [...ticks.values()].some((t) => t.done)
      const week = mondayOf(target)
      const cur = weekdayOf(target)
      const ended = tracked
        ? endOfDay({
            plan: await readPlan(ctx),
            week: s.week,
            cur: s.cur,
            ticks,
            trained: s.trained,
            endedAt: localSeconds(ctx.now(), ctx.owner().timeZone),
            failed,
            extras: recordExtras(eaten, ctx.owner().timeZone),
          })
        : null
      const rolled = week !== s.week
      const next = stateWrite(ctx, { ...s, week, cur, trained: [] })
      if (ended === null) {
        await ctx.db.batch(rolled ? [ctx.db.delete(checks), next] : [next])
      } else {
        const { date } = ended.record
        await ctx.db.batch([
          ended.perfect
            ? ctx.db.insert(perfect).values({ date }).onConflictDoNothing()
            : ctx.db.delete(perfect).where(eq(perfect.date, date)),
          ctx.db.insert(history).values({ date, record: { ...ended.record, auto: true } }),
          ...(failed && !marked ? [failWrite(ctx, date)] : []),
          ...(rolled ? [ctx.db.delete(checks)] : []),
          next,
        ])
        await afterChange(ctx, date)
        if (failed && !marked) {
          ctx.emit(dayFailed, { date, day: s.cur, failed: true, at: ctx.now().toISOString() })
        }
        ctx.emit(dayEnded, {
          date,
          day: s.cur,
          perfect: ended.perfect,
          streak: await streakOf(ctx, week, cur),
          at: ctx.now().toISOString(),
        })
      }
      ctx.log.info({ logged: ended !== null, rolled }, 'meal day caught up with the calendar')
      ctx.emit(updated, { at: ctx.now().toISOString() })
    })().finally(() => {
      catching = null
    })
    return catching
  }

  /** The streak as of the day before the one in progress, stepping over excused days. */
  const streakOf = async (ctx: PluginContext, week: string, cur: Day): Promise<number> =>
    streak(new Set(await readPerfect(ctx)), await excusedDays(ctx), week, cur)

  /** The write that counts `date` as a fail day, built so it can go in a batch. */
  const failWrite = (ctx: PluginContext, date: string) => {
    const at = ctx.now().toISOString()
    return ctx.db
      .insert(failDays)
      .values({ date, createdAt: at, updatedAt: at })
      .onConflictDoNothing()
  }

  /** The week's state, caught up with the calendar first. */
  const readState = async (ctx: PluginContext): Promise<StateRow> => {
    await catchUp(ctx)
    return await loadState(ctx)
  }

  /** The write that saves the week's state, built so it can go in a batch. */
  const stateWrite = (ctx: PluginContext, s: StateRow) => {
    const values = {
      week: s.week,
      cur: s.cur,
      split: s.split,
      trained: s.trained,
      left: s.left,
      top: s.top,
    }
    return ctx.db
      .insert(state)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: state.id, set: values })
  }

  const saveState = async (ctx: PluginContext, s: StateRow) => {
    await stateWrite(ctx, s)
  }

  /**
   * Stores the state a tick was made against when no row is there yet, so the day in progress
   * stays put; never overwrites one, so a meal.train or meal.split that landed while the tick
   * ran (the same turn's tool calls run together) keeps what it logged.
   */
  const keepState = async (ctx: PluginContext, s: StateRow) => {
    await ctx.db
      .insert(state)
      .values({
        id: 1,
        week: s.week,
        cur: s.cur,
        split: s.split,
        trained: s.trained,
        left: s.left,
        top: s.top,
      })
      .onConflictDoNothing()
  }

  /**
   * Saves the day's training and keeps the split's chips with it: a split day logged is on, one
   * taken off the day is off again, and once every chip is on they start over (v0.1's rule).
   * Sends meal.trained when what is logged changed.
   */
  const saveTraining = async (
    ctx: PluginContext,
    s: StateRow,
    split: readonly string[],
    next: readonly string[],
  ) => {
    let chips = { ...s.split }
    for (const name of s.trained) if (!next.includes(name)) chips[name] = false
    for (const name of next) if (split.includes(name)) chips[name] = true
    if (split.length > 0 && split.every((d) => chips[d] === true)) chips = {}
    await saveState(ctx, { ...s, split: chips, trained: [...next] })
    sendTraining(ctx, dayDate(s.week, s.cur), s.trained, next)
  }

  /** Sends meal.trained when the training of the meal day `date` changed from `was` to `next`. */
  const sendTraining = (
    ctx: PluginContext,
    date: string,
    was: readonly string[],
    next: readonly string[],
  ) => {
    if (was.length === next.length && was.every((t, i) => t === next[i])) return
    ctx.emit(trainingLogged, {
      date,
      day: weekdayOf(date),
      logged: next.length > 0,
      rest: isRest(next),
      at: ctx.now().toISOString(),
    })
  }

  /**
   * Puts the training of `date`, a day already ended, right (meal.train with a date): in the
   * day's last record when it has one (the one History and the stats read), else in its
   * meal_training row, which clearing deletes, so a day not logged still reads as not tracked for
   * food. The split's chips are the day in progress's and stay as they are. Returns the training
   * the day had before.
   */
  async function trainPast(
    ctx: PluginContext,
    date: string,
    next: readonly string[],
  ): Promise<string[]> {
    const [ended] = await ctx.db
      .select()
      .from(history)
      .where(eq(history.date, date))
      .orderBy(desc(history.id))
      .limit(1)
    if (ended !== undefined) {
      await ctx.db
        .update(history)
        .set({ record: recordWithTraining(ended.record, next) })
        .where(eq(history.id, ended.id))
      await afterChange(ctx, date)
      return trainedIn(ended.record)
    }
    const [kept] = await ctx.db.select().from(training).where(eq(training.date, date))
    const at = ctx.now().toISOString()
    if (next.length === 0) {
      await ctx.db.delete(training).where(eq(training.date, date))
    } else {
      await ctx.db
        .insert(training)
        .values({ date, trained: [...next], createdAt: at, updatedAt: at })
        .onConflictDoUpdate({ target: training.date, set: { trained: [...next], updatedAt: at } })
    }
    return kept?.trained ?? []
  }

  /**
   * What meal.check asks Silas to end its reply with: the training question, once a meal day,
   * when the owner set `trainingAskAfter`, it is that time or later on the calendar's meal day,
   * and nothing is logged for it.
   */
  const trainingAsk = async (ctx: PluginContext): Promise<string | null> => {
    const after = (await ctx.wants())[TRAINING_ASK_AFTER]
    if (typeof after !== 'string') return null
    const s = await loadState(ctx)
    const date = dayDate(s.week, s.cur)
    if (s.trained.length > 0 || askedOn === date || date !== calendarDay(ctx)) return null
    if (!pastTime(ctx.now(), ctx.owner().timeZone, after)) return null
    askedOn = date
    ctx.log.info({}, 'training question added to a check')
    return trainingQuestion((await readPlan(ctx)).split)
  }

  const readTicks = async (ctx: PluginContext): Promise<TickRow[]> =>
    (await ctx.db.select().from(checks)).map((r) => ({
      day: r.day as Day,
      item: r.item,
      done: r.done,
      checkedAt: r.checkedAt,
    }))

  const tickMap = (rows: readonly TickRow[], day: Day): Map<string, Tick> =>
    new Map(
      rows
        .filter((r) => r.day === day)
        .map((r) => [r.item, { done: r.done, checkedAt: r.checkedAt }]),
    )

  /** The write of an item's tick in the week, built so it can go in a batch. */
  const tickWrite = (
    ctx: PluginContext,
    tick: { day: Day; item: string; done: boolean; checkedAt: string | null },
  ) =>
    ctx.db
      .insert(checks)
      .values(tick)
      .onConflictDoUpdate({
        target: [checks.day, checks.item],
        set: { done: tick.done, checkedAt: tick.checkedAt },
      })

  /**
   * Ticks or unticks items, all in one write, and sends meal.checked for each that is one of the
   * plan's and whose tick changed (ticking a ticked item again sends nothing).
   */
  const setTicks = async (
    ctx: PluginContext,
    day: Day,
    items: readonly string[],
    done: boolean,
  ) => {
    const before = tickMap(await readTicks(ctx), day)
    const checkedAt = done ? localSeconds(ctx.now(), ctx.owner().timeZone) : null
    await ctx.db.batch(items.map((item) => tickWrite(ctx, { day, item, done, checkedAt })))
    const turned = items.filter((item) => (before.get(item)?.done === true) !== done)
    if (turned.length === 0) return
    const plan = await readPlan(ctx)
    for (const item of turned) {
      const pinned = plan.pins.some((p) => p.id === item)
      if (pinned || plan.foods.some((f) => f.id === item)) {
        ctx.emit(checked, { itemId: item, day, done, pinned, at: ctx.now().toISOString() })
      }
    }
  }
  const setTick = (ctx: PluginContext, day: Day, item: string, done: boolean) =>
    setTicks(ctx, day, [item], done)

  const readPerfect = async (ctx: PluginContext): Promise<string[]> =>
    (await ctx.db.select().from(perfect).orderBy(asc(perfect.date))).map((r) => r.date)

  const readHistory = async (ctx: PluginContext): Promise<unknown[]> =>
    (await ctx.db.select().from(history).orderBy(asc(history.id))).map((r) => r.record)

  /** v0.1's three files in every export folder (none unless the owner set some). */
  async function exportFiles(ctx: PluginContext): Promise<void> {
    const plan = await readPlan(ctx)
    const tracker = trackerOf(
      plan,
      await readState(ctx),
      await readTicks(ctx),
      await readPerfect(ctx),
    )
    const files: [string, string][] = [
      [PLAN_FILE, `${JSON.stringify(toLegacy(plan), null, 2)}\r\n`],
      [TRACKER_FILE, `${JSON.stringify(tracker, null, 2)}\r\n`],
      [HISTORY_FILE, renderHistory(await readHistory(ctx))],
    ]
    for (const [file, text] of files) {
      const results = await ctx.exports.write(file, text)
      const failed = results.some((r) => r.status === 'failed')
      const log = failed ? ctx.log.warn.bind(ctx.log) : ctx.log.debug.bind(ctx.log)
      log(
        { file, results: results.map((r) => `${String(r.folder)}:${r.status}`) },
        'exported meal file',
      )
    }
  }

  async function changed(ctx: PluginContext): Promise<void> {
    ctx.emit(updated, { at: ctx.now().toISOString() })
    await exportFiles(ctx)
  }

  async function dashboardOf(ctx: PluginContext): Promise<Dashboard> {
    const plan = await readPlan(ctx)
    const s = await readState(ctx)
    const ticks = await readTicks(ctx)
    const loggedDays = (await ctx.db.select({ id: history.id }).from(history)).length
    const date = dayDate(s.week, s.cur)
    const fails = failDatesIn(await readFailDates(ctx), date, FAIL_WINDOW_DAYS)
    const wanted = (await ctx.wants())[CHEAT_DAY]
    const done = new Set(ticks.filter((t) => t.done).map((t) => `${t.day}|${t.item}`))
    const row = (id: string, text: string, folder: string | null, due: (d: Day) => boolean) => ({
      id,
      text,
      folder,
      optional: optionalItem(folder, text),
      cells: DAYS.map((day) => ({ day, due: due(day), done: done.has(`${day}|${id}`) })),
    })
    return {
      week: s.week,
      cur: s.cur,
      date,
      streak: await streakOf(ctx, s.week, s.cur),
      split: plan.split.map((name) => ({ name, on: s.split[name] === true })),
      trained: [...s.trained],
      failed: fails[0] === date,
      failDays: fails.length,
      extras: (await extrasOn(ctx, date)).map((e) => extraView(e, ctx.owner().timeZone)),
      cheatDay: DAYS.find((d) => d === wanted) ?? null,
      foods: plan.foods.map((f) => row(f.id, f.text, f.folder ?? null, () => true)),
      folders: [...plan.folders],
      pins: plan.pins.map((p) => row(p.id, p.name, null, (d) => pinDue(p, s.week, d))),
      loggedDays,
      editing,
      updatedAt: ctx.now().toISOString(),
    }
  }

  /** v0.1's mealDay(): the day in progress, the foods in list order and the pins due, with what's done. */
  async function mealDay(ctx: PluginContext) {
    const plan = await readPlan(ctx)
    const s = await readState(ctx)
    const ticks = tickMap(await readTicks(ctx), s.cur)
    const due = dueOn(plan, s.week, s.cur)
    const isDone = (id: string) => ticks.get(id)?.done === true
    return {
      day: s.cur,
      date: dayDate(s.week, s.cur),
      foods: due
        .filter((e) => !e.pin)
        .map((e) => ({
          id: e.id,
          item: e.text,
          folder: e.group === '' ? null : e.group,
          optional: optionalForPerfect(e),
          done: isDone(e.id),
        })),
      pins: due.filter((e) => e.pin).map((e) => ({ id: e.id, item: e.text, done: isDone(e.id) })),
      trained: [...s.trained],
      failed: await isFailed(ctx, dayDate(s.week, s.cur)),
      extras: (await extrasOn(ctx, dayDate(s.week, s.cur))).map((e) =>
        extraView(e, ctx.owner().timeZone),
      ),
    }
  }

  type MealDay = Awaited<ReturnType<typeof mealDay>>
  /** The day's count, as /meal's header: the foods that aren't optional and the pins due. */
  const countOf = (m: MealDay) => {
    const counted = [...m.foods.filter((f) => !f.optional), ...m.pins]
    return { done: counted.filter((i) => i.done).length, due: counted.length }
  }
  /** Meal N's foods due on the day in progress, its optional ones left out, in list order. */
  const foodsOfMeal = (m: MealDay, meal: number) =>
    m.foods.filter((f) => !f.optional && mealNumber(f.folder) === meal)

  /**
   * "meal 2" and "/meal 2" (#1436): ticks Meal 2's foods on the day in progress, with no AI, and
   * answers in one line with the day's count and an Undo button for what it ticked.
   */
  async function tickMeal(ctx: PluginContext, meal: number): Promise<CommandReply> {
    const m = await mealDay(ctx)
    const foods = foodsOfMeal(m, meal)
    if (foods.length === 0) {
      const numbers = m.foods.flatMap((f) => mealNumber(f.folder) ?? [])
      return { text: `No Meal ${String(meal)} on today’s list. ${mealsWords(numbers)}` }
    }
    const todo = foods.filter((f) => !f.done)
    if (todo.length === 0) {
      return { text: `Meal ${String(meal)} was already ticked. ${countWords(countOf(m))}` }
    }
    await tickDay(
      ctx,
      m.date,
      todo.map((f) => f.id),
      true,
    )
    await changed(ctx)
    ctx.log.info({ ticked: todo.length }, 'meal ticked from a message')
    const places = todo.map((f) => foods.indexOf(f)).join(',')
    return {
      text: `Meal ${String(meal)} ticked. ${countWords(countOf(await mealDay(ctx)))}`,
      buttons: [[{ text: '↩ Undo', command: `/meal undo ${m.date} ${String(meal)} ${places}` }]],
    }
  }

  /** An Undo under tickMeal's answer: unticks the foods it ticked, while that day is in progress. */
  async function untickMeal(
    ctx: PluginContext,
    date: string,
    meal: number,
    places: readonly number[],
  ): Promise<CommandReply> {
    const m = await mealDay(ctx)
    if (m.date !== date) return { text: 'That day has ended, so nothing was unticked.' }
    const foods = foodsOfMeal(m, meal)
    const ids = places.flatMap((i) => {
      const f = foods[i]
      return f?.done === true ? [f.id] : []
    })
    if (ids.length > 0) {
      await tickDay(ctx, date, ids, false)
      await changed(ctx)
    }
    ctx.log.info({ unticked: ids.length }, 'meal tick from a message undone')
    return { text: `↩ Undone. ${countWords(countOf(await mealDay(ctx)))}` }
  }

  /**
   * Counts a meal day as a fail day, or takes it back, and says how many fail days the last
   * FAIL_WINDOW_DAYS hold: the day in progress, or `on`, a day before it. A past day has ended,
   * so its record and the perfect days change with it: a fail day is never perfect, and one
   * taken back is perfect again when everything it needed was ticked. A day with no record gets
   * none: History shows it as a fail day from its row. Marking a day again changes nothing and
   * sends nothing.
   */
  async function markFail(
    ctx: PluginContext,
    failed: boolean,
    on?: string,
  ): Promise<{ result: string; date: string; failed: boolean; failDays: number }> {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    const date = on ?? today
    const day = weekdayOf(date)
    const named = `${day} ${date}`
    if (date > today) {
      throw new ActionError(
        'day_not_here_yet',
        `${named} hasn't come yet: the meal day in progress is ${s.cur} ${today}.`,
      )
    }
    if (date < addDays(today, -FAIL_MAX_DAYS)) {
      throw new ActionError(
        'day_too_old',
        `${named} is more than ${String(FAIL_MAX_DAYS)} days back: too old to mark.`,
      )
    }
    const was = await isFailed(ctx, date)
    if (was !== failed) {
      const at = ctx.now().toISOString()
      const mark = failed
        ? ctx.db
            .insert(failDays)
            .values({ date, byExtras: false, createdAt: at, updatedAt: at })
            .onConflictDoNothing()
        : ctx.db.delete(failDays).where(eq(failDays.date, date))
      // The day's last record, as History and the stats read it (a day ended twice has two).
      const [ended] =
        date < today
          ? await ctx.db
              .select()
              .from(history)
              .where(eq(history.date, date))
              .orderBy(desc(history.id))
              .limit(1)
          : []
      if (ended === undefined) {
        await mark
      } else {
        const record = recordWithFail(ended.record, failed)
        await ctx.db.batch([
          mark,
          ctx.db.update(history).set({ record }).where(eq(history.id, ended.id)),
          record.perfect === true
            ? ctx.db.insert(perfect).values({ date }).onConflictDoNothing()
            : ctx.db.delete(perfect).where(eq(perfect.date, date)),
        ])
      }
      await afterChange(ctx, date)
      ctx.emit(dayFailed, { date, day, failed, at })
      ctx.log.info({ failed, past: date < today }, 'fail day marked')
      await changed(ctx)
    }
    const n = failDatesIn(await readFailDates(ctx), today, FAIL_WINDOW_DAYS).length
    const tally = `${failDaysWords(n)} in the last ${String(FAIL_WINDOW_DAYS)} days.`
    const said =
      was === failed
        ? `${named} ${failed ? 'is already' : "isn't"} a fail day; nothing changed.`
        : failed
          ? `Counted ${named} as a fail day.`
          : `${named} is no longer a fail day.`
    return { result: `${said} ${tally}`, date, failed, failDays: n }
  }

  /**
   * The due food or pin some words name, as a list line shows it ("Meal 2: Rice (1 cup)"), or the
   * words themselves when none is due by them (#1117). Only reads.
   */
  async function dueName(ctx: PluginContext, words: string): Promise<string> {
    const s = await readState(ctx)
    const hit = findDue(await readPlan(ctx), s.week, s.cur, words)
    if (hit === undefined) return words
    return hit.pin || hit.group === '' ? hit.text : `${hit.group}: ${hit.text}`
  }

  async function checkText(ctx: PluginContext, words: string): Promise<string> {
    const s = await readState(ctx)
    const hit = findDue(await readPlan(ctx), s.week, s.cur, words)
    if (hit === undefined) {
      throw new ActionError('no_match', `No item matching '${words}' due on ${s.cur}.`, 404)
    }
    const on = `${s.cur} ${dayDate(s.week, s.cur)}`
    if (tickMap(await readTicks(ctx), s.cur).get(hit.id)?.done === true) {
      return `${hit.text} was already ticked for ${on}; nothing changed.`
    }
    await setTick(ctx, s.cur, hit.id, true)
    await keepState(ctx, s)
    ctx.log.info({}, 'item checked')
    return `Ticked ${hit.text} for ${on}.`
  }

  /** Refuses a day the day view can't open: one to come, or one before the calendar's first. */
  const reachable = (date: string, today: string, cur: Day): void => {
    const named = `${weekdayOf(date)} ${date}`
    if (date > today) {
      throw new ActionError(
        'day_not_here_yet',
        `${named} hasn't come yet: the meal day in progress is ${cur} ${today}.`,
      )
    }
    if (date < recentFrom(today)) {
      throw new ActionError(
        'day_too_old',
        `${named} is before ${recentFrom(today)}, the first day the calendar holds.`,
      )
    }
  }

  /**
   * A day already ended, as its record: the last one it has, or with none the record it would
   * get now, from the plan that was in force that day, with any tick the week in progress still
   * holds for it, its training put right (`kept`, its meal_training row), its fail day and its
   * extras. A record written this way is marked `late`.
   */
  const pastRecord = async (ctx: PluginContext, s: StateRow, date: string) => {
    const ended = await lastRecord(ctx, date)
    if (ended !== undefined) return { ended, record: ended.record, kept: undefined }
    const zone = ctx.owner().timeZone
    // The plan as that meal day ended: the next morning, when the day turned.
    const turned = utcOfLocal(
      `${addDays(date, 1)}T${String(DAY_TURNS_AT_HOUR).padStart(2, '0')}:00:00`,
      zone,
    )
    const cur = weekdayOf(date)
    const [kept] = await ctx.db.select().from(training).where(eq(training.date, date))
    const { record } = endOfDay({
      plan: await planAt(ctx, turned.toISOString()),
      week: mondayOf(date),
      cur,
      ticks: mondayOf(date) === s.week ? tickMap(await readTicks(ctx), cur) : new Map(),
      trained: kept?.trained ?? [],
      endedAt: localSeconds(ctx.now(), zone),
      failed: await isFailed(ctx, date),
      extras: recordExtras(await extrasOn(ctx, date), zone),
    })
    return { ended: undefined, record: { ...record, late: true } as unknown, kept }
  }

  /** One meal day for the Day tab (meal.day): the day in progress, or one before it. */
  async function dayView(ctx: PluginContext, asked?: string): Promise<DayView> {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    const date = asked ?? today
    reachable(date, today, s.cur)
    const from = recentFrom(today)
    if (date === today) {
      const m = await mealDay(ctx)
      const counted = [...m.foods.filter((f) => !f.optional), ...m.pins].filter(
        (i) => !optionalItem(null, i.item),
      )
      return {
        today,
        from,
        date,
        day: m.day,
        state: 'today',
        foods: m.foods,
        pins: m.pins,
        trained: m.trained,
        failed: m.failed,
        extras: m.extras,
        done: counted.filter((i) => i.done).length,
        due: counted.length,
      }
    }
    const { ended, record } = await pastRecord(ctx, s, date)
    return {
      today,
      from,
      date,
      day: weekdayOf(date),
      state: ended === undefined ? 'untracked' : 'ended',
      ...listOfRecord(record),
      trained: trainedIn(record),
      failed: await isFailed(ctx, date),
      extras: (await extrasOn(ctx, date)).map((e) => extraView(e, ctx.owner().timeZone)),
    }
  }

  /**
   * Ticks or unticks items on a meal day (meal.tick, meal.check with a date or a list). The day in
   * progress: the week's tick, as the list's circle sets it. A day already ended: its record, with
   * the counts and the perfect day worked out again, and the perfect days with it, in one batch;
   * a day nobody logged gets its record here, and its meal_training row moves into it. A day of
   * the week in progress keeps the week's tick in step, so the week's export says the same.
   */
  async function tickDayNow(
    ctx: PluginContext,
    date: string,
    ids: readonly string[],
    done: boolean,
  ) {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    reachable(date, today, s.cur)
    if (date === today) {
      await setTicks(ctx, s.cur, ids, done)
      await keepState(ctx, s)
      return
    }
    const { ended, record, kept } = await pastRecord(ctx, s, date)
    const at = localSeconds(ctx.now(), ctx.owner().timeZone)
    const plan = mondayOf(date) === s.week ? await readPlan(ctx) : EMPTY_PLAN
    let next: Record<string, unknown> = {}
    /** The same foods on the plan now, for the week's own ticks. */
    const now: string[] = []
    for (const [n, id] of ids.entries()) {
      const index = recordIndex(id)
      const ticked =
        index === null ? null : recordWithTick(n === 0 ? record : next, index, done, at)
      const item = index === null ? undefined : itemsIn(record)[index]
      if (ticked === null || item === undefined) {
        throw new ActionError('not_found', `No such item on ${weekdayOf(date)} ${date}.`, 404)
      }
      next = ticked
      const same =
        item.group === PINS
          ? plan.pins.find((p) => p.name === item.item)
          : plan.foods.find((x) => (x.folder ?? '') === item.group && x.text === item.item)
      if (same !== undefined) now.push(same.id)
    }
    const checkedAt = done ? at : null
    await ctx.db.batch([
      ended === undefined
        ? ctx.db.insert(history).values({ date, record: next })
        : ctx.db.update(history).set({ record: next }).where(eq(history.id, ended.id)),
      next.perfect === true
        ? ctx.db.insert(perfect).values({ date }).onConflictDoNothing()
        : ctx.db.delete(perfect).where(eq(perfect.date, date)),
      ...(kept === undefined ? [] : [ctx.db.delete(training).where(eq(training.date, date))]),
      ...now.map((item) => tickWrite(ctx, { day: weekdayOf(date), item, done, checkedAt })),
    ])
    await afterChange(ctx, date)
    ctx.log.info({ done, items: ids.length, late: ended === undefined }, 'past day ticked')
  }

  // Per core process: a day's ticks one at a time. A past day's tick is worked out from the
  // record it reads, so two at once (two circles tapped quickly, or the widget and Silas) would
  // build on the same record and the later write would undo the earlier tick, or a day nobody
  // logged would get two records.
  let ticking: Promise<unknown> = Promise.resolve()
  const tickDay = (
    ctx: PluginContext,
    date: string,
    ids: readonly string[],
    done: boolean,
  ): Promise<void> => {
    const run = ticking.then(() => tickDayNow(ctx, date, ids, done))
    ticking = run.catch(() => undefined)
    return run
  }

  /** /check's words on a day already ended (meal.check with a date). */
  async function checkOn(ctx: PluginContext, date: string, words: string): Promise<string> {
    const view = await dayView(ctx, date)
    if (view.state === 'today') return await checkText(ctx, words)
    const on = `${view.day} ${date}`
    const hit = findInDay(view, words)
    if (hit === undefined) {
      throw new ActionError('no_match', `No item matching '${words}' due on ${on}.`, 404)
    }
    if (hit.done) return `${hit.text} was already ticked for ${on}; nothing changed.`
    await tickDay(ctx, date, [hit.id], true)
    return `Ticked ${hit.text} for ${on}.`
  }

  /**
   * Several foods at once (meal.check with `items`, #1389), on the day in progress or `date`: each
   * food whose words fit it alone is ticked, all in one write, and the rest are named by the
   * words given, so a miss never stops the others. Refused when no words fit a food.
   */
  async function checkMany(
    ctx: PluginContext,
    words: readonly string[],
    date: string | undefined,
  ): Promise<string> {
    const view = await dayView(ctx, date)
    const on = `${view.day} ${view.date}`
    const ticked = new Map<string, string>()
    const already: string[] = []
    const missed: string[] = []
    for (const said of words) {
      const hits = matchesInDay(view, said)
      const [hit] = hits
      if (hit === undefined) missed.push(`Nothing due on ${on} matches '${said}'.`)
      else if (hits.length > 1) {
        missed.push(
          `'${said}' matches more than one food, so none was ticked: ${hits.map((h) => h.full).join(', ')}.`,
        )
      } else if (hit.done) already.push(hit.text)
      else ticked.set(hit.id, `${hit.text} ('${said}')`)
    }
    if (ticked.size === 0 && already.length === 0) {
      throw new ActionError('no_match', missed.join(' '), 404)
    }
    if (ticked.size > 0) await tickDay(ctx, view.date, [...ticked.keys()], true)
    ctx.log.info({ ticked: ticked.size, missed: missed.length }, 'items checked')
    return [
      ...(ticked.size > 0 ? [`Ticked for ${on}: ${[...ticked.values()].join(', ')}.`] : []),
      ...(already.length > 0 ? [`Already ticked for ${on}: ${already.join(', ')}.`] : []),
      ...missed,
    ].join(' ')
  }

  async function endTheDay(ctx: PluginContext): Promise<string> {
    const plan = await readPlan(ctx)
    const s = await readState(ctx)
    const was = s.cur
    // A day with extra food ends as a fail day (#1344): marked here, with its record.
    const ending = dayDate(s.week, s.cur)
    const eaten = await extrasOn(ctx, ending)
    const against = counting(eaten).length
    const marked = await isFailed(ctx, ending)
    const byExtras = against > 0 && !marked
    const { perfect: isPerfect, record } = endOfDay({
      plan,
      week: s.week,
      cur: s.cur,
      ticks: tickMap(await readTicks(ctx), s.cur),
      trained: s.trained,
      endedAt: localSeconds(ctx.now(), ctx.owner().timeZone),
      failed: marked || against > 0,
      extras: recordExtras(eaten, ctx.owner().timeZone),
    })
    const next = nextDay(s.week, s.cur)
    // The day's record and the move to the next day land together, or not at all.
    await ctx.db.batch([
      isPerfect
        ? ctx.db.insert(perfect).values({ date: record.date }).onConflictDoNothing()
        : ctx.db.delete(perfect).where(eq(perfect.date, record.date)),
      ctx.db.insert(history).values({ date: record.date, record }),
      ...(byExtras ? [failWrite(ctx, record.date)] : []),
      ...(next.rolled ? [ctx.db.delete(checks)] : []),
      stateWrite(ctx, { ...s, week: next.week, cur: next.cur, trained: [] }),
    ])
    await afterChange(ctx, record.date)
    const n = await streakOf(ctx, next.week, next.cur)
    ctx.log.info(
      { perfect: isPerfect, streak: n, rolled: next.rolled, extras: eaten.length },
      'meal day ended',
    )
    const at = ctx.now().toISOString()
    if (byExtras) ctx.emit(dayFailed, { date: record.date, day: was, failed: true, at })
    ctx.emit(dayEnded, { date: record.date, day: was, perfect: isPerfect, streak: n, at })
    // A day ended with something still unticked closes its reminder's open run at once (#1216):
    // dismissed, not left to its window to count as ignored. A complete day's run already ended
    // acted on its last tick. The day is logged either way, so a failure here is only logged.
    if (recordWithFail(record, false).perfect !== true) {
      // The engine keys a timed run by the calendar day it started on: a reminder set before the
      // day's turn (04:00) started on the calendar day after the meal day it is about.
      const today = ctx.dayOf()
      const keys =
        today !== record.date && mealDayOf(ctx, today) === record.date
          ? [record.date, today]
          : [record.date]
      for (const key of keys) {
        try {
          await ctx.nudges.end(REMINDER_NUDGE, key)
        } catch (err: unknown) {
          const error = err instanceof Error ? err.name : typeof err
          ctx.log.warn({ error }, "the reminder's run could not be ended")
        }
      }
    }
    return endedWords(was, record, n, against, next.cur)
  }

  /**
   * Takes back the last End day (meal.undo_end_day, `/endday undo`, the body's Undo; #1435) while
   * the calendar is still on the day it ended: past that, the catch-up would end it again at once,
   * and a later fix is a tick on the past day. The day's log entry, its perfect day and the fail
   * day its extra food made go, and the day is in progress again with its training and its ticks
   * (put back from its record when the week had rolled over), all in one write. A day the
   * catch-up ended, or a stray second undo, has nothing to take back.
   */
  async function undoTheEnd(ctx: PluginContext): Promise<string> {
    const s = await readState(ctx)
    const date = addDays(dayDate(s.week, s.cur), -1)
    const ended = date === calendarDay(ctx) ? await lastRecord(ctx, date) : undefined
    const record = ended?.record as { auto?: unknown } | undefined
    if (ended === undefined || record?.auto === true) {
      ctx.log.info({ undone: false }, 'meal day end not undone')
      return 'Nothing to undo: no day was ended today.'
    }
    const day = weekdayOf(date)
    const week = mondayOf(date)
    const rolled = week !== s.week
    // Over a new week the ticks were cleared: the record's ticked foods go back, by their names
    // on the plan, as a past day's tick finds them.
    const plan = rolled ? await readPlan(ctx) : EMPTY_PLAN
    const back = rolled
      ? itemsIn(ended.record).flatMap((item) => {
          if (!item.checked) return []
          const same =
            item.group === PINS
              ? plan.pins.find((p) => p.name === item.item)
              : plan.foods.find((x) => (x.folder ?? '') === item.group && x.text === item.item)
          return same === undefined
            ? []
            : [tickWrite(ctx, { day, item: same.id, done: true, checkedAt: item.checkedAt })]
        })
      : []
    await ctx.db.batch([
      ctx.db.delete(history).where(eq(history.id, ended.id)),
      ctx.db.delete(perfect).where(eq(perfect.date, date)),
      ctx.db.delete(failDays).where(and(eq(failDays.date, date), eq(failDays.byExtras, true))),
      ...(rolled ? [ctx.db.delete(checks)] : []),
      ...back,
      stateWrite(ctx, { ...s, week, cur: day, trained: trainedIn(ended.record) }),
    ])
    await afterChange(ctx, date)
    ctx.log.info({ undone: true, rolled, ticks: back.length }, 'meal day end undone')
    return `↩ Undone. ${day} is back in progress.`
  }

  /** An ended day's last record, as History and the stats read it; undefined with none. */
  const lastRecord = async (ctx: PluginContext, date: string) => {
    const [ended] = await ctx.db
      .select()
      .from(history)
      .where(eq(history.date, date))
      .orderBy(desc(history.id))
      .limit(1)
    return ended
  }

  /**
   * The meal day an extra lands on, and when it was eaten: `date` when given, else `today` (the
   * meal day in progress). With no `time`, a food on the day in progress was eaten now, and one
   * put on a past day has no time. A time said without a date can name a day already ended:
   * before DAY_TURNS_AT_HOUR and still to come tonight, it was last night, on the meal day
   * before; and after End day (the day in progress then runs a day ahead of the clock), a time
   * from before the day was ended is on that ended day.
   */
  const placeExtra = async (
    ctx: PluginContext,
    today: string,
    input: { time?: string | undefined; date?: string | undefined },
  ): Promise<{ day: string; eaten: Date | null }> => {
    const now = ctx.now()
    const zone = ctx.owner().timeZone
    const calendar = calendarDay(ctx)
    const date = input.date ?? today
    if (input.time === undefined) return { day: date, eaten: date === today ? now : null }
    const clockDay = date > calendar ? calendar : date
    const eaten = eatenAtOn(clockDay, input.time, zone)
    if (input.date !== undefined) return { day: date, eaten }
    if (eaten.getTime() > now.getTime()) {
      const night = eatenAtOn(addDays(clockDay, -1), input.time, zone)
      const early = Number(input.time.slice(0, 2)) < DAY_TURNS_AT_HOUR
      return early && night.getTime() <= now.getTime()
        ? { day: addDays(clockDay, -1), eaten: night }
        : { day: date, eaten }
    }
    if (date > calendar) {
      const record = (await lastRecord(ctx, calendar))?.record as { endedAt?: unknown } | undefined
      const endedAt = record?.endedAt
      if (typeof endedAt === 'string' && eaten.getTime() < utcOfLocal(endedAt, zone).getTime()) {
        return { day: calendar, eaten }
      }
    }
    return { day: date, eaten }
  }

  /**
   * Logs an extra food (meal.add_extra, /extra): on the meal day in progress, or on a day before
   * it (placeExtra says which). The day in progress ends as a fail day while it has any; a day
   * already ended is made a fail day at once, its record and the perfect days with it, in one
   * batch with the extra. A cheat meal, by the owner's word or by their cheat meal day, changes
   * neither.
   */
  async function logExtra(
    ctx: PluginContext,
    input: {
      food: string
      foods?: ExtraFood[] | undefined
      cheat?: boolean | undefined
      reason?: ExtraReason | undefined
      time?: string | undefined
      date?: string | undefined
    },
  ): Promise<{
    result: string
    id: string
    date: string
    extras: number
    failed: boolean
    cheat: boolean
  }> {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    const asked = input.date ?? today
    if (asked > today) {
      throw new ActionError(
        'day_not_here_yet',
        `${weekdayOf(asked)} ${asked} hasn't come yet: the meal day in progress is ${s.cur} ${today}.`,
      )
    }
    if (asked < addDays(today, -FAIL_MAX_DAYS)) {
      throw new ActionError(
        'day_too_old',
        `${weekdayOf(asked)} ${asked} is more than ${String(FAIL_MAX_DAYS)} days back: too old to log on.`,
      )
    }
    const food = squash(input.food)
    if (food === '') throw new ActionError('no_food', 'Say what was eaten.', 400)
    const now = ctx.now()
    const { day: date, eaten } = await placeExtra(ctx, today, input)
    const named = `${weekdayOf(date)} ${date}`
    if (eaten !== null && eaten.getTime() > now.getTime()) {
      throw new ActionError(
        'time_not_here_yet',
        `${String(input.time)} on ${named} hasn't come yet.`,
        400,
      )
    }
    const id = uuidv7()
    const at = now.toISOString()
    const cheat = input.cheat ?? (await isCheatDay(ctx, date))
    // Estimated later when Silas gave none; an empty list from Silas is no estimate.
    const foods = cleanFoods(input.foods ?? [])
    const row = {
      id,
      day: date,
      food,
      reason: input.reason ?? null,
      eatenAt: eaten?.toISOString() ?? null,
      createdAt: at,
      updatedAt: at,
      cheat,
      foods: foods.length === 0 ? null : foods,
    }
    const insert = ctx.db.insert(extras).values(row)
    const was = await isFailed(ctx, date)
    const past = date < today
    const failed = was || (past && !cheat)
    if (past) {
      // The day has ended: the extra, the fail day, its record and the perfect days land
      // together, or not at all.
      const rows = [...(await extrasOn(ctx, date)), row]
      await ctx.db.batch([insert, ...(await endedWrites(ctx, date, rows, was, failed))])
      await afterChange(ctx, date)
    } else {
      await insert
    }
    ctx.emit(extraLogged, { extraId: id, date, day: weekdayOf(date), logged: true, at })
    if (failed && !was) ctx.emit(dayFailed, { date, day: weekdayOf(date), failed: true, at })
    ctx.log.info(
      {
        past,
        cheat,
        failed: failed && !was,
        timed: input.time !== undefined,
        reasoned: input.reason !== undefined,
      },
      'extra food logged',
    )
    await changed(ctx)
    const tail = cheat
      ? `It doesn't count against ${named}.`
      : past
        ? was
          ? `${named} was already a fail day.`
          : `${named} is a fail day now.`
        : was
          ? `${named} is already a fail day.`
          : `${named} counts as a fail day when it ends.`
    return {
      result: `Logged ${food} as ${cheat ? 'the cheat meal' : 'extra food'} for ${named}. ${tail}`,
      id,
      date,
      extras: (await extrasOn(ctx, date)).length,
      failed,
      cheat,
    }
  }

  /** Whether `date` falls on the weekday the owner set as their cheat meal day. */
  const isCheatDay = async (ctx: PluginContext, date: string): Promise<boolean> =>
    (await ctx.wants())[CHEAT_DAY] === weekdayOf(date)

  /**
   * The writes that put an ended day in step with its extras (`rows`, as they will be): its
   * record's list, and when the day becomes a fail day or stops being one, its mark, its record
   * and the perfect days.
   */
  const endedWrites = async (
    ctx: PluginContext,
    date: string,
    rows: readonly ExtraRow[],
    was: boolean,
    failed: boolean,
  ) => {
    const ended = await lastRecord(ctx, date)
    const listed =
      ended === undefined
        ? undefined
        : recordWithExtras(ended.record, recordExtras(rows, ctx.owner().timeZone))
    const record = listed === undefined || was === failed ? listed : recordWithFail(listed, failed)
    return [
      ...(ended === undefined
        ? []
        : [ctx.db.update(history).set({ record }).where(eq(history.id, ended.id))]),
      ...(was === failed
        ? []
        : [
            failed ? failWrite(ctx, date) : ctx.db.delete(failDays).where(eq(failDays.date, date)),
            !failed && record?.perfect === true
              ? ctx.db.insert(perfect).values({ date }).onConflictDoNothing()
              : ctx.db.delete(perfect).where(eq(perfect.date, date)),
          ]),
    ]
  }

  /**
   * Turns an extra into a cheat meal, or back (meal.mark_cheat). On the day in progress that
   * decides how it ends; a day already ended stops being a fail day once no extra food that
   * counts is left on it, unless the owner marked the day, and is one again when there is.
   */
  async function setCheat(
    ctx: PluginContext,
    id: string,
    cheat: boolean,
  ): Promise<{ result: string; date: string; failed: boolean }> {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    const [row] = await ctx.db.select().from(extras).where(eq(extras.id, id))
    if (row === undefined) throw new ActionError('not_found', 'No extra food with that id.', 404)
    const date = row.day
    const named = `${weekdayOf(date)} ${date}`
    const was = await isFailed(ctx, date)
    const kind = cheat ? 'the cheat meal' : 'extra food'
    if (row.cheat === cheat) {
      return { result: `${row.food} is already ${kind} on ${named}.`, date, failed: was }
    }
    const at = ctx.now().toISOString()
    const write = ctx.db.update(extras).set({ cheat, updatedAt: at }).where(eq(extras.id, id))
    const rows = (await extrasOn(ctx, date)).map((r) => (r.id === id ? { ...r, cheat } : r))
    const against = counting(rows).length > 0
    const past = date < today
    const [mark] = await ctx.db.select().from(failDays).where(eq(failDays.date, date))
    const failed = !past ? was : cheat ? was && (against || mark?.byExtras === false) : true
    if (past) {
      await ctx.db.batch([write, ...(await endedWrites(ctx, date, rows, was, failed))])
      await afterChange(ctx, date)
    } else {
      await write
    }
    if (failed !== was) ctx.emit(dayFailed, { date, day: weekdayOf(date), failed, at })
    ctx.log.info({ past, cheat, failed }, 'extra food marked')
    await changed(ctx)
    const tail = past
      ? failed
        ? `${named} is a fail day.`
        : `${named} isn't a fail day.`
      : was
        ? `${named} is still counted as a fail day.`
        : against
          ? `${named} counts as a fail day when it ends.`
          : `It doesn't count against ${named}.`
    return { result: `${row.food} is ${kind} now. ${tail}`, date, failed }
  }

  // Per core process: one estimate at a time, so two foods logged quickly aren't asked about twice.
  let estimating: Promise<unknown> = Promise.resolve()
  const estimate = (ctx: PluginContext): Promise<number> => {
    const run = estimating.then(async () => {
      const filled = await estimateMissing(ctx)
      if (filled > 0) await changed(ctx)
      return filled
    })
    estimating = run.catch(() => undefined)
    return run
  }

  /** Removes an extra food by its id (meal.remove_extra). An ended day stays a fail day. */
  async function dropExtra(
    ctx: PluginContext,
    id: string,
  ): Promise<{ result: string; date: string; extras: number }> {
    const s = await readState(ctx)
    const today = dayDate(s.week, s.cur)
    const [row] = await ctx.db.select().from(extras).where(eq(extras.id, id))
    if (row === undefined) throw new ActionError('not_found', 'No extra food with that id.', 404)
    const date = row.day
    const named = `${weekdayOf(date)} ${date}`
    const rest = (await extrasOn(ctx, date)).filter((r) => r.id !== id)
    const ended = date < today ? await lastRecord(ctx, date) : undefined
    const remove = ctx.db.delete(extras).where(eq(extras.id, id))
    if (ended === undefined) {
      await remove
    } else {
      // An ended day's record loses the extra with its row, or neither does.
      const list = recordExtras(rest, ctx.owner().timeZone)
      await ctx.db.batch([
        remove,
        ctx.db
          .update(history)
          .set({ record: recordWithExtras(ended.record, list) })
          .where(eq(history.id, ended.id)),
      ])
      await afterChange(ctx, date)
    }
    ctx.emit(extraLogged, {
      extraId: id,
      date,
      day: weekdayOf(date),
      logged: false,
      at: ctx.now().toISOString(),
    })
    ctx.log.info({ past: date < today }, 'extra food removed')
    await changed(ctx)
    const left = counting(rest).length
    const failed = await isFailed(ctx, date)
    const tail =
      date < today
        ? failed
          ? ` ${named} stays a fail day until that is taken back.`
          : ''
        : left > 0
          ? ` ${String(left)} extra ${left === 1 ? 'food' : 'foods'} left on ${named}: it still ends as a fail day.`
          : failed
            ? ` ${named} is still counted as a fail day.`
            : row.cheat
              ? ''
              : ` ${named} no longer ends as a fail day.`
    return {
      result: `Removed ${row.food} from ${named}'s extra food.${tail}`,
      date,
      extras: rest.length,
    }
  }

  async function edit(ctx: PluginContext, change: string): Promise<string> {
    if (editing)
      throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
    editing = true
    ctx.emit(updated, { at: ctx.now().toISOString() })
    try {
      const current = await readPlan(ctx)
      const reply = await ctx.ai.askJson(EditReply, {
        model: 'claude-sonnet-5-5',
        effort: 'low',
        maxTokens: 8_000,
        aboutOwner: true,
        system: EDIT_SYSTEM,
        messages: [
          {
            role: 'user',
            content: `CURRENT PLAN:\n${JSON.stringify(withIds(current), null, 2)}\n\nREQUEST: ${change}`,
          },
        ],
      })
      const next = applyEdit(current, reply.output.plan)
      if (next.foods.length === 0) throw new ActionError('ai_no_plan', 'AI returned no plan', 422)
      await replacePlan(ctx, next, 'edit')
      ctx.log.info(
        { foods: next.foods.length, folders: next.folders.length, usd: reply.usd },
        'plan edited',
      )
      return reply.output.summary
    } finally {
      editing = false
      await changed(ctx)
    }
  }

  return definePlugin({
    manifest,
    // The reminder's and the training question's `met` and their texts at send time (#782) read
    // the stored day, never catching up.
    knows: {
      dailyLine,
      active,
      met: async (want, day, ctx) =>
        want.name === CHEAT_DAY
          ? null
          : want.name === TRAINING_AT
            ? await trainingMet(day, ctx)
            : await met(want, day, ctx),
      nudgeText: async (run, ctx) =>
        run.nudge === TRAINING_NUDGE
          ? await trainingNudgeText(run, ctx)
          : await nudgeText(run, ctx),
    },
    // The split's days mean the portal ("did chest today"), each part of a day's name too; a bare
    // "rest" is too common a word ("rest day" is a keyword).
    terms: async (ctx) => {
      const split = (await readPlan(ctx)).split
      const parts = split.flatMap((d) => d.split(/\s*(?:&|\+|\/|,|\band\b)\s*/i))
      const terms = [...split, ...parts].map((t) => t.trim())
      return [...new Set(terms.filter((t) => t.length > 2 && t.toLowerCase() !== 'rest'))]
    },
    // The day's next check (#388), from the list the widget shows. Like the dashboard read, it may
    // roll a new day over first (one batch: whole or not at all).
    glance: async (viewId, ctx) =>
      viewId === MEAL_NEXT_VIEW ? nextFood(await dashboardOf(ctx)) : null,
    // Nothing to connect: it works on an empty home (#206).
    status: () => READY,
    actions: [
      implement(today, async (_input, ctx) => ({ ok: true, ...(await mealDay(ctx)) })),

      // A rule's check (#1419), read as the daily summary and the reminder read the day, without
      // catching the week up; no food is named.
      implement(todayCheck, async (_input, ctx) => {
        const day = ctx.dayOf()
        return { logged: await active(day, ctx), allTicked: await allTicked(ctx, day) }
      }),

      implement(planAction, async (_input, ctx) => {
        const plan = await readPlan(ctx)
        return {
          ok: true,
          plan: {
            split: [...plan.split],
            foods: plan.foods.map((f) => ({
              text: f.text,
              folder: f.folder ?? null,
              optional: optionalItem(f.folder ?? null, f.text),
            })),
            folders: [...plan.folders],
            pins: toLegacy(plan).pins,
          },
        }
      }),

      implement(
        check,
        async ({ item, items, date }, ctx) => {
          const result =
            item === undefined || items !== undefined
              ? await checkMany(ctx, foodsOf({ item, items }), date)
              : date === undefined
                ? await checkText(ctx, item)
                : await checkOn(ctx, date, item)
          await changed(ctx)
          // The training question is about today: a tick put on a past day doesn't raise it.
          const ask = date === undefined ? await trainingAsk(ctx) : null
          return { ok: true, result, ...(ask === null ? {} : { ask }) }
        },
        // A held tick in words (#1117): "Tick Meal 2: Rice (1 cup)", as /check would find it; one
        // on a past day names the day and keeps the owner's words (its list isn't read here).
        {
          describe: async ({ item, items, date }, ctx) => {
            const words = foodsOf({ item, items })
            if (date !== undefined) return `Tick ${words.join(', ')} on ${weekdayOf(date)} ${date}`
            // Of a list, only a food the words fit alone is ticked: the rest keep the words.
            const day = items === undefined ? null : await dayView(ctx)
            const names = await Promise.all(
              words.map(async (w) => {
                if (day === null) return await dueName(ctx, w)
                const hits = matchesInDay(day, w)
                return hits.length === 1 ? (hits[0]?.full ?? w) : w
              }),
            )
            return `Tick ${names.join(', ')}`
          },
        },
      ),

      implement(
        train,
        async ({ split: said, date: asked }, ctx) => {
          const plan = await readPlan(ctx)
          const s = await readState(ctx)
          // No date, or the day in progress's: that day, as always. Else a day already ended,
          // within the calendar's four weeks.
          const today = dayDate(s.week, s.cur)
          const date = asked ?? today
          const on = `${weekdayOf(date)} ${date}`
          if (date > today) {
            throw new ActionError(
              'day_not_here_yet',
              `${on} hasn't come yet: the meal day in progress is ${s.cur} ${today}.`,
            )
          }
          if (date < addDays(today, -TRAIN_MAX_DAYS)) {
            throw new ActionError(
              'day_too_old',
              `${on} is more than ${String(TRAIN_MAX_DAYS)} days back: too far back to change its training.`,
            )
          }
          const next = trainingFrom(said, plan.split)
          if (date === today) await saveTraining(ctx, s, plan.split, next)
          else sendTraining(ctx, date, await trainPast(ctx, date, next), next)
          ctx.log.info({ days: next.length, past: date !== today }, 'training logged')
          await changed(ctx)
          return {
            ok: true,
            result:
              next.length === 0
                ? `Cleared the training for ${on}.`
                : `Logged ${next.join(' + ')} for ${on}.`,
            trained: next,
          }
        },
        // The held log in words (#1117), as the owner's words name the days.
        {
          describe: ({ split, date }) => {
            const of =
              date === undefined
                ? "the day's training"
                : `the training of ${weekdayOf(date)} ${date}`
            return split.length === 0 ? `Clear ${of}` : `Log ${split.join(' + ')} as ${of}`
          },
        },
      ),

      implement(editPlan, async ({ change }, ctx) => ({
        ok: true,
        result: await edit(ctx, change),
      })),

      implement(
        changePlan,
        async ({ changes }, ctx) => {
          if (editing)
            throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
          // Held while it reads and saves, so an AI edit or a PDF can't start on the old plan.
          editing = true
          try {
            const { plan: next, summary } = applyChanges(
              await readPlan(ctx),
              changes,
              calendarDay(ctx),
            )
            await replacePlan(ctx, next, 'change')
            ctx.log.info(
              { changes: changes.length, foods: next.foods.length, folders: next.folders.length },
              'plan changed',
            )
            await changed(ctx)
            return { ok: true, result: summary }
          } finally {
            editing = false
          }
        },
        // The held changes in words (#1117): "Add Toast to Meal 1; Make Rice optional".
        { describe: ({ changes }) => changesLine(changes) },
      ),

      implement(historyAction, async ({ from, to }, ctx) => {
        if (from !== undefined && to !== undefined && from > to) {
          throw new ActionError(
            'bad_range',
            `The range starts (${from}) after it ends (${to}).`,
            400,
          )
        }
        const s = await readState(ctx)
        const stats = historyStats(await readHistory(ctx), from, to, await excusedDays(ctx))
        const n = await streakOf(ctx, s.week, s.cur)
        ctx.log.info({ days: stats.days }, 'adherence stats read')
        return { ok: true, streak: n, ...stats }
      }),

      implement(
        endDay,
        async (_input, ctx) => {
          const result = await endTheDay(ctx)
          await changed(ctx)
          return { ok: true, result }
        },
        { describe: () => 'End the meal day and log it' },
      ),

      implement(
        undoEndDay,
        async (_input, ctx) => {
          const result = await undoTheEnd(ctx)
          await changed(ctx)
          return { ok: true, result }
        },
        { describe: () => 'Take back the last End day' },
      ),

      implement(
        failDay,
        async ({ failed, date }, ctx) => ({ ok: true, ...(await markFail(ctx, failed, date)) }),
        // The held mark in words, naming the day it lands on: the day asked for, else the stored
        // day, or the calendar's when the day would roll over first. Only reads (no catch-up).
        {
          describe: async ({ failed, date: asked }, ctx) => {
            const s = await loadState(ctx)
            const stored = dayDate(s.week, s.cur)
            const calendar = calendarDay(ctx)
            const date = asked ?? (stored >= calendar ? stored : calendar)
            const on = `${weekdayOf(date)} ${date}`
            return failed ? `Count ${on} as a fail day` : `Take the fail day off ${on}`
          },
        },
      ),

      implement(failDaysRead, async ({ days }, ctx) => {
        const s = await readState(ctx)
        const today = dayDate(s.week, s.cur)
        const all = await readFailDates(ctx)
        const dates = failDatesIn(all, today, days)
        return {
          ok: true,
          today,
          failedToday: dates[0] === today,
          days,
          count: dates.length,
          dates,
          total: all.length,
        }
      }),

      implement(
        addExtra,
        async (input, ctx) => ({ ok: true, ...(await logExtra(ctx, input)) }),
        // The held log in words, naming the day it lands on as meal.fail_day's does. Only reads.
        {
          describe: async ({ food, cheat, reason, time, date: asked }, ctx) => {
            const s = await loadState(ctx)
            const stored = dayDate(s.week, s.cur)
            const calendar = calendarDay(ctx)
            const { day: date } = await placeExtra(ctx, stored >= calendar ? stored : calendar, {
              time,
              date: asked,
            })
            const more = [time === undefined ? null : `at ${time}`, reason ?? null].filter(
              (m) => m !== null,
            )
            const kind = (cheat ?? (await isCheatDay(ctx, date))) ? 'the cheat meal' : 'extra food'
            return `Log "${squash(food)}" as ${kind} on ${weekdayOf(date)} ${date}${more.length === 0 ? '' : ` (${more.join(', ')})`}`
          },
        },
      ),

      implement(
        removeExtra,
        async ({ id }, ctx) => ({ ok: true, ...(await dropExtra(ctx, id)) }),
        // The held removal in words, naming the food the id names; null when it is gone.
        {
          describe: async ({ id }, ctx) => {
            const [row] = await ctx.db.select().from(extras).where(eq(extras.id, id))
            return row === undefined
              ? null
              : `Remove "${row.food}" from the extra food of ${weekdayOf(row.day)} ${row.day}`
          },
        },
      ),

      implement(
        markCheat,
        async ({ id, cheat }, ctx) => ({ ok: true, ...(await setCheat(ctx, id, cheat)) }),
        {
          describe: async ({ id, cheat }, ctx) => {
            const [row] = await ctx.db.select().from(extras).where(eq(extras.id, id))
            return row === undefined
              ? null
              : `Count "${row.food}" on ${weekdayOf(row.day)} ${row.day} as ${cheat ? 'the cheat meal' : 'extra food'}`
          },
        },
      ),

      implement(estimateExtras, async (_input, ctx) => ({
        ok: true,
        estimated: await estimate(ctx),
      })),

      implement(extrasRead, async ({ days }, ctx) => {
        const s = await readState(ctx)
        const today = dayDate(s.week, s.cur)
        const zone = ctx.owner().timeZone
        const from = addDays(today, 1 - days)
        const rows = await extrasBetween(ctx, from, today)
        // Whole weeks, so a week the window cuts still compares with the others.
        const oldest = addDays(mondayOf(today), -7 * (MAX_WEEKS - 1))
        const weeksFrom = mondayOf(from) > oldest ? mondayOf(from) : oldest
        const weighIns = await weighInsOf(ctx, weeksFrom, today)
        const inWeeks = await extrasBetween(ctx, weeksFrom, today)
        ctx.log.info({ days, extras: rows.length }, 'extra food read')
        const out = {
          ok: true,
          today,
          days,
          ...extrasStats(rows, zone),
          weeks: offPlanWeeks(
            weeksFrom,
            today,
            inWeeks.map((r) => ({ day: r.day, cheat: r.cheat, kcal: kcalOf(r.foods) })),
            weighIns?.byDate ?? null,
          ),
          weightUnit: weighIns?.unit ?? null,
          extras: rows
            .toReversed()
            .slice(0, EXTRAS_MAX_LISTED)
            .map((r) => {
              const { id, food, reason, time, cheat, kcal } = extraView(r, zone)
              const on = { date: r.day, day: weekdayOf(r.day) }
              return { id, food, reason, time, cheat, kcal, ...on }
            }),
          more: Math.max(0, rows.length - EXTRAS_MAX_LISTED),
        }
        // Long entries could overflow the tool result, which would cut the newest weeks: the
        // oldest entries go first.
        while (JSON.stringify(out).length > MAX_STATS_CHARS && out.extras.length > 0) {
          out.extras.pop()
          out.more++
        }
        return out
      }),

      implement(ask, async ({ question }, ctx) => {
        const plan = await readPlan(ctx)
        const lines = (await readHistory(ctx)).slice(-ASK_DAYS).map((r) => JSON.stringify(r))
        const tracker = trackerOf(
          plan,
          await readState(ctx),
          await readTicks(ctx),
          await readPerfect(ctx),
        )
        const reply = await ctx.ai.ask({
          model: 'claude-sonnet-5-5',
          effort: 'low',
          maxTokens: 2_000,
          aboutOwner: true,
          system: ASK_SYSTEM,
          messages: [
            {
              role: 'user',
              content: `PLAN:\n${JSON.stringify(toLegacy(plan))}\n\nHISTORY (${String(lines.length)} days):\n${lines.join('\n')}\n\nCURRENT WEEK STATE:\n${JSON.stringify(tracker)}\n\nQUESTION: ${question}`,
            },
          ],
        })
        ctx.log.info({ days: lines.length, usd: reply.usd }, 'adherence question answered')
        return { ok: true, answer: reply.text }
      }),

      implement(dashboard, async (_input, ctx) => await dashboardOf(ctx)),

      implement(dayAction, async ({ date }, ctx) => await dayView(ctx, date)),

      implement(tickAction, async ({ date, id, done }, ctx) => {
        await tickDay(ctx, date, [id], done)
        await changed(ctx)
        return await dayView(ctx, date)
      }),

      // The calendar's four weeks, with the Weight portal's weigh-ins and WHOOP's recovery,
      // strain and sleep when they are on (`uses`): one call each for the four weeks.
      implement(recent, async (_input, ctx) => {
        const s = await readState(ctx)
        const plan = await readPlan(ctx)
        const date = dayDate(s.week, s.cur)
        const from = recentFrom(date)
        // A past day's training put right on a day with no record (a row a day: a small read).
        const kept = await ctx.db.select().from(training).where(gte(training.date, from))
        return recentOf({
          today: date,
          records: await readHistory(ctx),
          due: dueOn(plan, s.week, s.cur),
          ticks: tickMap(await readTicks(ctx), s.cur),
          trained: s.trained,
          split: plan.split,
          failed: new Set(await readFailDates(ctx)),
          training: new Map(kept.map((k) => [k.date, k.trained])),
          weighIns: await weighInsOf(ctx, from, date),
          whoop: await whoopDaysOf(ctx, from, date),
          extras: extrasByDay(await extrasBetween(ctx, from, date), ctx.owner().timeZone),
          excused: await excusedDays(ctx),
        })
      }),

      implement(
        clearWeek,
        async (_input, ctx) => {
          const s = await readState(ctx)
          await ctx.db.batch([ctx.db.delete(checks), stateWrite(ctx, { ...s, trained: [] })])
          ctx.log.info({}, 'week cleared')
          await changed(ctx)
          return { ok: true, result: `Cleared every tick for the week of ${s.week}.` }
        },
        { describe: () => 'Untick everything in the week in progress' },
      ),

      implement(toggle, async ({ day, id, done }, ctx) => {
        const s = await readState(ctx)
        await setTick(ctx, day, id, done)
        await keepState(ctx, s)
        await changed(ctx)
        return await dashboardOf(ctx)
      }),

      implement(splitAction, async ({ name, reset }, ctx) => {
        const plan = await readPlan(ctx)
        const s = await readState(ctx)
        let next = { ...s.split }
        let trained = [...s.trained]
        if (reset) {
          next = {}
        } else {
          if (name === undefined || !plan.split.includes(name)) {
            throw new ActionError('not_found', 'No such split day.', 404)
          }
          next[name] = next[name] !== true
          trained = trained.filter((t) => t !== name)
          if (next[name]) trained.push(name)
          // As v0.1: once every chip is on, they all start over.
          if (plan.split.every((d) => next[d] === true)) next = {}
        }
        await saveState(ctx, { ...s, split: next, trained })
        sendTraining(ctx, dayDate(s.week, s.cur), s.trained, trained)
        await changed(ctx)
        return await dashboardOf(ctx)
      }),

      // Into a folder: the food goes after the folder's last food; out of its folder: it stays
      // where it is on the list. Its ticks follow its id either way. It holds the edit guard as
      // change_plan does, so an AI edit or a PDF never saves over it, nor it over them.
      implement(move, async ({ id, to }, ctx) => {
        if (editing)
          throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
        editing = true
        try {
          const plan = await readPlan(ctx)
          const food = plan.foods.find((f) => f.id === id)
          if (food === undefined || (to !== null && !plan.folders.includes(to))) {
            throw new ActionError('not_found', 'No such food or folder.', 404)
          }
          if ((food.folder ?? null) !== to) {
            const twin = plan.foods.some(
              (f) =>
                f !== food &&
                (f.folder ?? null) === to &&
                f.text.toLowerCase() === food.text.toLowerCase(),
            )
            if (twin) {
              throw new ActionError('exists', `There is already a "${food.text}" there.`, 409)
            }
            const moved = to === null ? { id: food.id, text: food.text } : { ...food, folder: to }
            const rest = plan.foods.filter((f) => f !== food)
            const last = to === null ? -1 : rest.findLastIndex((f) => f.folder === to)
            const foods =
              to === null
                ? plan.foods.map((f) => (f === food ? moved : f))
                : last < 0
                  ? [...rest, moved]
                  : [...rest.slice(0, last + 1), moved, ...rest.slice(last + 1)]
            await savePlan(ctx, { ...plan, foods }, 'move')
            await changed(ctx)
          }
        } finally {
          editing = false
        }
        return await dashboardOf(ctx)
      }),

      implement(importPdf, async ({ pdf }, ctx) => {
        if (editing)
          throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
        editing = true
        try {
          // Read before the AI call. A stored plan that can't be read ('bad_plan') is replaced
          // whole: a PDF starts the week's ticks afresh anyway, and the bad version stays in the
          // history beneath the new one.
          const current = await readPlan(ctx).catch((err: unknown) => {
            if (err instanceof ActionError && err.code === 'bad_plan') return EMPTY_PLAN
            throw err
          })
          const reply = await ctx.ai.askJson(PdfReply, {
            model: 'claude-sonnet-5-5',
            effort: 'medium',
            maxTokens: 8_000,
            aboutOwner: true,
            system: PDF_SYSTEM,
            messages: [
              {
                role: 'user',
                content: [
                  {
                    type: 'text',
                    text: `Here is the plan from a coach. Today is ${ctx.dayOf()}. Build the tracker JSON.`,
                  },
                  { type: 'document', mediaType: 'application/pdf', data: pdf },
                ],
              },
            ],
          })
          const out = reply.output
          if (out.split.length === 0 || (out.meals.length === 0 && out.foods.length === 0)) {
            throw new ActionError('ai_no_plan', 'AI reply missing split or meals', 422)
          }
          // Its meals become folders; foods outside any meal go on the list (the '' group).
          const next = fromLegacy(
            {
              split: out.split,
              groups: [
                ...out.meals.map((m) => ({ name: m.name, items: m.foods })),
                ...(out.foods.length === 0 ? [] : [{ name: '', items: out.foods }]),
              ],
              pins: out.pins.map((p) => ({
                name: p.name,
                ...(p.days === null ? {} : { days: p.days }),
                ...(p.everyDays === null ? {} : { everyDays: p.everyDays }),
                ...(p.start === null ? {} : { start: p.start }),
              })),
            },
            current === EMPTY_PLAN ? null : current,
          )
          await savePlan(ctx, next, 'pdf')
          // As v0.1: a new plan starts the split and the week's ticks afresh.
          await ctx.db.delete(checks)
          await saveState(ctx, { ...(await readState(ctx)), split: {} })
          ctx.log.info(
            {
              foods: next.foods.length,
              folders: next.folders.length,
              pins: next.pins.length,
              usd: reply.usd,
            },
            'plan imported from PDF',
          )
        } finally {
          editing = false
        }
        await changed(ctx)
        return await dashboardOf(ctx)
      }),
    ],
    events: [updated, checked, trainingLogged, dayFailed, extraLogged, dayEnded],
    // Each ended meal day and fail day on the shared timeline (#105, server/timeline.ts), from
    // meal_history and meal_fail_days. Every write above that changes a day's record or its fail
    // day rewrites that day after it lands.
    timeline: { backfill },
    jobs: [
      defineJob({
        name: 'meal.turn_day',
        description:
          'Moves the meal day on to the calendar day each morning, logging the day before.',
        schedule: `1 ${String(DAY_TURNS_AT_HOUR)} * * *`,
        catchUp: true,
        quiet: true,
        run: (ctx) => catchUp(ctx),
      }),
      defineJob({
        name: 'meal.export',
        description:
          "Writes the plan, the week and the history in v0.1's formats to the owner's export folders, nightly.",
        schedule: '10 3 * * *',
        run: (ctx) => exportFiles(ctx),
      }),
    ],
    commands: [
      ...['meal', 'meals'].map((command) =>
        defineCommand({
          command,
          description:
            command === 'meal'
              ? 'Today\'s meal checklist (/meals too); /meal 2 ticks Meal 2, and so does sending "meal 2"'
              : 'The same as /meal',
          ...(command === 'meal' ? {} : { listed: false as const }),
          // "meal 2", "ate meal 2", "had meal 2", "meal 2 done" (#1436): ./telegram.ts.
          ...(command === 'meal'
            ? { claim: (text: string) => Promise.resolve(claimMeal(text)) }
            : {}),
          // The list in its sections: a folder's name as a heading, a loose food with none, the
          // pins due last under "Pins". The header counts what the daily line counts (#1190):
          // the foods that aren't optional (mealDay marks them with `optionalItem`) and the due
          // pins. Optional foods are still listed, with their ticks.
          run: async (arg, ctx) => {
            const asked = mealArg(arg)
            if (asked.kind === 'tick') return await tickMeal(ctx, asked.meal)
            if (asked.kind === 'undo') {
              return await untickMeal(ctx, asked.date, asked.meal, asked.places)
            }
            const m = await mealDay(ctx)
            const counted = [...m.foods.filter((f) => !f.optional), ...m.pins]
            const done = counted.filter((i) => i.done).length
            const line = (i: { item: string; done: boolean }) => `${i.done ? '✅' : '⬜'} ${i.item}`
            const out = [
              `**Meals — ${m.day}** (${m.date}) · ${String(done)}/${String(counted.length)} checked`,
            ]
            const sections = sectionsOf({
              ...EMPTY_PLAN,
              foods: m.foods.map((f) => ({
                id: f.id,
                text: f.item,
                ...(f.folder === null ? {} : { folder: f.folder }),
              })),
            })
            for (const s of sections) {
              if (s.kind === 'food')
                out.push(line({ item: s.item.text, done: isDoneIn(m, s.item.id) }))
              else if (s.items.length > 0) {
                out.push(
                  `**${s.name}**`,
                  ...s.items.map((f) => line({ item: f.text, done: isDoneIn(m, f.id) })),
                )
              }
            }
            if (m.pins.length > 0) out.push(`**${PINS}**`, ...m.pins.map(line))
            return { text: out.join('\n') }
          },
        }),
      ),
      defineCommand({
        command: 'check',
        description: 'Tick an item off today: /check <item>',
        run: async (arg, ctx) => {
          if (arg.trim() === '') return { text: 'Usage: /check <item>' }
          try {
            const result = await checkText(ctx, arg.trim())
            await changed(ctx)
            return { text: `✅ ${result}` }
          } catch (err) {
            if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
            throw err
          }
        },
      }),
      defineCommand({
        command: 'endday',
        description: 'End the meal day and log it; /endday undo takes it back',
        run: async (arg, ctx) => {
          const words = arg.trim().toLowerCase()
          if (words === 'undo') {
            const undone = await undoTheEnd(ctx)
            await changed(ctx)
            return { text: undone }
          }
          if (words !== '') return { text: 'Usage: /endday, or /endday undo to take it back' }
          const result = await endTheDay(ctx)
          await changed(ctx)
          return { text: `✅ ${result}` }
        },
      }),
      defineCommand({
        command: 'failday',
        description:
          'Count the meal day as a fail day, or a past one (/failday yesterday, /failday mon); /failday undo takes it back',
        run: async (arg, ctx) => {
          const words = arg.trim().toLowerCase().split(/\s+/).filter(Boolean)
          const undo = words.includes('undo')
          const rest = words.filter((w) => w !== 'undo')
          const usage = {
            text: 'Usage: /failday, /failday yesterday, /failday mon or /failday 2026-01-31; add undo to take it back',
          }
          if (rest.length > 1) return usage
          let on: string | undefined
          if (rest[0] !== undefined) {
            const s = await readState(ctx)
            on = dayNamed(rest[0], dayDate(s.week, s.cur), calendarDay(ctx))
            if (on === undefined) return usage
          }
          try {
            const { result } = await markFail(ctx, !undo, on)
            return { text: `${undo ? '↩️' : '❌'} ${result}` }
          } catch (err) {
            if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
            throw err
          }
        },
      }),
      defineCommand({
        command: 'extra',
        description:
          'Log extra food, off the plan, on the meal day: /extra <food> (it then ends as a fail day, unless it is the cheat meal); /extra alone lists them',
        timeoutMs: 60_000,
        run: async (arg, ctx) => {
          const food = squash(arg)
          if (food === '') {
            const m = await mealDay(ctx)
            if (m.extras.length === 0) {
              return {
                text: `No extra food logged for ${m.day} (${m.date}). /extra <food> logs one.`,
              }
            }
            const line = (e: (typeof m.extras)[number]) =>
              `• ${[e.food, e.kcal === null || e.foods?.length === 0 ? null : `about ${String(e.kcal)} cal`, e.time, e.reason, e.cheat ? 'cheat meal' : null].filter((p) => p !== null).join(' · ')}`
            return {
              text: [`**Extra food — ${m.day}** (${m.date})`, ...m.extras.map(line)].join('\n'),
            }
          }
          try {
            if (food.length > EXTRA_MAX_CHARS) {
              return {
                text: `⚠️ That is over ${String(EXTRA_MAX_CHARS)} characters. Nothing was logged.`,
              }
            }
            const { result, id } = await logExtra(ctx, { food })
            // Saved already: an estimate that can't be made now is made with the next one.
            await estimate(ctx).catch((err: unknown) => {
              ctx.log.warn({ err }, 'extra food not estimated')
            })
            const [row] = await ctx.db.select().from(extras).where(eq(extras.id, id))
            const kcal = row?.foods?.length === 0 ? null : kcalOf(row?.foods ?? null)
            return { text: `➕ ${result}${kcal === null ? '' : ` About ${String(kcal)} cal.`}` }
          } catch (err) {
            if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
            throw err
          }
        },
      }),
      ...['plan', 'mealedit'].map((command) =>
        defineCommand({
          command,
          description:
            command === 'plan'
              ? 'Change the meal plan: /plan <change> (/mealedit too)'
              : 'The same as /plan',
          ...(command === 'plan' ? {} : { listed: false as const }),
          timeoutMs: 180_000,
          run: async (arg, ctx) => {
            if (arg.trim() === '') return { text: 'Usage: /plan <change>' }
            try {
              return { text: `✅ ${await edit(ctx, arg.trim())}` }
            } catch (err) {
              if (err instanceof ActionError) return { text: `⚠️ ${err.message}` }
              throw err
            }
          },
        }),
      ),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default mealPlugin()
