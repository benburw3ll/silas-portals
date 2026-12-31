// Quit That on the server: habits to quit or cut down on, each with a step-down daily limit.
// - The owner checks in before each use (the widget, or the habit's name sent to the bot), sees
//   where they stand, and logs "had" or "waited".
// - Its data is in core's database only (ADR-0013).
// - Claude is called only to draft a habit's benefits once, and for a fresh take when asked or
//   when the habit's switch is on (ai.ts). Check-ins themselves never call it.
// Logs carry habit ids, counts and costs, never names.
import {
  ActionError,
  defineJob,
  definePlugin,
  freeLine,
  implement,
  READY,
  type AiJsonReply,
  type GlanceHook,
  type PluginContext,
} from '@silas/sdk'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  answerSober,
  archiveHabit,
  archiveProduct,
  archiveSober,
  catalog,
  checkedIn,
  checkIn,
  CUE_NUDGES,
  dashboard,
  draftBenefits,
  evidence,
  freshTake,
  habitChoices,
  habits,
  history,
  importEvidence,
  log,
  logDose,
  logged,
  products,
  renameSober,
  resetSober,
  restoreProduct,
  reviewEvidence,
  series,
  setBenefits,
  setSoberDate,
  settleDose,
  sober,
  soberBoard,
  soberReset,
  startCheckIn,
  startSober,
  todayCheck,
  undo,
  undoSoberReset,
  updated,
  updateHabit,
  updateProduct,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { checkInPrompt, startButtonCheckIn } from './prompt.ts'
import { active as usedOn, dailyLine, EMPTY_LINES, todayOf } from './daily.ts'
import { cleanBenefits, draftRequest, DraftReply, FRESH_TIMEOUT_MS, freshTakeFor } from './ai.ts'
import { CUE_DAYS, cueCounts, cueKey, dueHours, usualHours, type HourCounts } from './cues.ts'
import { addDays, daysBetween, minuteOfDay } from './days.ts'
import { addLine, doseLine, logLine, settleLine, undoLine, updateLine } from './describe.ts'
import {
  confirmDose,
  expireLookups,
  logDoseFor,
  settle,
  waitingForCard,
  waitingOf,
} from './dose.ts'
import { runNextLookup } from './lookup.ts'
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
  checkedInOn,
  undoEntry,
  type HabitRow,
  update,
} from './habits.ts'
import { importItems, itemsOf, reviewItem } from './evidence.ts'
import { NO_LINE } from './inspiration.ts'
import { tidy } from './amount.ts'
import {
  addProductTo,
  archiveProductRow,
  catalogOf,
  changeProduct,
  defaultSize,
  doseAt,
  productNamesOf,
  productsOf,
  resolveArchived,
  resolveProduct,
  restoreProductRow,
  toCatalogProduct,
  toProduct,
  trackedProducts,
  useStats,
  type ProductRow,
} from './products.ts'
import { buildSeries, seriesFrom } from './series.ts'
import {
  answerCheck,
  answerLine,
  archiveCounter,
  askDue,
  counters,
  dateLine,
  renameCounter,
  resetCounter,
  resetLine,
  resolveCounter,
  setDate,
  soberCheck,
  soberCommand,
  soberLine,
  soberViews,
  startCounter,
  startLine,
  undoReset,
  undoResetLine,
} from './sober.ts'
import { quitCommand } from './telegram.ts'
import { backfill, catchUp } from './timeline.ts'

/** history's default range and its longest. */
const HISTORY_DAYS = 14
const MAX_HISTORY_DAYS = 366

