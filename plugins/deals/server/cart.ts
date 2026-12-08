// The cart math and the one button (#1170). When a hunt's winner is under its store's
// free-delivery minimum, what else the owner buys there and will buy soon would clear it: a
// suggestion in words, never added by itself. The one button opens the store's page, on the
// owner's press; its Amazon basket went with Amazon (ADR-0091). Nothing is bought here, and there
// is no AI.
import type { CartMath, HuntAct, Item, Offer } from '../contract.ts'
import { formatMoney } from './money.ts'

/** An item due within this many days, either side of today, may go in the same order. */
export const DUE_DAYS = 14
/** The most due items the math weighs: the soonest due. */
const MAX_CANDIDATES = 10
/** The longest store name a button carries. */
const MAX_LABEL_STORE = 30

const DAY_MS = 86_400_000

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

/**
 * The one button under a hunt's answer, pure: a find with a link opens it, whatever the store,
 * Amazon's listings too. Null with no winner, or no link.
 */
export function actOf(winner: Offer | null): HuntAct | null {
  if (winner?.url == null) return null
  const store =
    winner.store.length > MAX_LABEL_STORE
      ? `${winner.store.slice(0, MAX_LABEL_STORE - 1).trimEnd()}…`
      : winner.store
  return { kind: 'open', label: `Open ${store}`, offerId: winner.id, url: winner.url }
}
