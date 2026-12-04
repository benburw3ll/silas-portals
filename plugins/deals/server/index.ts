// Deals on the server: its actions, jobs, alerts and commands, wired to the modules. Hunting
// calls Claude, so it runs only in the deals.runHunts job; deals.find just queues a hunt. A list's
// prices and look-ups (deals.compare, deals.findMany) are list.ts.
import {
  ActionError,
  defineListener,
  definePlugin,
  implement,
  READY,
  type PluginContext,
  type PluginDef,
} from '@silas/sdk'
import {
  basket,
  bought,
  cancel,
  cheaperFound,
  compare,
  find,
  findMany,
  forget,
  huntDone,
  hunts,
  items,
  overview,
  purchaseNoted,
  rate,
  readReceipt,
  results,
  shopping,
  updated,
  watch,
  type Budget,
  type Hunt,
  type Money,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import { cheaper, found } from './alerts.ts'
import { amazonDrop, notePriceMoved } from './amazon-now.ts'
import { syncAmazon } from './amazon.ts'
import { budgetOf, fits, huntCeilingUsd } from './budget.ts'
import { addToBasket } from './cart.ts'
import { dealsGlance } from './glance.ts'
import { runHunt } from './hunt.ts'
import { commands } from './intake.ts'
import { huntJobs, type HuntDeps } from './jobs.ts'
import { findMany as findList, noteListPurchase, priceList } from './list.ts'
import { toMinor } from './money.ts'
import { anglesFor, planWords, PLANS } from './plan.ts'
import { readAndNote } from './receipts.ts'
import { changeShopping, describeShopping, readShopping } from './shopping.ts'
import {
  forgetItem,
  getItem,
  listItems,
  markHunted,
  notePurchase,
  sameProductItem,
  setWatch,
} from './staples.ts'
import {
  cancelHunt,
  counts,
  emitUpdated,
  getHunt,
  getOffer,
  huntBefore,
  huntsDoneOn,
  lastCurrency,
  linkItem,
  listHunts,
  noteOwnFind,
  openHuntFor,
  queueHunt,
  rateOffer,
  unlinkItem,
  withBest,
} from './store.ts'

/** Most words from the owner's items that mean this portal (#140). */
const MAX_TERMS = 40

/** What the portal runs on; tests pass fakes. */
export type DealsDeps = Partial<HuntDeps>

/** The hunt fits when the home's caps leave room for its most expensive run. */
const fitsByCaps: HuntDeps['fitsHunt'] = async (hunt, ctx) =>
  fits(await ctx.ai.usage(), await huntCeilingUsd(ctx.ai, hunt.depth, hunt.generics), {
    sweep: hunt.sweep,
  })

/** What the owner pays, in minor units: their currency, else the one used last, else USD. */
async function paidOf(
  input: { paid?: number | undefined; currency?: string | undefined },
  ctx: PluginContext,
): Promise<Money | null> {
  if (input.paid === undefined) return null
  const currency = (input.currency ?? (await lastCurrency(ctx)) ?? 'USD').toUpperCase()
  return { minor: toMinor(input.paid, currency), currency }
}

const text = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : s.trim())

/**
 * What happens after deals.find, in words Silas can pass on: only what the hunt's plan runs
 * (#1167), so a reply never promises a search that won't happen.
 */
function findNote(hunt: Hunt, budget: Budget, again: boolean, watching: boolean): string {
  const lines = [
    again
      ? 'A hunt for this is already on its way: the results come by message.'
      : 'The hunt is queued: the results come by message within a few minutes, and in deals.results.',
    planWords(anglesFor(hunt.depth, hunt.generics), PLANS[hunt.depth].check.pages),
  ]
  if (hunt.status === 'waiting' || budget.quickHuntsLeft === 0) {
    lines.push("Today's AI budget is spent, so it waits and runs by itself when there is room.")
  } else {
    const n = budget.quickHuntsLeft
    lines.push(`About ${String(n)} quick ${n === 1 ? 'hunt fits' : 'hunts fit'} in today's budget.`)
  }
  if (watching) lines.push('It is watched too: it is hunted again by itself.')
  return lines.join(' ')
}

/** An instant on `day` in the owner's time zone: noon, nudged until it lands on that day. */
function instantOn(day: string, ctx: PluginContext): string {
  if (day === ctx.dayOf()) return ctx.now().toISOString()
  const noon = new Date(`${day}T12:00:00.000Z`).getTime()
  for (const hours of [0, -6, 6, -11, 11]) {
    const at = new Date(noon + hours * 3_600_000)
    if (ctx.dayOf(at) === day) return at.toISOString()
  }
  return new Date(noon).toISOString()
}

/** The day line (ADR-0025): the day's finished hunts, and the best they found. */
async function dailyLine(day: string, ctx: PluginContext): Promise<string | null> {
  const done = await huntsDoneOn(day, ctx)
  if (done.length === 0) return null
  const n = done.length
  const head = `${String(n)} ${n === 1 ? 'hunt' : 'hunts'} done`
  const wins = done.filter((h) => h.best !== null)
  if (wins.length === 0) return `${head}; nothing cheaper found.`
  const top = Math.max(...wins.map((h) => h.best?.savingsPct ?? 0))
  return `${head}; ${String(wins.length)} found it cheaper, the best ${String(Math.round(top))}% less.`
}

