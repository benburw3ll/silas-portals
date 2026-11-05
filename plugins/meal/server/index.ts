// Meal on the server (a port of v0.1's meal widget and its hub tools, ADR-0012).
// - Shadow mode: v0.1 still owns data\meal-plan.json, meal-tracker.json and meal-history.jsonl.
//   meal.import re-reads them every 5 minutes (and before each read) into the tables, giving items
//   ids, and checks parity: the files the tables would write against v0.1's, as data.
// - Write mode (after the cutover): the actions change the tables, which are the only copy
//   (ADR-0013). There's no command mailbox any more (v0.1's data\meal-cmds). If the owner set
//   export folders, the three files are written there in v0.1's shapes; `cli plugins export meal
//   <folder>` writes them once, for a rollback.
// Logs carry counts and states only, never plan items or answers.
import {
  ActionError,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  type PluginContext,
} from '@widgetbutler/sdk'
import { asc, desc, eq } from 'drizzle-orm'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ask,
  check,
  dashboard,
  DAYS,
  editPlan,
  endDay,
  importPdf,
  move,
  PINS,
  plan as planAction,
  split as splitAction,
  today,
  toggle,
  updated,
  type Dashboard,
  type Day,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import {
  HISTORY_FILE,
  parityParts,
  parseHistory,
  parsePlan,
  parseTracker,
  PLAN_FILE,
  renderHistory,
  ticksFromLegacy,
  TRACKER_FILE,
  trackerOf,
  type StateRow,
  type TickRow,
} from './legacy.ts'
import { fromLegacy, idsOf, newId, toLegacy, type Plan } from './plan.ts'
import { checks, history, perfect, planVersions, state } from './schema.ts'
import {
  dayDate,
  dueOn,
  endOfDay,
  findDue,
  localSeconds,
  mondayOf,
  nextDay,
  optionalItem,
  pinDue,
  streak,
  weekdayOf,
  type Tick,
} from './week.ts'

/** v0.1's adherence question looks at this many ended days. */
const ASK_DAYS = 120

const EMPTY: Plan = { split: [], groups: [], pins: [] }

type Parity = NonNullable<Dashboard['parity']>

