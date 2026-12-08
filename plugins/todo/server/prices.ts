// The shopping list's prices (#983), read from the Deals portal through core at the time and
// parsed with To-do's own schemas: To-do keeps no prices. Looking up the rest is Deals' write,
// reached with ctx.call (manifest `uses`). Nothing is bought. Logs carry counts and codes only.
import { ActionError, type PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { MAX_SHOP_QUANTITY, SHOP_PRICE_SOURCES, type ShopPrices } from '../contract.ts'
import { openShopRows, type ShopRow } from './shopping.ts'
import { changed } from './store.ts'

/** The most lines deals.compare takes at once, and deals.findMany. */
const MAX_COMPARE = 50
const MAX_LOOK_UP = 30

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
