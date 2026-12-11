// Deals's jobs: the hunt queue (one hunt a minute, within the AI budget), the daily sweep that
// hunts watched items again, and the nightly learning of what the owner buys.
import { ActionError, defineJob, type JobDef, type PluginContext, uuidv7 } from '@silas/sdk'
import { cheaperFound, huntDone, type Depth, type Hunt, type Item } from '../contract.ts'
import {
  cheaper,
  cheaperMessage,
  failedMessage,
  found,
  foundMessage,
  waitingMessage,
} from './alerts.ts'
import { answerLines } from './answer.ts'
import { actOf, cartMath } from './cart.ts'
import { rankOffers, winnerOf } from './money.ts'
import { shoppingFacts } from './shopping.ts'
import {
  backfillSizes,
  boughtAt,
  dueForHunt,
  getItem,
  markHunted,
  ownFinds,
  relearn,
} from './staples.ts'
import { timingFor } from './timing.ts'
import {
  avoidLists,
  baselineOf,
  cadenceOf,
  emitUpdated,
  failHunt,
  getHunt,
  hasOpenHunt,
  holdHunt,
  queueHunt,
  retryOrFail,
  runnable,
  saveHunt,
  startHunt,
  stuckHunts,
  type HuntRow,
} from './store.ts'
import type { HuntOutcome, HuntRequest } from './types.ts'

/** A hunt still 'running' after this long was left behind by a run that died. */
export const STUCK_MS = 15 * 60_000

/** `never`: the hunt costs more than a whole day may, so no wait makes room for it. */
export type Fit = { ok: true } | { ok: false; reason: string; never?: true }

/** What the hunt jobs run on; tests pass fakes. */
export interface HuntDeps {
  runHunt: (req: HuntRequest, ctx: PluginContext) => Promise<HuntOutcome>
  /** Whether a hunt fits in what the AI caps leave now. */
  fitsHunt: (
    hunt: { depth: Depth; generics: boolean; sweep: boolean },
    ctx: PluginContext,
  ) => Promise<Fit>
}

const pct = (n: number | null | undefined) => Math.min(100, Math.max(0, n ?? 0))

/** A time as the owner's clock shows it, "10:07 pm", in their own time zone. */
const clockIn =
  (timeZone: string) =>
  (iso: string): string =>
    new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit', timeZone })
      .format(new Date(iso))
      .toLowerCase()

/**
 * A hunt the owner didn't ask for one by one: the sweep's, and a list's (deals.findMany), which
 * the list shows. Neither sends deals.found; both still emit deals.huntDone.
 */
const unasked = (row: { askedVia: string }): boolean =>
  row.askedVia === 'sweep' || row.askedVia === 'list'

/** Core's AI service refused for a cap: the hunt waits instead of failing. */
const isCap = (err: unknown): err is ActionError =>
  err instanceof ActionError && err.code === 'ai_cap_reached'

/** Tells the owner, once, that a hunt they asked for waits for the budget. */
async function hold(row: HuntRow, reason: string, ctx: PluginContext): Promise<void> {
  if (row.status === 'waiting' && row.error === reason) return
  await holdHunt(row.id, reason, ctx)
  if (row.status === 'waiting') return
  if (!unasked(row)) await ctx.alerts.raise(found, row.id, waitingMessage(row.query, reason))
  await emitUpdated(ctx)
}

/**
 * A hunt that failed for good: the owner hears of it when they asked for it. A sweep hunt marks
 * its item hunted, so it waits its week like one that finished, instead of taking the day's slot
 * again each morning (two paid tries a day) while every other watched item waits.
 */
async function failedForGood(row: HuntRow, error: string, ctx: PluginContext): Promise<void> {
  if (row.askedVia === 'sweep' && row.itemId !== null) await markHunted(row.itemId, ctx)
  if (unasked(row)) return
  await ctx.alerts.resolve(found, row.id)
  await ctx.alerts.raise(found, row.id, failedMessage(row.query, error))
}

/** A try that went wrong: queued again, or failed after the second. */
async function failTry(row: HuntRow, error: string, ctx: PluginContext): Promise<void> {
  if ((await retryOrFail(row, error, ctx)) === 'failed') await failedForGood(row, error, ctx)
}

/** A running hunt that went wrong in a way a second try would repeat: failed now. */
async function failNow(row: HuntRow, error: string, ctx: PluginContext): Promise<void> {
  if (await failHunt(row.id, error, ctx, ['running'])) await failedForGood(row, error, ctx)
}

/** Codes of a moment: Claude out of reach or busy, or a call that ran out of time. */
const PASSING = new Set(['ai_unavailable', 'ai_rate_limited', 'timeout'])

/**
 * Whether a hunt that went wrong may pass on a second try: a failure of the moment, or the run
 * cut short (core stopping). A refusal, a reply cut off at its length, a reply that didn't parse
 * or a bug would fail the same way again, after paying for every search again.
 */
