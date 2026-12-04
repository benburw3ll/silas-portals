// The cart math and the one button (#1170). When a hunt's winner is under its store's
// free-delivery minimum, what else the owner buys there and will buy soon would clear it: a
// suggestion in words, never added by itself. The one button puts the owner's own signed-in
// Amazon find in their Amazon basket through the Amazon portal (`uses`), on their press only, or
// opens the store's page. Nothing is bought here, and there is no AI. Logs hold ids, counts and codes only.
import type { PluginContext } from '@silas/sdk'
import type { CartMath, Hunt, HuntAct, Item, Offer, OfferKind } from '../contract.ts'
import { formatMoney } from './money.ts'
import { asinOfItem } from './staples.ts'

/** An item due within this many days, either side of today, may go in the same order. */
export const DUE_DAYS = 14
/** The most due items the math weighs: the soonest due. */
const MAX_CANDIDATES = 10
/** The longest store name a button carries. */
const MAX_LABEL_STORE = 30

const DAY_MS = 86_400_000

/** Kinds that are the item itself, so the item's own Amazon product id is theirs too. */
const SAME_PRODUCT: ReadonlySet<OfferKind> = new Set(['same', 'coupon'])

type Due = CartMath['add'][number]

/**
 * What would clear the winner's free-delivery minimum, pure: the fewest items bought at that store
 * and due within 14 days whose last prices clear it, and of those the smallest order. Null when
 * the winner clears it already, or nothing due would.
 */
export function cartMath(
  winner: Offer,
  bought: readonly Item[],
  now: Date,
  skipItemId: string | null,
): CartMath | null {
  const short = winner.shortOfFree
  if (short === null || short.minor <= 0) return null
  const due: Due[] = bought
    .flatMap((i) => {
      if (i.id === skipItemId || i.nextAt === null || i.lastPrice?.currency !== short.currency) {
        return []
      }
      const days = Math.ceil((Date.parse(i.nextAt) - now.getTime()) / DAY_MS)
      if (!(Math.abs(days) <= DUE_DAYS)) return []
      return [{ name: i.name, price: i.lastPrice, dueInDays: Math.max(0, days) }]
    })
    .sort((a, b) => a.dueInDays - b.dueInDays)
    .slice(0, MAX_CANDIDATES)
  const sum = (set: readonly Due[]): number => set.reduce((n, d) => n + d.price.minor, 0)
  let pick: Due[] | null = null
  for (let mask = 1; mask < 2 ** due.length; mask++) {
    const set = due.filter((_, i) => Math.floor(mask / 2 ** i) % 2 === 1)
    if (sum(set) < short.minor) continue
    if (pick === null || set.length < pick.length) pick = set
    else if (set.length === pick.length && sum(set) < sum(pick)) pick = set
  }
  if (pick === null) return null
  const delivery = winner.shipping?.currency === short.currency ? winner.shipping.minor : 0
  return {
    store: winner.store,
    short,
    add: pick,
    total: { minor: winner.landed.minor - delivery + sum(pick), currency: short.currency },
    saves: delivery > 0 ? { minor: delivery, currency: short.currency } : null,
  }
}

/** "Add Example Treats ($9.00, due in 10 days) and delivery is free: $52.00 in all." */
export function cartText(c: CartMath): string {
  const when = (d: Due) =>
    d.dueInDays === 0
      ? 'due now'
      : `due in ${String(d.dueInDays)} ${d.dueInDays === 1 ? 'day' : 'days'}`
  const items = c.add.map((d) => `${d.name} (${formatMoney(d.price)}, ${when(d)})`).join(' and ')
  const saves = c.saves === null ? '' : `, ${formatMoney(c.saves)} of delivery saved`
  return `Add ${items} and delivery is free: ${formatMoney(c.total)} in all${saves}`
}

/** The Amazon product id in an Amazon product link, or null. */
export const asinOf = (url: string | null): string | null =>
  url?.match(/\/(?:dp|gp\/product)\/([A-Z0-9]{10})(?=[/?#]|$)/)?.[1] ?? null

/**
 * The Amazon product a find puts in the basket, or null. Only the owner's own signed-in read
 * (#1163) counts: its store, link and sizes came from their Amazon page through the Amazon portal,
 * never from a web page, which could name any store and any product id. The item's own product id
 * goes first for the item itself; a bigger size on their page is its own link's.
 */
const basketAsin = (o: Offer, itemAsin: string | null): string | null => {
  if (!o.signedIn) return null
  return (SAME_PRODUCT.has(o.kind) ? itemAsin : null) ?? asinOf(o.url)
}

/**
 * The one button under a hunt's answer, pure: the owner's own Amazon find goes in their Amazon
 * basket; any other find with a link, one a web page calls Amazon too, opens it. Null with no
 * winner, or no way to act on it.
 */
export function actOf(winner: Offer | null, itemAsin: string | null): HuntAct | null {
  if (winner === null) return null
  if (basketAsin(winner, itemAsin) !== null) {
    return { kind: 'amazon_basket', label: 'Add to Amazon basket', offerId: winner.id, url: null }
  }
  if (winner.url === null) return null
  const store =
    winner.store.length > MAX_LABEL_STORE
      ? `${winner.store.slice(0, MAX_LABEL_STORE - 1).trimEnd()}…`
      : winner.store
  return { kind: 'open', label: `Open ${store}`, offerId: winner.id, url: winner.url }
}

/**
 * Puts a hunt's Amazon find in the owner's Amazon basket: only ever on their press (the message's
 * button or the body's, through deals.basket). Nothing is bought: the basket waits for their
 * confirm on Amazon.
 */
export async function addToBasket(
  hunt: Hunt,
  ctx: PluginContext,
): Promise<{ added: boolean; note: string }> {
  const act = hunt.act
  const offer =
    act?.kind === 'amazon_basket' ? hunt.offers.find((o) => o.id === act.offerId) : undefined
  if (offer === undefined) return { added: false, note: "This hunt's best find isn't on Amazon." }
  if (!offer.signedIn) return { added: false, note: "This hunt's best find isn't on Amazon." }
  const itemAsin = hunt.itemId === null ? null : await asinOfItem(hunt.itemId, ctx)
  const asin = basketAsin(offer, itemAsin)
  if (asin === null) return { added: false, note: "This find's Amazon product isn't known." }
  try {
    await ctx.call('amazon.basketAdd', { items: [{ query: asin, quantity: 1 }] })
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.warn({ huntId: hunt.id, code }, 'amazon basket refused')
    return { added: false, note: "The Amazon portal didn't take it; add it from its page." }
  }
  ctx.log.info({ huntId: hunt.id }, 'hunt find put in the amazon basket')
  return { added: true, note: 'Added to your Amazon basket: confirm it there.' }
}
