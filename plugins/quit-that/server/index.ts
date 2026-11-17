// Quit That on the server: habits to quit or cut down on, each with a step-down daily limit.
// - The owner checks in before each use (the widget, or the habit's name sent to the bot), sees
//   where they stand, and logs "had" or "waited".
// - Its data is in core's database only (ADR-0013).
// - Claude is called only to draft a habit's benefits once, and for a fresh take when asked or
//   when the habit's switch is on (ai.ts). Check-ins themselves never call it.
// Logs carry habit ids, counts and costs, never names.
import { ActionError, definePlugin, implement, READY, type AiJsonReply } from '@silas/sdk'
import type { z } from 'zod'
import {
  addHabit,
  archiveHabit,
  checkIn,
  dashboard,
  draftBenefits,
  evidence,
  freshTake,
  habitChoices,
  habits,
  history,
  importEvidence,
  log,
  logged,
  reviewEvidence,
  series,
  setBenefits,
  startCheckIn,
  undo,
  updated,
  updateHabit,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { automations } from './automations.ts'
import { checkInPrompt, startButtonCheckIn } from './prompt.ts'
import { dailyLine } from './daily.ts'
import { cleanBenefits, draftRequest, DraftReply, FRESH_TIMEOUT_MS, freshTakeFor } from './ai.ts'
import { addDays, daysBetween } from './days.ts'
import {
  active,
  archive,
  create,
  daysOf,
  entriesOf,
  logEntry,
  newCheckInId,
  rememberLine,
  resolve,
  statusOf,
  toHabit,
  undoEntry,
  update,
} from './habits.ts'
import { importItems, itemsOf, reviewItem } from './evidence.ts'
import { buildSeries, seriesFrom } from './series.ts'
import { quitCommand } from './telegram.ts'

/** history's default range and its longest. */
const HISTORY_DAYS = 14
const MAX_HISTORY_DAYS = 366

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
        const s = await statusOf(ctx, row)
        const checkInId = newCheckInId()
        // A line shown is remembered, so the next ones vary (#446); a fresh take would replace it.
        if (s.inspiration !== null && !row.freshAi) await rememberLine(ctx, row, s.inspiration.id)
        return { ...s, checkInId, freshAi: row.freshAi }
      }),

      // A button's check-in (#512): the same check-in as /quit, as an alert an automation sends.
      implement(startCheckIn, async ({ habit }, ctx) => startButtonCheckIn(ctx, habit)),

      implement(habitChoices, async (_input, ctx) => ({
        choices: (await active(ctx)).map((h) => ({ id: h.id, label: h.name })),
      })),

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
              return {
                habit: toHabit(row),
                // The status already counted the streak; it is null (0 here) while measuring.
                status: { ...status, streakDays: status.facts.streakDays ?? 0 },
                last14: (await daysOf(ctx, row, from, today)).map((d) => d.had),
              }
            }),
          ),
          updatedAt: ctx.now().toISOString(),
        }
      }),
    ],
    events: [updated, logged],
    alerts: [checkInPrompt],
    // Ships off, with no switch or habit picked (#512).
    automations,
    // A message with a habit's name or alias gets this portal's tools (#140).
    terms: async (ctx) => (await active(ctx)).flatMap((h) => [h.name, ...h.aliases]),
    commands: [quitCommand({ freshTimeoutMs })],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default quitThatPlugin()