export function dealsPlugin(deps: DealsDeps = {}): PluginDef {
  const hunting: HuntDeps = {
    runHunt: deps.runHunt ?? runHunt,
    fitsHunt: deps.fitsHunt ?? fitsByCaps,
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    glance: dealsGlance(dailyLine),
    // Nothing to connect: hunting uses core's AI service, under the home's caps.
    status: () => READY,
    terms: async (ctx) => {
      const [watched, most] = await Promise.all([
        listItems({ watching: true, limit: MAX_TERMS }, ctx),
        listItems({ limit: MAX_TERMS }, ctx),
      ])
      return [...new Set([...watched, ...most].map((i) => i.name))].slice(0, MAX_TERMS)
    },
    actions: [
      implement(overview, async (_input, ctx) => {
        const [known, recent, usage] = await Promise.all([
          counts(ctx),
          listHunts({ limit: 5 }, ctx),
          ctx.ai.usage(),
        ])
        return { ...known, recent, budget: await budgetOf(usage, ctx.ai) }
      }),
      implement(find, async (input, ctx) => {
        const price = await paidOf(input, ctx)
        const given = { price, store: text(input.store), size: text(input.size) }
        // The item the owner buys that this is, in any size (#1162): with no price from Silas,
        // what they last paid for it, its size and its store are the yardstick.
        const same = await sameProductItem(input.query, ctx)
        const baseline =
          price === null && same !== null
            ? { price: same.lastPrice, store: same.store, size: same.size }
            : given
        let item = same
        if (input.watch) {
          item =
            same !== null && price === null
              ? await setWatch(
                  same.name,
                  { price: null, store: null, size: null, watch: true },
                  ctx,
                )
              : await setWatch(input.query, { ...given, watch: true }, ctx)
        }
        const open = await openHuntFor(input.query, ctx)
        if (open !== null && item !== null && open.itemId === null) {
          await linkItem(open.id, item.id, ctx)
          open.itemId = item.id
        }
        const hunt =
          open ??
          (await queueHunt(
            {
              query: input.query,
              baseline,
              depth: input.depth,
              generics: input.generics,
              askedVia: 'silas',
              itemId: item?.id ?? null,
            },
            ctx,
          ))
        await emitUpdated(ctx)
        const budget = await budgetOf(await ctx.ai.usage(), ctx.ai)
        return { hunt, note: findNote(hunt, budget, open !== null, input.watch) }
      }),
      implement(compare, async ({ items: list }, ctx) => await priceList(list, ctx)),
      implement(findMany, async ({ items: names }, ctx) => await findList(names, ctx)),
      implement(results, async ({ huntId }, ctx) => ({ hunt: await getHunt(huntId, ctx) })),
      implement(hunts, async (input, ctx) => ({ hunts: await listHunts(input, ctx) })),
      implement(
        cancel,
        async ({ huntId }, ctx) => {
          const hunt = await getHunt(huntId, ctx)
          if (hunt === null) throw new ActionError('not_found', 'There is no such hunt.', 404)
          if (!(await cancelHunt(hunt.id, ctx))) {
            throw new ActionError(
              'not_cancellable',
              `That hunt is ${hunt.status}: only a queued or waiting hunt can be cancelled.`,
              409,
            )
          }
          // A notice that it waits for the budget may be open: it is over.
          await ctx.alerts.resolve(found, hunt.id)
          await emitUpdated(ctx)
          return { hunt: (await getHunt(hunt.id, ctx)) ?? { ...hunt, status: 'cancelled' } }
        },
        {
          // Held writes in words (#1117): the hunt, item or offer by what it is, never its id.
          describe: async ({ huntId }, ctx) => {
            const hunt = await getHunt(huntId, ctx)
            return hunt === null ? null : `Stop the hunt for ${hunt.query}`
          },
        },
      ),
      implement(items, async (input, ctx) => ({
        items: await withBest(await listItems(input, ctx), ctx),
      })),
      implement(watch, async (input, ctx) => {
        const item = await setWatch(
          input.name,
          {
            price: await paidOf(input, ctx),
            store: text(input.store),
            size: text(input.size),
            watch: input.watch,
          },
          ctx,
        )
        // A watch that comes from a hunt (the body's Watch it) ties the hunt to the item, which
        // then counts as hunted, as the message's button did.
        const from = input.huntId === undefined ? null : await getHunt(input.huntId, ctx)
        if (from !== null && input.watch) {
          await linkItem(from.id, item.id, ctx)
          await markHunted(item.id, ctx)
        }
        await emitUpdated(ctx)
        return { item: (await withBest([item], ctx))[0] ?? item }
      }),
      implement(bought, async (input, ctx) => {
        const price = await paidOf(input, ctx)
        const store = text(input.store)
        const coupon = text(input.coupon)
        const boughtAt =
          input.day === undefined ? ctx.now().toISOString() : instantOn(input.day, ctx)
        // A hunt id Silas passes must be a hunt: one that isn't is left out, not stored. With none,
        // the hunt is found here (#1169): the newest one finished in the 30 days before, for the
        // item these words name in any size, so the owner's words save at once with no read
        // first. A hunt tied to an item puts the purchase on that item, whatever words they used.
        const same = input.huntId === undefined ? await sameProductItem(input.name, ctx) : null
        const hunt =
          input.huntId !== undefined
            ? await getHunt(input.huntId, ctx)
            : same === null
              ? null
              : await huntBefore(same.id, boughtAt, ctx)
        const tied = hunt?.itemId == null ? null : await getItem(hunt.itemId, ctx)
        const item = await notePurchase(
          {
            name: tied?.name ?? input.name,
            price,
            store,
            size: text(input.size),
            quantity: input.quantity,
            boughtAt,
            source: 'chat',
            coupon,
            huntId: hunt?.id ?? null,
          },
          ctx,
        )
        // The owner's own find after a hunt (#1169): it teaches the next hunt, and may beat this one.
        if (hunt !== null) {
          const beaten = await noteOwnFind(
            hunt.id,
            { store, price, coupon, at: boughtAt, size: text(input.size) ?? item.size },
            item.id,
            ctx,
          )
          ctx.log.info({ huntId: hunt.id, beaten }, 'own find noted')
        }
        ctx.emit(purchaseNoted, { itemId: item.id, at: ctx.now().toISOString() })
        await emitUpdated(ctx)
        return { item: (await withBest([item], ctx))[0] ?? item }
      }),
      implement(
        forget,
        async ({ itemId }, ctx) => {
          // Unlink first: forgetItem clears the hunts' item id, after which its sweep hunts can't
          // be found to cancel.
          await unlinkItem(itemId, ctx)
          const forgotten = await forgetItem(itemId, ctx)
          if (forgotten) await emitUpdated(ctx)
          return { forgotten }
        },
        {
          describe: async ({ itemId }, ctx) => {
            const item = await getItem(itemId, ctx)
            return item === null ? null : `Forget ${item.name}`
          },
        },
      ),
      implement(
        rate,
        async ({ offerId, verdict, why }, ctx) => {
          const offer = await rateOffer(offerId, verdict, text(why), ctx)
          if (offer === null) throw new ActionError('not_found', 'There is no such offer.', 404)
          await emitUpdated(ctx)
          return { offer }
        },
        {
          describe: async ({ offerId, verdict, why }, ctx) => {
            const offer = await getOffer(offerId, ctx)
            if (offer === null) return null
            const because = text(why)
            const line = `Rate ${offer.title} at ${offer.store} ${verdict}`
            return because === null ? line : `${line}: ${because}`
          },
        },
      ),
      implement(
        shopping,
        async (input, ctx) => {
          if (shopping.reads?.(input) === true) {
            return { shopping: await readShopping(ctx), note: '' }
          }
          const out = await changeShopping(input, ctx)
          await emitUpdated(ctx)
          return out
        },
        // Held writes in words (#1117), and what changed after the owner's Run.
        { describe: describeShopping, told: ({ note }) => (note === '' ? null : note) },
      ),
      // The body's one button for an Amazon find (#1170): the owner's press, never Silas's.
      implement(basket, async ({ huntId }, ctx) => {
        const hunt = await getHunt(huntId, ctx)
        if (hunt === null) throw new ActionError('not_found', 'There is no such hunt.', 404)
        return await addToBasket(hunt, ctx)
      }),
      implement(readReceipt, async ({ data, mediaType }, ctx) => {
        const bytes = new Uint8Array(Buffer.from(data, 'base64'))
        const read = await readAndNote({ mediaType, data: bytes }, ctx)
        await emitUpdated(ctx)
        return { ...read, items: await withBest(read.items, ctx) }
      }),
    ],
    alerts: [found, cheaper, amazonDrop],
    listeners: [
      defineListener({
        topic: 'amazon.imported',
        description:
          'Notes the new Amazon order lines as purchases after each Amazon import, and takes back the ones cancelled since.',
        run: async (_event, ctx) => {
          const { added, removed } = await syncAmazon(ctx)
          if (added + removed > 0) await emitUpdated(ctx)
        },
      }),
      defineListener({
        topic: 'amazon.priceMoved',
        description:
          "Notes Amazon's price now on the item with that product, when the Amazon portal says it moved. Queues no hunt.",
        run: async (event, ctx) => {
          await notePriceMoved(event, ctx)
        },
      }),
      defineListener({
        topic: 'todo.itemBought',
        description:
          "Notes a purchase (no price) when a line of the To-do portal's shopping list is ticked bought, so the item's cadence counts it.",
        run: async (event, ctx) => {
          await noteListPurchase(event, ctx)
        },
      }),
    ],
    jobs: huntJobs(hunting),
    commands,
    events: [updated, huntDone, cheaperFound, purchaseNoted],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default dealsPlugin()
