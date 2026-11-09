// Quit That on the server: habits to quit or cut down on, each with a step-down daily limit.
// - The owner checks in before each use (the widget, or the habit's name sent to the bot), sees
//   where they stand, and logs "had" or "waited".
// - Its data is in core's database only (ADR-0013).
// - Claude is called only to draft a habit's benefits once, and for a fresh take when asked or
//   when the habit's switch is on (ai.ts). Check-ins themselves never call it.
// Logs carry habit ids, counts and costs, never names.
import {
  ActionError,
  definePlugin,
  implement,
  READY,
  type AiJsonReply,
  type PluginContext,
} from '@silas/sdk'
import type { z } from 'zod'
import {
  addHabit,
  archiveHabit,
  checkIn,
  dashboard,
  draftBenefits,
  evidence,
  freshTake,
  habits,
  history,
  importEvidence,
  log,
  logged,
  reviewEvidence,
  series,
  setBenefits,
  undo,
  updated,
  updateHabit,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { dailyLine } from './daily.ts'
import { cleanBenefits, draftRequest, DraftReply, FRESH_TIMEOUT_MS, freshTakeFor } from './ai.ts'
import { totalsByDay } from './amount.ts'
import { addDays, dayRange, daysBetween } from './days.ts'
import {
  active,
  archive,
  create,
  entriesOf,
  logEntry,
  newCheckInId,
  resolve,
  statusOf,
  toHabit,
  undoEntry,
  update,
  type HabitRow,
} from './habits.ts'
import { importItems, itemsOf, reviewItem } from './evidence.ts'
import { planFor } from './plan.ts'
import { buildSeries, seriesFrom } from './series.ts'
import { quitCommand } from './telegram.ts'

/** history's default range and its longest. */
const HISTORY_DAYS = 14
const MAX_HISTORY_DAYS = 366

/** Uses and the total per day over a range, and each day's limit under the habit's plan. */
async function daysOf(ctx: PluginContext, row: HabitRow, from: string, to: string) {
  const start = row.planStart < from ? row.planStart : from
  const list = await entriesOf(ctx, row.id, start, to)
  const had = new Map<string, number>()
  const waited = new Map<string, number>()
  for (const e of list) {
    const m = e.kind === 'had' ? had : waited
    m.set(e.day, (m.get(e.day) ?? 0) + 1)
  }
  // The plan reads each day's total, as the check-in does (amount.ts).
  const totals = totalsByDay(
    list.filter((e) => e.kind === 'had'),
    row,
  )
  const hadOn = (day: string) => totals.get(day) ?? 0
  const plan = toHabit(row).plan
  return dayRange(from, to).map((day) => ({
    day,
    had: had.get(day) ?? 0,
    waited: waited.get(day) ?? 0,
    total: hadOn(day),
    limit: day < row.planStart ? null : planFor(day, row.planStart, plan, hadOn).limit,
  }))
}

/** How far back a streak is counted. */
const MAX_STREAK_DAYS = 366

/**
 * The ended days in a row, up to today, at or under each day's limit: 0 while measuring, and it
 * stops at a day over its limit, a day without one (measuring) or the plan's start.
 */
async function streakOf(
  ctx: PluginContext,
  row: HabitRow,
  today: string,
  measuring: boolean,
): Promise<number> {
  if (measuring) return 0
  const yesterday = addDays(today, -1)
  const window = addDays(today, -MAX_STREAK_DAYS)
  const from = row.planStart > window ? row.planStart : window
  if (from > yesterday) return 0
  const days = await daysOf(ctx, row, from, yesterday)
  let n = 0
  for (let i = days.length - 1; i >= 0; i--) {
    const d = days[i]
    if (d === undefined || d.limit === null || d.total > d.limit) break
    n++
  }
  return n
}

export function quitThatPlugin(opts: { freshTimeoutMs?: number } = {}) {
  const freshTimeoutMs = opts.freshTimeoutMs ?? FRESH_TIMEOUT_MS
  return definePlugin({
    manifest,
    knows: { dailyLine },
    // Nothing to connect: it works on an empty home (#206).
    status: () => READY,
    actions: [
      implement(habits, async (_input, ctx) => ({
        today: ctx.dayOf(),
        // The output schema leaves the benefits out, which keeps the assistant's answer short.
        habits: await Promise.all(
          (await active(ctx)).map(async (row) => ({
            ...(await statusOf(ctx, row)),
            aliases: row.aliases,
          })),
        ),
      })),

      implement(checkIn, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        return { ...(await statusOf(ctx, row)), checkInId: newCheckInId(), freshAi: row.freshAi }
      }),

      implement(log, async ({ habit, kind, at, checkInId, amount, method }, ctx) => {
        const row = await resolve(ctx, habit)
        const saved = await logEntry(ctx, row, {
          kind,
          ...(at === undefined ? {} : { at }),
          ...(checkInId === undefined ? {} : { checkInId }),
          ...(amount === undefined ? {} : { amount }),
          ...(method === undefined ? {} : { method }),
        })
        const s = await statusOf(ctx, row)
        return {
          entryId: saved.entryId,
          habitId: row.id,
          kind: saved.kind,
          at: saved.at,
          alreadyLogged: saved.alreadyLogged,
          count: s.count,
          waited: s.waited,
          limit: s.plan.limit,
          verdict: s.verdict,
          total: s.total,
        }
      }),

      implement(history, async ({ habit, from, to }, ctx) => {
        const today = ctx.dayOf()
        const last = to ?? today
        const first = from ?? addDays(last, -(HISTORY_DAYS - 1))
        if (first > last) throw new ActionError('bad_range', '"from" must be on or before "to".')
        if (daysBetween(first, last) >= MAX_HISTORY_DAYS) {
          throw new ActionError('bad_range', `At most ${String(MAX_HISTORY_DAYS)} days at a time.`)
        }
        const rows = habit === undefined ? await active(ctx) : [await resolve(ctx, habit)]
        return {
          from: first,
          to: last,
          habits: await Promise.all(
            rows.map(async (row) => {
              const days = await daysOf(ctx, row, first, last)
              return {
                habitId: row.id,
                name: row.name,
                had: days.reduce((n, d) => n + d.had, 0),
                waited: days.reduce((n, d) => n + d.waited, 0),
                days,
              }
            }),
          ),
        }
      }),

      // The Graphs view: one habit's last 30 or 90 days, built in series.ts; no table of its own.
      implement(series, async ({ habit, days: count }, ctx) => {
        const row = await resolve(ctx, habit)
        const today = ctx.dayOf()
        const createdDay = ctx.dayOf(new Date(row.createdAt))
        const first = addDays(today, -(count - 1))
        return buildSeries({
          habitId: row.id,
          rows: await daysOf(ctx, row, seriesFrom(today, count), today),
          entries: await entriesOf(ctx, row.id, first > createdDay ? first : createdDay, today),
          createdDay,
          today,
          count,
          goal: row.goal,
          timeZone: ctx.owner().timeZone,
        })
      }),

      implement(
        addHabit,
        async ({ name, aliases, plan, wakeStart, wakeEnd, amountUnit, presets, limitBy }, ctx) =>
          toHabit(
            await create(ctx, {
              name,
              ...(aliases === undefined ? {} : { aliases }),
              ...(plan === undefined ? {} : { plan }),
              ...(wakeStart === undefined ? {} : { wakeStart }),
              ...(wakeEnd === undefined ? {} : { wakeEnd }),
              ...(amountUnit === undefined ? {} : { amountUnit }),
              ...(presets === undefined ? {} : { presets }),
              ...(limitBy === undefined ? {} : { limitBy }),
            }),
          ),
      ),

      implement(
        updateHabit,
        async (
          {
            habit,
            name,
            aliases,
            plan,
            freshAi,
            wakeStart,
            wakeEnd,
            amountUnit,
            presets,
            limitBy,
            easingLine,
          },
          ctx,
        ) =>
          toHabit(
            await update(ctx, await resolve(ctx, habit), {
              ...(name === undefined ? {} : { name }),
              ...(aliases === undefined ? {} : { aliases }),
              ...(plan === undefined ? {} : { plan }),
              ...(freshAi === undefined ? {} : { freshAi }),
              ...(wakeStart === undefined ? {} : { wakeStart }),
              ...(wakeEnd === undefined ? {} : { wakeEnd }),
              ...(amountUnit === undefined ? {} : { amountUnit }),
              ...(presets === undefined ? {} : { presets }),
              ...(limitBy === undefined ? {} : { limitBy }),
              ...(easingLine === undefined ? {} : { easingLine }),
            }),
          ),
      ),

      implement(archiveHabit, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        await archive(ctx, row)
        return { habitId: row.id }
      }),

      implement(setBenefits, async ({ habit, benefits }, ctx) =>
        toHabit(
          await update(ctx, await resolve(ctx, habit), { benefits: cleanBenefits(benefits) }),
        ),
      ),

      // The evidence library (#444): research imported as proposals, reviewed, then used.
      implement(importEvidence, async ({ habit, items }, ctx) =>
        importItems(ctx, await resolve(ctx, habit), items),
      ),

      implement(reviewEvidence, async ({ id, status }, ctx) => reviewItem(ctx, id, status)),

      implement(evidence, async ({ habit, status }, ctx) => {
        const row = await resolve(ctx, habit)
        return { habitId: row.id, items: await itemsOf(ctx, row.id, status) }
      }),

      implement(draftBenefits, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        let reply: AiJsonReply<z.output<typeof DraftReply>>
        try {
          reply = await ctx.ai.askJson(DraftReply, draftRequest(row.name))
        } catch (err) {
          // A cap reached or Claude down already says so; anything else (a reply that doesn't
          // fit the schema, say) gets a message the widget can show.
          if (err instanceof ActionError) throw err
          ctx.log.warn({ err, habit: row.id }, 'benefits draft failed')
          throw new ActionError(
            'draft_failed',
            "Claude's answer couldn't be used. Try again, or add your own.",
            503,
          )
        }
        const benefits = cleanBenefits(reply.output.benefits)
        if (benefits.length === 0) {
          throw new ActionError(
            'no_benefits',
            'The AI gave no benefits. Try again, or add your own.',
          )
        }
        ctx.log.info(
          { habit: row.id, usd: reply.usd, benefits: benefits.length },
          'benefits drafted',
        )
        // The habit may have changed while Claude worked: save onto the latest version.
        return toHabit(await update(ctx, await resolve(ctx, row.id), { benefits }))
      }),

      implement(freshTake, async ({ habit }, ctx) =>
        freshTakeFor(ctx, await statusOf(ctx, await resolve(ctx, habit)), freshTimeoutMs),
      ),

      implement(undo, async ({ entryId }, ctx) => await undoEntry(ctx, entryId)),

      implement(dashboard, async (_input, ctx) => {
        const today = ctx.dayOf()
        const from = addDays(today, -13)
        return {
          today,
          habits: await Promise.all(
            (await active(ctx)).map(async (row) => {
              const status = await statusOf(ctx, row)
              const measuring = status.plan.phase === 'measuring'
              return {
                habit: toHabit(row),
                status: { ...status, streakDays: await streakOf(ctx, row, today, measuring) },
                last14: (await daysOf(ctx, row, from, today)).map((d) => d.had),
              }
            }),
          ),
          updatedAt: ctx.now().toISOString(),
        }
      }),
    ],
    events: [updated, logged],
    // A message with a habit's name or alias gets this portal's tools (#140).
    terms: async (ctx) => (await active(ctx)).flatMap((h) => [h.name, ...h.aliases]),
    commands: [quitCommand({ freshTimeoutMs })],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default quitThatPlugin()