/** The plan as Claude sees it for an edit: with ids, every pin field present. */
const PlanWithIds = z.object({
  split: z.array(z.string()),
  groups: z.array(
    z.object({
      name: z.string(),
      items: z.array(z.object({ id: z.string().nullable(), text: z.string() })),
    }),
  ),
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

const PdfReply = z.object({
  split: z.array(z.string()),
  groups: z.array(z.object({ name: z.string(), items: z.array(z.string()) })),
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
Rules: keep the same structure: split (the training split's day names, in order), groups (the meals, in order, each with its items), pins (supplements and medication, each due on listed days, or every so many days from a start date). Change only what the request asks. Keep every item you keep or move exactly as it is, with its id; give items you add the id null. Items are short strings with their amount in parentheses, like "Rice (1/2 cup)". Never change pins, their doses or their schedules, unless the request asks for it explicitly. Follow the owner's food rules from what you know about them. If the request is unclear or impossible, return the plan unchanged and say why in the summary.`

const PDF_SYSTEM = `You turn a coach's plan (the PDF) into JSON for a daily checklist.
- split: the training split's day names, in the order given, including Rest.
- groups: one group per meal, in order, named "Meal N" (add " - post workout" if the plan says so), each food a short item with its amount in parentheses. Put supplements with the meal they go with (for example a multivitamin with breakfast). Where a meal offers a choice of vegetables, join them with "/" in one item. Follow the owner's food rules from what you know about them: where a meal offers a choice (rice or potatoes or beans, say) and the owner has a rule about it, list only what the rule allows. The last group, "Training", holds pre-workout and intra-workout supplements, cardio, and water goals.
- pins: medication, with its dose in the name. For "N times a week" spread the days evenly: Mon/Wed/Fri for 3, Mon/Thu for 2, every day for 7; give them as days, with everyDays and start null. For "every N days" use everyDays N and start: the plan's start date for it (YYYY-MM-DD), or today; days null. Skip medication marked as on hold.
Skip workouts and exercise lists, macro lines and phone numbers. Days are Mon Tue Wed Thu Fri Sat Sun.`

const ASK_SYSTEM = `You analyze adherence to a coach's meal plan. Data: the plan JSON; a day-by-day history log (JSON lines, one per ended day: each item with group, due, checked, optional and the local time it was checked, plus which split days were trained, whether the day was perfect, and when the day was ended); and the in-progress week state. Answer the question directly and concretely, citing dates, items and counts from the data. Look for misses, patterns (weekday, meal timing, pins skipped, late eating), and streaks. Never invent data; if history is thin, say so. You are not a doctor: for medication questions, stick to adherence facts and suggest asking the coach. Plain text, short paragraphs or brief bullet lists, under 250 words.`

const hash = (parts: readonly (string | null)[]) =>
  createHash('sha256')
    .update(parts.map((p) => p ?? '\u0000missing').join('\u0001'))
    .digest('hex')

/** One of v0.1's meal files, or null when it isn't there. */
async function readLegacy(ctx: PluginContext, file: string): Promise<string | null> {
  if (ctx.legacyRoot === null) return null
  try {
    return await readFile(join(ctx.legacyRoot, 'data', file), 'utf8')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** A history record's date, as text; "" when it has none. */
const dateOf = (record: unknown): string => {
  const date = (record as { date?: unknown } | null)?.date
  return typeof date === 'string' ? date : ''
}

/** Claude's edited plan with ids: known ids kept once each, everything else given a new one. */
export function applyEdit(current: Plan, edited: PlanWithIds): Plan {
  const known = idsOf(current)
  const taken = new Set<string>()
  const idFor = (id: string | null) => {
    const keep =
      id !== null && known.has(id) && !taken.has(id) ? id : newId(new Set([...known, ...taken]))
    taken.add(keep)
    return keep
  }
  return {
    split: [...edited.split],
    groups: edited.groups.map((g) => ({
      name: g.name,
      items: g.items.map((i) => ({ id: idFor(i.id), text: i.text })),
    })),
    pins: edited.pins.map((p) => ({
      id: idFor(p.id),
      name: p.name,
      ...(p.days === null ? {} : { days: p.days }),
      ...(p.everyDays === null ? {} : { everyDays: p.everyDays }),
      ...(p.start === null ? {} : { start: p.start }),
    })),
  }
}

const withIds = (plan: Plan): PlanWithIds => ({
  split: plan.split,
  groups: plan.groups,
  pins: plan.pins.map((p) => ({
    id: p.id,
    name: p.name,
    days: p.days ?? null,
    everyDays: p.everyDays ?? null,
    start: p.start ?? null,
  })),
})

export function mealPlugin() {
  // Per core process: the last v0.1 files imported, how they compared, and an edit in progress.
  let legacyHash: string | null = null
  let parity: Parity | null = null
  let editing = false

  const readPlan = (ctx: PluginContext): Plan => {
    const row = ctx.db.select().from(planVersions).orderBy(desc(planVersions.id)).limit(1).get()
    return row === undefined ? EMPTY : (row.plan as Plan)
  }

  const savePlan = (ctx: PluginContext, plan: Plan, source: string) => {
    ctx.db.insert(planVersions).values({ savedAt: ctx.now().toISOString(), source, plan }).run()
  }

  const readState = (ctx: PluginContext): StateRow => {
    const row = ctx.db.select().from(state).where(eq(state.id, 1)).get()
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
    // As v0.1 starts: this week, on today.
    const today = ctx.dayOf()
    return {
      week: mondayOf(today),
      cur: weekdayOf(today),
      split: {},
      trained: [],
      left: null,
      top: null,
    }
  }

  const saveState = (ctx: PluginContext, s: StateRow) => {
    const values = {
      week: s.week,
      cur: s.cur,
      split: s.split,
      trained: s.trained,
      left: s.left,
      top: s.top,
    }
    ctx.db
      .insert(state)
      .values({ id: 1, ...values })
      .onConflictDoUpdate({ target: state.id, set: values })
      .run()
  }

  const readTicks = (ctx: PluginContext): TickRow[] =>
    ctx.db
      .select()
      .from(checks)
      .all()
      .map((r) => ({ day: r.day as Day, item: r.item, done: r.done, checkedAt: r.checkedAt }))

  const tickMap = (rows: readonly TickRow[], day: Day): Map<string, Tick> =>
    new Map(
      rows
        .filter((r) => r.day === day)
        .map((r) => [r.item, { done: r.done, checkedAt: r.checkedAt }]),
    )

  const setTick = (ctx: PluginContext, day: Day, item: string, done: boolean) => {
    const checkedAt = done ? localSeconds(ctx.now(), ctx.owner().timeZone) : null
    ctx.db
      .insert(checks)
      .values({ day, item, done, checkedAt })
      .onConflictDoUpdate({ target: [checks.day, checks.item], set: { done, checkedAt } })
      .run()
  }

  const readPerfect = (ctx: PluginContext): string[] =>
    ctx.db
      .select()
      .from(perfect)
      .orderBy(asc(perfect.date))
      .all()
      .map((r) => r.date)

  const readHistory = (ctx: PluginContext): unknown[] =>
    ctx.db
      .select()
      .from(history)
      .orderBy(asc(history.id))
      .all()
      .map((r) => r.record)

  /** Shadow mode: mirror v0.1's three files into the tables, if they changed, and check parity. */
  async function importShadow(ctx: PluginContext): Promise<void> {
    const [planText, trackerText, historyText] = await Promise.all([
      readLegacy(ctx, PLAN_FILE),
      readLegacy(ctx, TRACKER_FILE),
      readLegacy(ctx, HISTORY_FILE),
    ])
    const h = hash([planText, trackerText, historyText])
    if (h === legacyHash) return
    if (planText === null) {
      legacyHash = h
      parity = { state: 'missing', parts: [], checkedAt: ctx.now().toISOString() }
      return
    }
    let legacy
    try {
      legacy = {
        plan: parsePlan(planText),
        tracker: trackerText === null ? null : parseTracker(trackerText),
        history: historyText === null ? [] : parseHistory(historyText),
      }
    } catch {
      // v0.1 may be mid-write; try again next time.
      ctx.log.warn({}, 'v0.1’s meal files could not be read; keeping the last copy')
      return
    }
    const current = readPlan(ctx)
    const same = JSON.stringify(toLegacy(current)) === JSON.stringify(legacy.plan)
    const plan = same ? current : fromLegacy(legacy.plan, current === EMPTY ? null : current)
    ctx.db.transaction((tx) => {
      if (!same) {
        tx.insert(planVersions)
          .values({ savedAt: ctx.now().toISOString(), source: 'legacy', plan })
          .run()
      }
      const t = legacy.tracker
      if (t !== null) {
        const values = {
          week: t.week,
          cur: t.cur,
          split: t.split,
          trained: t.trained,
          left: t.left,
          top: t.top,
        }
        tx.insert(state)
          .values({ id: 1, ...values })
          .onConflictDoUpdate({ target: state.id, set: values })
          .run()
        tx.delete(checks).run()
        const rows = ticksFromLegacy(plan, t)
        if (rows.length > 0) tx.insert(checks).values(rows).run()
        tx.delete(perfect).run()
        const days = Object.keys(t.perfect).filter((d) => t.perfect[d] === true)
        if (days.length > 0)
          tx.insert(perfect)
            .values(days.map((date) => ({ date })))
            .run()
      }
      tx.delete(history).run()
      const lines = legacy.history.map((record) => ({
        date: dateOf(record),
        record,
      }))
      if (lines.length > 0) tx.insert(history).values(lines).run()
    })
    legacyHash = h
    const parts = parityParts(
      {
        plan: toLegacy(plan),
        tracker: trackerOf(plan, readState(ctx), readTicks(ctx), readPerfect(ctx)),
        history: readHistory(ctx),
      },
      legacy,
    )
    parity = {
      state: parts.length === 0 ? 'match' : 'differs',
      parts,
      checkedAt: ctx.now().toISOString(),
    }
    ctx.log.info(
      {
        planChanged: !same,
        items: plan.groups.reduce((n, g) => n + g.items.length, 0),
        pins: plan.pins.length,
        days: legacy.history.length,
        parity: parity.state,
        differing: parts,
      },
      'imported v0.1 meal files',
    )
    ctx.emit(updated, { at: ctx.now().toISOString() })
  }

  const fresh = async (ctx: PluginContext) => {
    if (ctx.mode() === 'shadow') await importShadow(ctx)
  }

  /** Write mode: v0.1's three files in every export folder (none unless the owner set some). */
  async function exportFiles(ctx: PluginContext): Promise<void> {
    if (ctx.mode() !== 'write') return
    const plan = readPlan(ctx)
    const files: [string, string][] = [
      [PLAN_FILE, `${JSON.stringify(toLegacy(plan), null, 2)}\r\n`],
      [
        TRACKER_FILE,
        `${JSON.stringify(trackerOf(plan, readState(ctx), readTicks(ctx), readPerfect(ctx)), null, 2)}\r\n`,
      ],
      [HISTORY_FILE, renderHistory(readHistory(ctx))],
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

  function dashboardOf(ctx: PluginContext): Dashboard {
    const plan = readPlan(ctx)
    const s = readState(ctx)
    const ticks = readTicks(ctx)
    const done = new Set(ticks.filter((t) => t.done).map((t) => `${t.day}|${t.item}`))
    const row = (id: string, text: string, due: (d: Day) => boolean) => ({
      id,
      text,
      optional: optionalItem(text),
      cells: DAYS.map((day) => ({ day, due: due(day), done: done.has(`${day}|${id}`) })),
    })
    return {
      week: s.week,
      cur: s.cur,
      date: dayDate(s.week, s.cur),
      streak: streak(new Set(readPerfect(ctx)), s.week, s.cur),
      split: plan.split.map((name) => ({ name, on: s.split[name] === true })),
      groups: [
        ...plan.groups.map((g) => ({
          name: g.name,
          pins: false,
          rows: g.items.map((i) => row(i.id, i.text, () => true)),
        })),
        {
          name: PINS,
          pins: true,
          rows: plan.pins.map((p) => row(p.id, p.name, (d) => pinDue(p, s.week, d))),
        },
      ],
      loggedDays: ctx.db.select({ id: history.id }).from(history).all().length,
      editing,
      mode: ctx.mode(),
      parity,
      updatedAt: ctx.now().toISOString(),
    }
  }

  /** v0.1's mealDay(): the day in progress, by group, with what's done. */
  function mealDay(ctx: PluginContext) {
    const plan = readPlan(ctx)
    const s = readState(ctx)
    const ticks = tickMap(readTicks(ctx), s.cur)
    const due = dueOn(plan, s.week, s.cur)
    const groups = [...plan.groups.map((g) => g.name), PINS]
      .map((group) => ({
        group,
        items: due
          .filter((e) => e.group === group && (group === PINS) === e.pin)
          .map((e) => ({ id: e.id, item: e.text, done: ticks.get(e.id)?.done === true })),
      }))
      .filter((g) => g.items.length > 0)
    return { day: s.cur, date: dayDate(s.week, s.cur), groups }
  }

  function checkText(ctx: PluginContext, words: string): string {
    const s = readState(ctx)
    const hit = findDue(readPlan(ctx), s.week, s.cur, words)
    if (hit === undefined) {
      throw new ActionError('no_match', `No item matching '${words}' due on ${s.cur}.`, 404)
    }
    setTick(ctx, s.cur, hit.id, true)
    saveState(ctx, s)
    ctx.log.info({}, 'item checked')
    return `Checked ${hit.text} for ${s.cur}.`
  }

  function endTheDay(ctx: PluginContext): string {
    const plan = readPlan(ctx)
    const s = readState(ctx)
    const was = s.cur
    const { perfect: isPerfect, record } = endOfDay({
      plan,
      week: s.week,
      cur: s.cur,
      ticks: tickMap(readTicks(ctx), s.cur),
      trained: s.trained,
      endedAt: localSeconds(ctx.now(), ctx.owner().timeZone),
    })
    const next = nextDay(s.week, s.cur)
    ctx.db.transaction((tx) => {
      if (isPerfect) tx.insert(perfect).values({ date: record.date }).onConflictDoNothing().run()
      else tx.delete(perfect).where(eq(perfect.date, record.date)).run()
      tx.insert(history).values({ date: record.date, record }).run()
      if (next.rolled) tx.delete(checks).run()
    })
    saveState(ctx, { ...s, week: next.week, cur: next.cur, trained: [] })
    const n = streak(new Set(readPerfect(ctx)), next.week, next.cur)
    ctx.log.info({ perfect: isPerfect, streak: n, rolled: next.rolled }, 'meal day ended')
    return `Ended ${was} (${record.date}). Perfect day: ${isPerfect ? 'True' : 'False'}. Streak: ${String(n)}. Now on ${next.cur}.`
  }

  async function edit(ctx: PluginContext, change: string): Promise<string> {
    if (editing)
      throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
    editing = true
    ctx.emit(updated, { at: ctx.now().toISOString() })
    try {
      const current = readPlan(ctx)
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
      if (next.groups.length === 0) throw new ActionError('ai_no_plan', 'AI returned no plan', 422)
      savePlan(ctx, next, 'edit')
      // v0.1's Remap-Checks: ticks for items the plan no longer has go.
      const keep = idsOf(next)
      for (const t of readTicks(ctx)) {
        if (!keep.has(t.item)) ctx.db.delete(checks).where(eq(checks.item, t.item)).run()
      }
      ctx.log.info({ groups: next.groups.length, usd: reply.usd }, 'plan edited')
      return reply.output.summary
    } finally {
      editing = false
      await changed(ctx)
    }
  }

  return definePlugin({
    manifest,
    actions: [
      implement(today, async (_input, ctx) => {
        await fresh(ctx)
        return { ok: true, ...mealDay(ctx) }
      }),

      implement(planAction, async (_input, ctx) => {
        await fresh(ctx)
        return { ok: true, plan: toLegacy(readPlan(ctx)) }
      }),

      implement(check, async ({ item }, ctx) => {
        const result = checkText(ctx, item)
        await changed(ctx)
        return { ok: true, result }
      }),

      implement(editPlan, async ({ change }, ctx) => ({
        ok: true,
        result: await edit(ctx, change),
      })),

      implement(endDay, async (_input, ctx) => {
        const result = endTheDay(ctx)
        await changed(ctx)
        return { ok: true, result }
      }),

      implement(ask, async ({ question }, ctx) => {
        await fresh(ctx)
        const plan = readPlan(ctx)
        const lines = readHistory(ctx)
          .slice(-ASK_DAYS)
          .map((r) => JSON.stringify(r))
        const tracker = trackerOf(plan, readState(ctx), readTicks(ctx), readPerfect(ctx))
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

      implement(dashboard, async (_input, ctx) => {
        await fresh(ctx)
        return dashboardOf(ctx)
      }),

      implement(toggle, async ({ day, id, done }, ctx) => {
        const s = readState(ctx)
        setTick(ctx, day, id, done)
        saveState(ctx, s)
        await changed(ctx)
        return dashboardOf(ctx)
      }),

      implement(splitAction, async ({ name, reset }, ctx) => {
        const plan = readPlan(ctx)
        const s = readState(ctx)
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
        saveState(ctx, { ...s, split: next, trained })
        await changed(ctx)
        return dashboardOf(ctx)
      }),

      implement(move, async ({ id, to }, ctx) => {
        const plan = readPlan(ctx)
        const from = plan.groups.find((g) => g.items.some((i) => i.id === id))
        const target = plan.groups.find((g) => g.name === to)
        const item = from?.items.find((i) => i.id === id)
        if (from === undefined || target === undefined || item === undefined) {
          throw new ActionError('not_found', 'No such food or meal.', 404)
        }
        if (from.name !== target.name) {
          savePlan(
            ctx,
            {
              ...plan,
              groups: plan.groups.map((g) =>
                g.name === from.name
                  ? { ...g, items: g.items.filter((i) => i.id !== id) }
                  : g.name === target.name
                    ? { ...g, items: [...g.items, item] }
                    : g,
              ),
            },
            'move',
          )
          await changed(ctx)
        }
        return dashboardOf(ctx)
      }),

      implement(importPdf, async ({ pdf }, ctx) => {
        if (editing)
          throw new ActionError('busy', 'Busy with another edit, try again in a moment.', 409)
        editing = true
        try {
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
                    text: `Here is my coach's plan. Today is ${ctx.dayOf()}. Build the tracker JSON.`,
                  },
                  { type: 'document', mediaType: 'application/pdf', data: pdf },
                ],
              },
            ],
          })
          const out = reply.output
          if (out.split.length === 0 || out.groups.length === 0) {
            throw new ActionError('ai_no_plan', 'AI reply missing split or meals', 422)
          }
          const current = readPlan(ctx)
          const next = fromLegacy(
            {
              split: out.split,
              groups: out.groups,
              pins: out.pins.map((p) => ({
                name: p.name,
                ...(p.days === null ? {} : { days: p.days }),
                ...(p.everyDays === null ? {} : { everyDays: p.everyDays }),
                ...(p.start === null ? {} : { start: p.start }),
              })),
            },
            current === EMPTY ? null : current,
          )
          savePlan(ctx, next, 'pdf')
          // As v0.1: a new plan starts the split and the week's ticks afresh.
          ctx.db.delete(checks).run()
          saveState(ctx, { ...readState(ctx), split: {} })
          ctx.log.info(
            { groups: next.groups.length, pins: next.pins.length, usd: reply.usd },
            'plan imported from PDF',
          )
        } finally {
          editing = false
        }
        await changed(ctx)
        return dashboardOf(ctx)
      }),
    ],
    events: [updated],
    jobs: [
      defineJob({
        name: 'meal.import',
        description: "Re-reads v0.1's meal files every 5 minutes and checks parity (shadow mode).",
        schedule: '*/5 * * * *',
        catchUp: false,
        mode: 'shadow',
        run: (ctx) => importShadow(ctx),
      }),
      defineJob({
        name: 'meal.export',
        description:
          "Writes the plan, the week and the history in v0.1's formats to the owner's export folders, nightly.",
        schedule: '10 3 * * *',
        mode: 'write',
        run: (ctx) => exportFiles(ctx),
      }),
    ],
    commands: [
      ...['meal', 'meals'].map((command) =>
        defineCommand({
          command,
          description: command === 'meal' ? "today's meal checklist" : 'the same as /meal',
          run: (_arg, ctx) => {
            const m = mealDay(ctx)
            const all = m.groups.flatMap((g) => g.items)
            const done = all.filter((i) => i.done).length
            const out = [
              `**Meals — ${m.day}** (${m.date}) · ${String(done)}/${String(all.length)} checked`,
            ]
            for (const g of m.groups) {
              out.push(`**${g.group}**`, ...g.items.map((i) => `${i.done ? '✅' : '⬜'} ${i.item}`))
            }
            return { text: out.join('\n') }
          },
        }),
      ),
      defineCommand({
        command: 'check',
        description: '<item>: tick an item off today',
        run: async (arg, ctx) => {
          if (arg.trim() === '') return { text: 'Usage: /check <item>' }
          try {
            const result = checkText(ctx, arg.trim())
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
        description: 'end the meal day and log it',
        run: async (_arg, ctx) => {
          const result = endTheDay(ctx)
          await changed(ctx)
          return { text: `✅ ${result}` }
        },
      }),
      ...['plan', 'mealedit'].map((command) =>
        defineCommand({
          command,
          description: command === 'plan' ? '<change>: change the meal plan' : 'the same as /plan',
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