export function quitThatPlugin(opts: { freshTimeoutMs?: number } = {}) {
  const freshTimeoutMs = opts.freshTimeoutMs ?? FRESH_TIMEOUT_MS

  // Each habit's hour counts for the usual hours (#514), read once an owner's day and kept in
  // memory; a restart reads them again. The waking window is applied on every use, so a change
  // of it counts at once.
  /** A product as the actions give it, with its uses: never a source's title or link (#1356). */
  async function productOut(ctx: PluginContext, p: ProductRow, unit: string | null) {
    return toProduct(p, unit, (await useStats(ctx, p.habitId, ctx.dayOf())).get(p.id))
  }

  /** The tracked habit a product belongs to. */
  async function habitOf(ctx: PluginContext, p: ProductRow): Promise<HabitRow> {
    const row = (await active(ctx)).find((h) => h.id === p.habitId)
    if (row === undefined) {
      throw new ActionError('unknown_habit', "That product's habit isn't tracked any more.", 404)
    }
    return row
  }

  const counted = new Map<string, { day: string; counts: HourCounts }>()
  async function usualHoursOf(ctx: PluginContext, row: HabitRow, today: string) {
    let kept = counted.get(row.id)
    if (kept?.day !== today) {
      const list = await entriesOf(ctx, row.id, addDays(today, -CUE_DAYS), addDays(today, -1))
      kept = { day: today, counts: cueCounts(list, today, ctx.owner().timeZone) }
      counted.set(row.id, kept)
      ctx.log.info({ habit: row.id, entries: kept.counts.total }, 'usual hours counted')
    }
    return usualHours(kept.counts, row)
  }

  /**
   * The `quit-that.cues` job, every 5 minutes: for each habit with its cue on, the nudge its
   * ladder picks, for each usual hour whose cue is due. The engine keeps one run per key and owner
   * day, so a second tick in the same quarter of an hour, a restart or a clock set back starts
   * nothing more. The two ladders are two nudges, so a key this core already had a run for today
   * is skipped too: switching the ladder inside the quarter of an hour starts no second cue.
   */
  const cued = new Set<string>()
  async function startCues(ctx: PluginContext): Promise<void> {
    const now = ctx.now()
    const today = ctx.dayOf(now)
    const minute = minuteOfDay(now, ctx.owner().timeZone)
    for (const k of cued) if (!k.startsWith(`${today} `)) cued.delete(k)
    for (const row of await active(ctx)) {
      if (!row.cueBefore) continue
      for (const hour of dueHours(await usualHoursOf(ctx, row, today), minute)) {
        const key = cueKey(row.id, hour)
        if (cued.has(`${today} ${key}`)) continue
        const answer = await ctx.nudges.start(CUE_NUDGES[row.cueLadder], key)
        // Off or unknown: nothing ran, so a later tick (the owner switched it on) may still start.
        if (answer.started || answer.reason === 'running' || answer.reason === 'ended') {
          cued.add(`${today} ${key}`)
        }
        if (answer.started) ctx.log.info({ habit: row.id, hour }, 'cue started')
        else ctx.log.debug({ habit: row.id, hour, reason: answer.reason }, 'cue not started')
      }
    }
  }

  /**
   * The shared timeline's quiet days (#105), from the same 5-minute job: once an owner's day (and
   * after a restart) each habit's days are brought up to today, so a day with nothing logged reads
   * 0. A failed catch-up is tried again at the next tick; it never stops the cues.
   */
  let caughtUpOn: string | null = null
  async function keepTimeline(ctx: PluginContext): Promise<void> {
    const today = ctx.dayOf(ctx.now())
    if (caughtUpOn !== today && (await catchUp(ctx))) caughtUpOn = today
  }

  // The sober counter's next-day question: what the quit-that.soberChecks job asked and told the
  // widgets today. A restart forgets it, and core's one open alert a counter keeps it from doubling.
  const soberMemory = { asked: new Set<string>(), told: new Set<string>() }

  /**
   * The portal's own `line` view: the first sober counter's clock and numbers, and with no counter
   * the line every portal gets (its daily line).
   */
  const glance: GlanceHook = async (viewId, ctx) => {
    if (viewId !== 'line') return null
    return (await soberLine(ctx)) ?? freeLine(READY, await dailyLine(ctx.dayOf(), ctx))
  }

  return definePlugin({
    manifest,
    glance,
    // `subjectLabel` names a tracked habit for a notice (ADR-0095); an archived one has none.
    knows: {
      dailyLine,
      active: usedOn,
      emptyLines: EMPTY_LINES,
      subjectLabel: async (_entry, subject, ctx) =>
        (await active(ctx)).find((h) => h.id === subject)?.name ?? null,
    },
    // The shared timeline (#105, ADR-0086): each habit's days and moments, by id, from its tables.
    timeline: { backfill },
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
            // What waits for the owner's OK (#1360), never a source.
            lookups: await waitingOf(ctx, row),
          })),
        ),
      })),

      // A product logged by name and size (#1360): at once, on the owner's OK, or looked up.
      implement(logDose, async (input, ctx) => await logDoseFor(ctx, input), {
        describe: async (input, ctx) => await doseLine(ctx, input),
      }),

      implement(
        settleDose,
        async ({ lookup, ...answer }, ctx) => await settle(ctx, lookup, answer),
        { describe: async (input, ctx) => await settleLine(ctx, input) },
      ),

      implement(checkIn, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        const s = await statusOf(ctx, row)
        const checkInId = newCheckInId()
        // The line shown is remembered, so the next ones vary (#446); a fresh take would replace
        // it. A check-in with no line remembers that, so the list ages by check-ins.
        const shown = s.inspiration !== null && !row.freshAi ? s.inspiration.id : NO_LINE
        await rememberLine(ctx, row, shown)
        checkedInOn(ctx, row.id)
        return { ...s, checkInId, freshAi: row.freshAi }
      }),

      // A button's check-in (#512): the same check-in as /quit, as an alert an automation sends.
      implement(startCheckIn, async ({ habit }, ctx) => startButtonCheckIn(ctx, habit)),

      implement(habitChoices, async (_input, ctx) => ({
        choices: (await active(ctx)).map((h) => ({ id: h.id, label: h.name })),
      })),

      // A rule's check (#1419): one habit's entries today, by id; an unknown one isn't an error.
      implement(todayCheck, async ({ habit }, ctx) => await todayOf(habit, ctx)),

      implement(
        log,
        async ({ habit, kind, at, checkInId, amount, method }, ctx) => {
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
            amount: s.amount,
          }
        },
        // A held log in words (#1117): the habit by its name, never its id.
        { describe: async (input, ctx) => await logLine(ctx, input) },
      ),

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
                // The range's dose total (#1358); none with no unit.
                amount:
                  row.amountUnit === null
                    ? null
                    : tidy(days.reduce((n, d) => n + (d.amount ?? 0), 0)),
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
          // A habit tracked only has no goal (#1357).
          goal: row.planMode === 'track' ? null : row.goal,
          timeZone: ctx.owner().timeZone,
          productNames: await productNamesOf(ctx, row.id),
          // The trend in the unit for a habit with one (#1366); toward the goal only when the
          // limit counts the dose under a plan.
          amount:
            row.amountUnit === null
              ? null
              : { goal: row.limitBy === 'amount' && row.planMode !== 'track' ? row.goal : null },
        })
      }),

      implement(
        addHabit,
        async (
          {
            name,
            aliases,
            plan,
            wakeStart,
            wakeEnd,
            amountUnit,
            presets,
            limitBy,
            byPotency,
            halfLifeMinutes,
          },
          ctx,
        ) =>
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
              ...(byPotency === undefined ? {} : { byPotency }),
              ...(halfLifeMinutes === undefined ? {} : { halfLifeMinutes }),
            }),
          ),
        { describe: (input) => addLine(input) },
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
            cueBefore,
            cueLadder,
            byPotency,
            halfLifeMinutes,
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
              ...(cueBefore === undefined ? {} : { cueBefore }),
              ...(cueLadder === undefined ? {} : { cueLadder }),
              ...(byPotency === undefined ? {} : { byPotency }),
              ...(halfLifeMinutes === undefined ? {} : { halfLifeMinutes }),
            }),
          ),
        { describe: async (input, ctx) => await updateLine(ctx, input) },
      ),

      // The product catalog (#1356): what each habit is had as, with its sizes and doses.
      implement(products, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        const stats = await useStats(ctx, row.id, ctx.dayOf())
        return {
          habitId: row.id,
          amountUnit: row.amountUnit,
          byPotency: row.byPotency,
          products: (await productsOf(ctx, [row.id])).map((p) =>
            toProduct(p, row.amountUnit, stats.get(p.id)),
          ),
        }
      }),

      implement(addProduct, async ({ habit, ...input }, ctx) => {
        const row = await resolve(ctx, habit)
        return toProduct(await addProductTo(ctx, row, input), row.amountUnit)
      }),

      implement(updateProduct, async ({ product, ...input }, ctx) => {
        const p = await resolveProduct(ctx, product)
        const row = await habitOf(ctx, p)
        return await productOut(ctx, await changeProduct(ctx, p, row, input), row.amountUnit)
      }),

      // A habit's settings list its products with their sources (#1359): no Claude tool.
      implement(catalog, async ({ habit }, ctx) => {
        const row = await resolve(ctx, habit)
        const stats = await useStats(ctx, row.id, ctx.dayOf())
        return {
          habitId: row.id,
          amountUnit: row.amountUnit,
          byPotency: row.byPotency,
          products: (await catalogOf(ctx, row.id)).map((p) =>
            toCatalogProduct(p, row.amountUnit, stats.get(p.id)),
          ),
        }
      }),

      implement(restoreProduct, async ({ product }, ctx) => {
        const p = await restoreProductRow(ctx, await resolveArchived(ctx, product))
        const row = await habitOf(ctx, p)
        const stats = await useStats(ctx, p.habitId, ctx.dayOf())
        return toCatalogProduct(p, row.amountUnit, stats.get(p.id))
      }),

      implement(archiveProduct, async ({ product }, ctx) => {
        const p = await resolveProduct(ctx, product)
        await archiveProductRow(ctx, p)
        return { productId: p.id }
      }),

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

      implement(undo, async ({ entryId }, ctx) => await undoEntry(ctx, entryId), {
        // A held undo in words (#1117): the entry it takes back, never its number.
        describe: async ({ entryId }, ctx) => await undoLine(ctx, entryId),
      }),

      implement(dashboard, async (_input, ctx) => {
        const today = ctx.dayOf()
        const from = addDays(today, -13)
        return {
          today,
          habits: await Promise.all(
            (await active(ctx)).map(async (row) => {
              const status = await statusOf(ctx, row)
              const days = await daysOf(ctx, row, from, today)
              const stats = await useStats(ctx, row.id, today)
              return {
                habit: toHabit(row),
                // The status already counted the streak; it is null (0 here) while measuring.
                status: { ...status, streakDays: status.facts.streakDays ?? 0 },
                last14: days.map((d) => d.had),
                // Each day's dose total (#1358), for a habit with a unit.
                last14Amount: row.amountUnit === null ? null : days.map((d) => d.amount ?? 0),
                usualHours: await usualHoursOf(ctx, row, today),
                // What waits for the owner's OK, with its source, for the card (#1365).
                waiting: await waitingForCard(ctx, row),
                // Its products at their default size, for the check-in (#1358).
                products: (await productsOf(ctx, [row.id])).map((p) => {
                  const size = defaultSize(p)
                  return {
                    id: p.id,
                    name: p.name,
                    sizeUnit: p.sizeUnit,
                    size: size.size,
                    sizeName: size.name,
                    dose: doseAt(p, size.size, row.amountUnit),
                    uses30: stats.get(p.id)?.uses30 ?? 0,
                  }
                }),
              }
            }),
          ),
          updatedAt: ctx.now().toISOString(),
        }
      }),

      // The sober counter (sober.ts): counters with a sober date, a reset, and every streak kept.
      implement(sober, async (_input, ctx) => ({
        today: ctx.dayOf(),
        asOf: ctx.now().toISOString(),
        // The output schema leaves each counter's streak list out: the numbers say it shorter.
        counters: await soberViews(ctx),
      })),

      implement(soberBoard, async (_input, ctx) => ({
        today: ctx.dayOf(),
        asOf: ctx.now().toISOString(),
        counters: await soberViews(ctx),
      })),

      implement(startSober, async (input, ctx) => await startCounter(ctx, input), {
        describe: (input, ctx) => startLine(ctx, input),
      }),

      implement(
        setSoberDate,
        async ({ counter, at }, ctx) => await setDate(ctx, await resolveCounter(ctx, counter), at),
        { describe: async (input, ctx) => await dateLine(ctx, input) },
      ),

      implement(
        resetSober,
        async ({ counter, at }, ctx) =>
          await resetCounter(ctx, await resolveCounter(ctx, counter), at),
        { describe: async (input, ctx) => await resetLine(ctx, input) },
      ),

      implement(
        answerSober,
        async ({ counter, sober: isSober }, ctx) =>
          await answerCheck(ctx, await resolveCounter(ctx, counter), isSober),
        { describe: async (input, ctx) => await answerLine(ctx, input) },
      ),

      implement(
        undoSoberReset,
        async ({ counter }, ctx) => await undoReset(ctx, await resolveCounter(ctx, counter)),
        { describe: async (input, ctx) => await undoResetLine(ctx, input) },
      ),

      implement(
        renameSober,
        async ({ counter, name }, ctx) =>
          await renameCounter(ctx, await resolveCounter(ctx, counter), name),
      ),

      implement(
        archiveSober,
        async ({ counter }, ctx) => await archiveCounter(ctx, await resolveCounter(ctx, counter)),
      ),
    ],
    events: [updated, logged, checkedIn, soberReset],
    jobs: [
      defineJob({
        name: 'quit-that.cues',
        description:
          "Starts the cue a quarter of an hour before a habit's usual hours, for habits with it on, and once a day brings each habit's timeline days up to today.",
        schedule: '*/5 * * * *',
        // A missed cue is gone: one late is no help before the hour.
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          await keepTimeline(ctx)
          await startCues(ctx)
        },
      }),
      defineJob({
        name: 'quit-that.lookups',
        description:
          "Looks up one new product's dose on the web when the AI caps have room, and ends doses that waited a day.",
        schedule: '* * * * *',
        // One lookup a tick (ADR-0083): a missed tick is caught by the next.
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          await expireLookups(ctx)
          await runNextLookup(ctx)
        },
      }),
      defineJob({
        name: 'quit-that.soberChecks',
        description:
          'The day after a sober counter was reset, asks whether the owner is still not sober: in the widget from the start of the day, and by the alert once its hour has come.',
        schedule: '*/5 * * * *',
        // A late question is asked by the next tick; nothing to make up for.
        catchUp: false,
        quiet: true,
        run: async (ctx) => {
          await askDue(ctx, soberMemory)
        },
      }),
    ],
    alerts: [checkInPrompt, confirmDose, soberCheck],
    // A message with a habit's or a product's name or alias gets this portal's tools (#140, #1356);
    // so does a sober counter's name.
    terms: async (ctx) => [
      ...[...(await active(ctx)), ...(await trackedProducts(ctx))].flatMap((x) => [
        x.name,
        ...x.aliases,
      ]),
      ...(await counters(ctx)).map((c) => c.name),
    ],
    commands: [quitCommand({ freshTimeoutMs }), soberCommand],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default quitThatPlugin()
