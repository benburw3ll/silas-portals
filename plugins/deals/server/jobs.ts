// Deals's jobs: the hunt queue (one hunt a minute, within the AI budget), the daily sweep that
// hunts watched items again, and the nightly learning of what the owner buys.
import { randomUUIDv7 } from 'node:crypto'
import { ActionError, defineJob, type JobDef, type PluginContext } from '@silas/sdk'
import { cheaperFound, huntDone, type Depth, type Hunt, type Item } from '../contract.ts'
import {
  cheaper,
  cheaperMessage,
  failedMessage,
  found,
  foundMessage,
  waitingMessage,
} from './alerts.ts'
import { tellAmazonDrops } from './amazon-now.ts'
import { answerLines } from './answer.ts'
import { readSignedInOnce } from './amazon-product.ts'
import { syncAmazon } from './amazon.ts'
import { actOf, cartMath } from './cart.ts'
import { bestOffer, rankOffers, winnerOf } from './money.ts'
import { shoppingFacts } from './shopping.ts'
import {
  asinOfItem,
  backfillSizes,
  boughtAt,
  dueForHunt,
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

export type Fit = { ok: true } | { ok: false; reason: string }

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

/** A hunt that failed for good: the owner hears of it when they asked for it. */
async function tellFailed(row: HuntRow, error: string, ctx: PluginContext): Promise<void> {
  if (unasked(row)) return
  await ctx.alerts.resolve(found, row.id)
  await ctx.alerts.raise(found, row.id, failedMessage(row.query, error))
}

/** A try that went wrong: queued again, or failed after the second. */
async function failTry(row: HuntRow, error: string, ctx: PluginContext): Promise<void> {
  if ((await retryOrFail(row, error, ctx)) === 'failed') await tellFailed(row, error, ctx)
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
  const { minSavingsPct } = await ctx.alerts.options(cheaper)
  const best = bestOffer(hunt.offers, minSavingsPct)
  if (best === null) return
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
    await hold(candidate, fit.reason, ctx)
  }
  if (row === null || !(await startHunt(row.id, ctx))) return null
  await emitUpdated(ctx)
  const baseline = baselineOf(row)
  try {
    const [{ avoid, wrong }, shopping, found, everyDays] = await Promise.all([
      avoidLists(ctx),
      shoppingFacts(ctx),
      // What the owner found themselves for this item (#1169): the hunt starts from it.
      row.itemId === null ? [] : ownFinds(row.itemId, ctx),
      // How often they buy it, so the stored answer has the yearly saving (#1162).
      cadenceOf(row.itemId, ctx),
    ])
    // The owner's own Amazon page first (#1163), before the web's angles: once, so a retry takes
    // what the first try's read answered.
    const signedIn = await readSignedInOnce(row, shopping, ctx)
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
    const seenAt = ctx.now().toISOString()
    const offers = rankOffers(
      row.id,
      baseline,
      [...signedIn.drafts, ...outcome.offers],
      seenAt,
      randomUUIDv7,
      everyDays,
    )
    // The cart math and the one button (#1170), worked out now: what is due depends on the day.
    const winner = winnerOf(offers, baseline)
    const [bought, itemAsin] = await Promise.all([
      winner?.shortOfFree == null ? [] : boughtAt(winner.store, ctx),
      row.itemId === null ? null : asinOfItem(row.itemId, ctx),
    ])
    const facts = {
      summary: outcome.summary,
      offers,
      baseline,
      checks: {
        ...outcome.checks,
        leftOut: outcome.checks.leftOut ?? 0,
        amazon: signedIn.amazon,
      },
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
        act: actOf(winner, itemAsin),
        // The answer, line by line, from the numbers (#1171), its times in the owner's zone.
        answer: answerLines(facts, clockIn(ctx.owner().timeZone)),
      },
      ctx,
    )
  } catch (err) {
    if (isCap(err)) {
      await hold({ ...row, status: 'running' }, err.message, ctx)
    } else if (err instanceof ActionError) {
      ctx.log.warn({ huntId: row.id, code: err.code }, 'a hunt failed')
      await failTry(row, err.message, ctx)
      await emitUpdated(ctx)
    } else {
      ctx.log.error(
        // The error's name only: a query error's message carries its bound values (titles, prices).
        { huntId: row.id, name: err instanceof Error ? err.name : typeof err },
        'a hunt broke',
      )
      await failTry(row, 'Something went wrong while hunting.', ctx)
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

/**
 * What a watched item's next hunt measures "cheaper" against: what the owner paid, or Amazon's
 * price now when it rose above that (#1020), so the hunt beats what it costs today.
 */
export function baselineNow(item: Item): { price: Item['lastPrice']; store: string | null } {
  const now = item.amazonNow
  const paid = item.lastPrice
  if (
    now !== null &&
    paid !== null &&
    now.price.currency === paid.currency &&
    now.price.minor > paid.minor
  ) {
    return { price: now.price, store: 'Amazon' }
  }
  return { price: paid, store: item.store }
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
        baseline: { ...baselineNow(item), size: item.size },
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
 * Learns how often the owner buys each item again, fills in sizes from names that give one, and
 * reads new Amazon orders.
 */
export async function learn(ctx: PluginContext): Promise<number> {
  const changed = (await relearn(ctx)) + (await backfillSizes(ctx))
  let synced = 0
  try {
    const { added, removed } = await syncAmazon(ctx)
    synced = added + removed
  } catch (err) {
    if (!(err instanceof ActionError)) throw err
    ctx.log.warn({ code: err.code }, 'Amazon orders could not be read')
  }
  if (changed + synced > 0) await emitUpdated(ctx)
  return changed + synced
}

export function huntJobs(deps: HuntDeps): JobDef[] {
  return [
    defineJob({
      name: 'deals.runHunts',
      description:
        "Runs the next queued hunt when the AI budget has room for it, and sends the day's Amazon drops once.",
      schedule: '* * * * *',
      catchUp: false,
      quiet: true,
      // A deep hunt runs seven angles and six page checks, three at a time (#1431): longer than
      // the SDK's default 10 minutes may be, and still under STUCK_MS, so a hunt that is only
      // slow is never taken for one left behind.
      timeoutMs: 14 * 60_000,
      run: async (ctx) => {
        await runNextHunt(deps, ctx)
        // The day's Amazon drops, in one message once they settled (#1020).
        await tellAmazonDrops(ctx)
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
      description: 'Learns how often the owner buys each item, and reads new Amazon orders.',
      schedule: '30 3 * * *',
      catchUp: false,
      run: async (ctx) => {
        await learn(ctx)
      },
    }),
  ]
}