const passesLater = (err: unknown, ctx: PluginContext): boolean =>
  ctx.signal.aborted || (err instanceof ActionError && PASSING.has(err.code))

/**
 * A hunt that costs more than a whole day may: no wait makes room, so it fails for good rather
 * than wait, never to run, ahead of the hunts behind it.
 */
async function cannotRun(row: HuntRow, reason: string, ctx: PluginContext): Promise<void> {
  const error = row.depth === 'deep' ? `${reason} Ask for a quick hunt instead.` : reason
  if (!(await failHunt(row.id, error, ctx))) return
  await failedForGood(row, error, ctx)
  await emitUpdated(ctx)
}

/** What a finished hunt sets off: the item's record, the events and the message. */
async function finished(hunt: Hunt, ctx: PluginContext): Promise<void> {
  const at = ctx.now().toISOString()
  if (hunt.itemId !== null) await markHunted(hunt.itemId, ctx)
  ctx.emit(huntDone, {
    huntId: hunt.id,
    offers: hunt.offers.length,
    found: hunt.best !== null,
    savingsPct: pct(hunt.best?.savingsPct),
    at,
  })
  await emitUpdated(ctx)
  // A list's look-up: the list reads the price again on deals.huntDone, so no message.
  if (hunt.askedVia === 'list') return
  if (hunt.askedVia !== 'sweep') {
    // A waiting notice may still be open under this key: end it, so the results go out.
    await ctx.alerts.resolve(found, hunt.id)
    await ctx.alerts.raise(found, hunt.id, foundMessage(hunt))
    return
  }
  if (hunt.itemId === null) return
  // The watch stopped while the hunt ran: nothing to say about an item no longer watched.
  if ((await getItem(hunt.itemId, ctx))?.watch !== true) return
  const { minSavingsPct } = await ctx.alerts.options(cheaper)
  // The answer's own winner, or nothing: a find ranked below it never speaks for the hunt.
  const best = winnerOf(hunt.offers, hunt.baseline)
  if (best?.savingsPct == null || best.savingsPct < minSavingsPct) return
  ctx.emit(cheaperFound, {
    itemId: hunt.itemId,
    huntId: hunt.id,
    savingsPct: pct(best.savingsPct),
    at,
  })
  await ctx.alerts.raise(cheaper, hunt.id, cheaperMessage(hunt, best))
}

/** Runs one hunt that has room in the budget; answers its id, or null when none ran. */
export async function runNextHunt(deps: HuntDeps, ctx: PluginContext): Promise<string | null> {
  for (const row of await stuckHunts(STUCK_MS, ctx)) {
    ctx.log.warn({ huntId: row.id }, 'a hunt was left running; trying it again')
    await failTry(row, 'It stopped before it finished.', ctx)
  }
  let row: HuntRow | null = null
  for (const candidate of await runnable(ctx)) {
    const fit = await deps.fitsHunt(
      {
        depth: candidate.depth as Depth,
        generics: candidate.generics,
        sweep: candidate.askedVia === 'sweep',
      },
      ctx,
    )
    if (fit.ok) {
      row = candidate
      break
    }
    if (fit.never === true) await cannotRun(candidate, fit.reason, ctx)
    else await hold(candidate, fit.reason, ctx)
  }
  if (row === null || !(await startHunt(row.id, ctx))) return null
  await emitUpdated(ctx)
  const baseline = baselineOf(row)
  // Whether its search came back: paid for, so a later break fails it rather than buy it again.
  let searched = false
  try {
    const [{ avoid, wrong }, shopping, found, everyDays] = await Promise.all([
      avoidLists(ctx),
      shoppingFacts(ctx),
      // What the owner found themselves for this item (#1169): the hunt starts from it.
      row.itemId === null ? [] : ownFinds(row.itemId, ctx),
      // How often they buy it, so the stored answer has the yearly saving (#1162).
      cadenceOf(row.itemId, ctx),
    ])
    const outcome = await deps.runHunt(
      {
        id: row.id,
        query: row.query,
        depth: row.depth as Depth,
        generics: row.generics,
        baseline,
        avoid,
        wrong,
        shopping,
        found,
      },
      ctx,
    )
    searched = true
    const seenAt = ctx.now().toISOString()
    const offers = rankOffers(row.id, baseline, outcome.offers, seenAt, uuidv7, everyDays)
    // The cart math and the one button (#1170), worked out now: what is due depends on the day.
    const winner = winnerOf(offers, baseline)
    const bought = winner?.shortOfFree == null ? [] : await boughtAt(winner.store, ctx)
    const facts = {
      summary: outcome.summary,
      offers,
      baseline,
      checks: { ...outcome.checks, leftOut: outcome.checks.leftOut ?? 0 },
      // Worked out now, since it depends on the day (#1168).
      timing: await timingFor(row, offers, ctx),
      cart: winner === null ? null : cartMath(winner, bought, ctx.now(), row.itemId),
    }
    await saveHunt(
      row.id,
      {
        ...facts,
        searches: outcome.searches,
        costUsd: outcome.costUsd,
        act: actOf(winner),
        // The answer, line by line, from the numbers (#1171), its times in the owner's zone.
        answer: answerLines(facts, clockIn(ctx.owner().timeZone)),
      },
      ctx,
    )
  } catch (err) {
    if (searched) {
      ctx.log.error(
        { huntId: row.id, name: err instanceof Error ? err.name : typeof err },
        'a hunt broke after its search',
      )
      await failNow(row, 'Something went wrong while saving what it found.', ctx)
      await emitUpdated(ctx)
    } else if (isCap(err)) {
      await hold({ ...row, status: 'running' }, err.message, ctx)
    } else if (err instanceof ActionError) {
      ctx.log.warn({ huntId: row.id, code: err.code }, 'a hunt failed')
      await (passesLater(err, ctx) ? failTry : failNow)(row, err.message, ctx)
      await emitUpdated(ctx)
    } else {
      ctx.log.error(
        // The error's name only: a query error's message carries its bound values (titles, prices).
        { huntId: row.id, name: err instanceof Error ? err.name : typeof err },
        'a hunt broke',
      )
      await (passesLater(err, ctx) ? failTry : failNow)(
        row,
        'Something went wrong while hunting.',
        ctx,
      )
      await emitUpdated(ctx)
    }
    return row.id
  }
  const hunt = await getHunt(row.id, ctx)
  if (hunt !== null) await finished(hunt, ctx)
  return row.id
}

