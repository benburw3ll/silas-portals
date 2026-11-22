// The shopping list's prices (#983), read from the Deals portal through core at the time and
// parsed with To-do's own schemas: To-do keeps no prices. Looking up the rest and filling the
// Amazon basket are the other portals' writes, reached with ctx.call (manifest `uses`). Nothing is
// bought: the basket is a link the owner confirms on Amazon. Logs carry counts and codes only.
import { ActionError, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import {
  isAmazonPrice,
  MAX_SHOP_QUANTITY,
  SHOP_PRICE_SOURCES,
  type ShopPrices,
} from '../contract.ts'
import { openShopRows, setBought, shopKey, type ShopRow } from './shopping.ts'
import { changed } from './store.ts'

/** The most lines deals.compare takes at once, and deals.findMany and amazon.basketAdd. */
const MAX_COMPARE = 50
const MAX_LOOK_UP = 30
const MAX_BASKET = 30

/** Only a web page is a link the owner opens: never javascript: or data:. */
const WEB = /^https?$/
const Money = z.object({ minor: z.int(), currency: z.string().length(3) })
/** deals.compare's answer as we read it: never the Deals contract. */
const Compare = z.object({
  items: z.array(
    z.object({
      name: z.string(),
      cheapest: z
        .object({
          store: z.string().min(1),
          landed: Money,
          url: z.url({ protocol: WEB }).nullable().catch(null),
          source: z.enum(SHOP_PRICE_SOURCES),
          seenAt: z.iso.datetime({ offset: true }),
        })
        .nullable()
        .catch(null),
      fresh: z.boolean().catch(false),
      hunt: z.object({ id: z.string() }).nullable().catch(null),
    }),
  ),
  stores: z.array(
    z.object({ store: z.string(), names: z.array(z.string()), totals: z.array(Money) }),
  ),
  budget: z.object({ quickHuntsLeft: z.int().min(0).catch(0) }),
})
const FoundMany = z.object({ queued: z.array(z.unknown()), note: z.string() })
const Basket = z.object({
  lines: z.array(
    z.object({
      name: z.string(),
      quantity: z.int().min(1),
      query: z.string().nullable().catch(null),
    }),
  ),
  unmatched: z.array(z.string()),
  basket: z.object({ cartUrl: z.url({ protocol: WEB }).nullable().catch(null) }),
})

const quantity = (row: ShopRow) => Math.min(Math.max(row.quantity, 1), MAX_SHOP_QUANTITY)

const codeOf = (err: unknown): string =>
  err instanceof Error && 'code' in err ? String(err.code) : 'refused'

/** The list with no prices: the Deals portal is off, refuses or answered what we can't read. */
const unavailable = (open: readonly ShopRow[]): ShopPrices => ({
  available: false,
  lines: open.map((r) => ({
    id: r.id,
    name: r.name,
    quantity: quantity(r),
    cheapest: null,
    fresh: false,
    looking: false,
  })),
  stores: [],
  lookUpsLeft: 0,
})

/** Each open line's cheapest store and price, the stores to buy at, and the look-ups left today. */
export async function shopPrices(ctx: PluginContext): Promise<ShopPrices> {
  const open = await openShopRows(ctx)
  if (open.length === 0) return { available: true, lines: [], stores: [], lookUpsLeft: 0 }
  const asked = open.slice(0, MAX_COMPARE)
  let out: unknown
  try {
    out = await ctx.call('deals.compare', {
      items: asked.map((r) => ({ name: r.name, quantity: quantity(r) })),
    })
  } catch (err) {
    ctx.log.debug({ code: codeOf(err) }, 'no prices: deals refused')
    return unavailable(open)
  }
  const read = Compare.safeParse(out)
  if (!read.success) {
    ctx.log.warn({ issues: read.error.issues.length }, 'no prices: deals answer unreadable')
    return unavailable(open)
  }
  const { items, stores, budget } = read.data
  return {
    available: true,
    lines: open.map((r, i) => {
      // Deals answers in the list's order; a line past what was asked has no price.
      const p = i < asked.length && items[i]?.name === r.name ? items[i] : undefined
      return {
        id: r.id,
        name: r.name,
        quantity: quantity(r),
        cheapest: p?.cheapest ?? null,
        fresh: p?.fresh ?? false,
        looking: p?.hunt != null,
      }
    }),
    stores: stores.map((s) => ({ store: s.store, count: s.names.length, totals: s.totals })),
    lookUpsLeft: budget.quickHuntsLeft,
  }
}

/** A refusal in the owner's words: the other portal is off, else its own message. */
function refused(err: unknown, off: ActionError): unknown {
  if (err instanceof ActionError && err.code === 'portal_off') return off
  return err
}

/** Asks Deals to look up the open lines with no fresh price, within today's budget. */
export async function lookUpPrices(ctx: PluginContext): Promise<{ note: string; queued: number }> {
  const prices = await shopPrices(ctx)
  if (!prices.available) {
    throw new ActionError('deals_off', 'Turn on Deals to look up prices.', 409)
  }
  const need = prices.lines.filter((l) => !l.fresh && !l.looking).slice(0, MAX_LOOK_UP)
  if (need.length === 0) return { note: 'Every price is fresh or being looked up.', queued: 0 }
  let out: unknown
  try {
    out = await ctx.call('deals.findMany', { items: need.map((l) => l.name) })
  } catch (err) {
    throw refused(err, new ActionError('deals_off', 'Turn on Deals to look up prices.', 409))
  }
  const read = FoundMany.safeParse(out)
  if (!read.success)
    throw new ActionError('deals_unreadable', "Deals' answer couldn't be read.", 503)
  ctx.log.info({ asked: need.length, queued: read.data.queued.length }, 'prices looked up')
  // The lines now read "Looking…".
  changed(ctx)
  return { note: read.data.note, queued: read.data.queued.length }
}

/** amazon.ordered's payload as we read it: only the order's id. */
const Ordered = z.object({ orderId: z.string().min(1).max(64) })
/** amazon.order's answer as we read it: the words each product the cart sent was asked for. */
const OrderWords = z.object({
  order: z
    .object({ items: z.array(z.object({ asked: z.string().nullable().catch(null) })) })
    .nullable(),
})

/**
 * After amazon.ordered (#1019): the order's words, read through amazon.order, tick each open line
 * named so, as todo.shopBought does by name. A line already ticked stays as it is, so the same
 * order ticks nothing twice. Answers how many it ticked; logs counts only.
 */
export async function tickOrdered(ctx: PluginContext, payload: unknown): Promise<number> {
  const event = Ordered.safeParse(payload)
  if (!event.success) return 0
  let out: unknown
  try {
    out = await ctx.call('amazon.order', { orderId: event.data.orderId })
  } catch (err) {
    ctx.log.debug({ code: codeOf(err) }, 'amazon order not read')
    return 0
  }
  const read = OrderWords.safeParse(out)
  if (!read.success || read.data.order === null) return 0
  const asked = new Set(
    read.data.order.items.map((i) => i.asked).filter((w): w is string => w !== null),
  )
  const open = new Set((await openShopRows(ctx)).map((r) => shopKey(r.name)))
  let ticked = 0
  for (const words of asked) {
    if (!open.has(shopKey(words))) continue
    await setBought(ctx, { name: words }, true)
    open.delete(shopKey(words))
    ticked += 1
  }
  if (ticked > 0) ctx.log.info({ ticked }, 'shopping lines ticked from an Amazon order')
  return ticked
}

/**
 * Puts the open lines whose cheapest price is Amazon's into the Amazon basket, with their
 * quantities. Answers what went in and what matched nothing; the owner confirms in the Amazon
 * cart, whose confirm alone makes the link (#1019).
 */
export async function toAmazon(ctx: PluginContext): Promise<{
  added: { name: string; quantity: number }[]
  unmatched: string[]
  cartUrl: string | null
}> {
  const prices = await shopPrices(ctx)
  const want = prices.lines.filter((l) => isAmazonPrice(l.cheapest?.source)).slice(0, MAX_BASKET)
  if (want.length === 0) return { added: [], unmatched: [], cartUrl: null }
  let out: unknown
  try {
    out = await ctx.call('amazon.basketAdd', {
      items: want.map((l) => ({ query: l.name.slice(0, 200), quantity: l.quantity })),
    })
  } catch (err) {
    throw refused(
      err,
      new ActionError('amazon_off', 'Turn on the Amazon portal to fill its basket.', 409),
    )
  }
  const read = Basket.safeParse(out)
  if (!read.success)
    throw new ActionError('amazon_unreadable', "Amazon's answer couldn't be read.", 503)
  const { lines, unmatched } = read.data
  ctx.log.info(
    { sent: want.length, added: lines.length, unmatched: unmatched.length },
    'sent to the Amazon basket',
  )
  return {
    added: lines.map((l) => ({ name: l.query ?? l.name, quantity: l.quantity })),
    unmatched,
    // The cart link comes only from the Amazon cart's own confirm (#1019): never from here.
    cartUrl: null,
  }
}