/** What the sweep hunts for an item: its brand, name and size. */
export function queryOf(item: Item): string {
  const name = item.name.trim()
  const lower = name.toLowerCase()
  const brand =
    item.brand !== null && !lower.includes(item.brand.toLowerCase()) ? `${item.brand} ` : ''
  const size = item.size !== null && !lower.includes(item.size.toLowerCase()) ? ` ${item.size}` : ''
  return `${brand}${name}${size}`.slice(0, 300)
}

/** Queues a quick hunt for each watched item that is due; answers how many. */
export async function sweep(ctx: PluginContext): Promise<number> {
  const { huntsPerDay } = await ctx.alerts.options(cheaper)
  if (huntsPerDay === 0) return 0
  let queued = 0
  for (const item of await dueForHunt(huntsPerDay, ctx)) {
    if (await hasOpenHunt(item.id, ctx)) continue
    await queueHunt(
      {
        query: queryOf(item),
        // What the owner paid is what the hunt must beat.
        baseline: { price: item.lastPrice, store: item.store, size: item.size },
        depth: 'quick',
        generics: true,
        askedVia: 'sweep',
        itemId: item.id,
      },
      ctx,
    )
    queued++
  }
  if (queued > 0) await emitUpdated(ctx)
  return queued
}

/**
 * Learns how often the owner buys each item again from the purchases Deals reads (never Amazon's
 * orders, since ADR-0091), and fills in sizes from names that give one.
 */
export async function learn(ctx: PluginContext): Promise<number> {
  const changed = (await relearn(ctx)) + (await backfillSizes(ctx))
  if (changed > 0) await emitUpdated(ctx)
  return changed
}

export function huntJobs(deps: HuntDeps): JobDef[] {
  // The first tick after a start learns every item again, so one whose store, price or count came
  // from an Amazon order reads only the purchases Deals still reads (ADR-0091) before any hunt or
  // look-up uses it, not at the next 03:30. A pass that finds nothing to change writes nothing.
  let relearned = false
  return [
    defineJob({
      name: 'deals.runHunts',
      description: 'Runs the next queued hunt when the AI budget has room for it.',
      schedule: '* * * * *',
      catchUp: false,
      quiet: true,
      // A deep hunt runs seven angles and six page checks, three at a time (#1431): longer than
      // the SDK's default 10 minutes may be, and still under STUCK_MS, so a hunt that is only
      // slow is never taken for one left behind.
      timeoutMs: 14 * 60_000,
      run: async (ctx) => {
        if (!relearned) {
          relearned = true
          if ((await relearn(ctx)) > 0) await emitUpdated(ctx)
        }
        await runNextHunt(deps, ctx)
      },
    }),
    defineJob({
      name: 'deals.sweep',
      description: 'Queues a quick hunt for the watched items due for one.',
      schedule: '0 9 * * *',
      run: async (ctx) => {
        await sweep(ctx)
      },
    }),
    defineJob({
      name: 'deals.learn',
      description: 'Learns how often the owner buys each item, from the purchases it reads.',
      schedule: '30 3 * * *',
      catchUp: false,
      run: async (ctx) => {
        await learn(ctx)
      },
    }),
  ]
}
