// The owner's own signed-in Amazon price (#1163): a hunt they asked for, for something they buy
// on Amazon, reads its product page first through the Amazon portal (amazon.product, in `uses`),
// parsed with a schema of our own, never the Amazon contract. Read only: nothing is clipped,
// subscribed or carted, and page text only fills fields. One call, one product, once a hunt, even
// when the hunt is tried again; a refusal leaves the hunt to run on without it. Logs keep ids and
// counts.
import type { PluginContext } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { HuntChecks, Money } from '../contract.ts'
import { noLinks } from './hunt.ts'
import { storeKey } from './links.ts'
import { deliveryFor, unitPrice } from './money.ts'
import { hunts, items } from './schema.ts'
import { stackOffer, type DiscountRead } from './stack.ts'
import type { OfferDraft, ShoppingFacts } from './types.ts'

const Price = z.object({ minor: z.int().min(1), currency: z.string().length(3) }).nullable()
const Pct = z.number().gt(0).lt(100).nullable()

/** One product page as this portal reads amazon.product: each new part apart, so one bad part stays out. */
const Product = z.object({
  asin: z.string().regex(/^[A-Z0-9]{10}$/),
  url: z.url(),
  name: z.string().min(1),
  price: Price.catch(null),
  delivery: z.string().nullable().catch(null),
  inStock: z.boolean().nullable().catch(null),
  coupon: z
    .object({ text: z.string().min(1), amount: Price.catch(null), pct: Pct.catch(null) })
    .nullable()
    .catch(null),
  subscribe: z
    .object({ price: Price.catch(null), pct: Pct.catch(null) })
    .nullable()
    .catch(null),
  sizes: z
    .array(
      z.object({
        label: z.string().min(1),
        asin: z
          .string()
          .regex(/^[A-Z0-9]{10}$/)
          .nullable()
          .catch(null),
        price: Price.catch(null),
        selected: z.boolean().catch(false),
      }),
    )
    .max(6)
    .catch([]),
})
type Product = z.infer<typeof Product>
const Products = z.object({ products: z.array(z.unknown()) })

/** Only a hunt the owner asked for reads their Amazon: never the sweep's, never a list's. */
const ASKED: ReadonlySet<string> = new Set(['silas', 'telegram', 'widget', 'photo'])
const STORE = 'Amazon'
const MAX_LABEL = 60
const MAX_TITLE = 200

/** What the signed-in read added: its offers, and whether it read the page. */
export interface SignedIn {
  drafts: OfferDraft[]
  amazon: HuntChecks['amazon']
}

const sameCurrency = (m: Money | null, currency: string): Money | null =>
  m?.currency === currency ? m : null

/** The page's coupon and Subscribe & Save as the stack reads them (#1187). */
function discountsOf(p: Product, price: Money): DiscountRead[] {
  const base = {
    cap: null,
    minOrder: null,
    firstOrder: false,
    newCustomer: false,
    channel: 'online' as const,
    when: 'checkout' as const,
    expiresOn: null,
    source: p.url,
  }
  const out: DiscountRead[] = []
  const c = p.coupon
  const amount = sameCurrency(c?.amount ?? null, price.currency)
  if (c !== null && (amount !== null || c.pct !== null)) {
    const label = noLinks(c.text).slice(0, MAX_LABEL) || 'Clip coupon'
    out.push({ ...base, layer: 'store_code', label, amount, pct: amount === null ? c.pct : null })
  }
  const s = p.subscribe
  const subPrice = sameCurrency(s?.price ?? null, price.currency)
  const off = subPrice !== null && subPrice.minor < price.minor ? price.minor - subPrice.minor : 0
  if (s !== null && (s.pct !== null || off > 0)) {
    out.push({
      ...base,
      layer: 'subscription_repeat',
      label: 'Subscribe & Save',
      amount: s.pct === null ? { minor: off, currency: price.currency } : null,
      pct: s.pct,
    })
  }
  return out
}

/** Delivery as the page or the profile says it: free when the page says so with no minimum. */
function shippingOf(p: Product, currency: string): Money | null {
  const line = p.delivery?.trim() ?? ''
  return /^free\b/i.test(line) && !/\b(over|orders?|minimum)\b/i.test(line)
    ? { minor: 0, currency }
    : null
}

/** A page's link for another size: the same store, that size's own product id. */
const sizeUrl = (url: string, asin: string): string | null => {
  try {
    return new URL(`/dp/${asin}`, url).toString()
  } catch {
    return null
  }
}

/**
 * The owner's own Amazon page for this hunt, read once (#1163): a retried hunt, or one held for
 * the budget, takes what the first try's read answered, kept with the hunt, and never calls
 * Amazon again. The first read is kept as soon as it answers, before the web's angles run.
 */
export async function readSignedInOnce(
  hunt: {
    id: string
    askedVia: string
    itemId: string | null
    amazonRead: string
    amazonOffers: OfferDraft[] | null
  },
  shopping: ShoppingFacts,
  ctx: PluginContext,
): Promise<SignedIn> {
  if (hunt.amazonRead === 'read' || hunt.amazonRead === 'unread') {
    const kept = hunt.amazonRead === 'read' && Array.isArray(hunt.amazonOffers)
    return { drafts: kept ? (hunt.amazonOffers ?? []) : [], amazon: hunt.amazonRead }
  }
  const read = await readSignedIn(hunt, shopping, ctx)
  if (read.amazon !== 'none') {
    await ctx.db
      .update(hunts)
      .set({
        amazonRead: read.amazon,
        amazonOffers: read.drafts,
        updatedAt: ctx.now().toISOString(),
      })
      .where(eq(hunts.id, hunt.id))
  }
  return read
}

/**
 * Reads the owner's own Amazon page for the hunt's item, when the hunt is theirs and the item has
 * an Amazon product id. Answers the offer (and one more for a size with a lower price per unit),
 * or nothing with why: none when there was nothing to read, unread when Amazon refused.
 */
export async function readSignedIn(
  hunt: { id: string; askedVia: string; itemId: string | null },
  shopping: ShoppingFacts,
  ctx: PluginContext,
): Promise<SignedIn> {
  const none: SignedIn = { drafts: [], amazon: 'none' }
  if (!ASKED.has(hunt.askedVia) || hunt.itemId === null) return none
  const [row] = await ctx.db
    .select({ asin: items.asin })
    .from(items)
    .where(eq(items.id, hunt.itemId))
    .limit(1)
  const asin = row?.asin ?? null
  if (asin === null || !/^[A-Z0-9]{10}$/.test(asin)) return none

  const unread: SignedIn = { drafts: [], amazon: 'unread' }
  let out: unknown
  try {
    out = await ctx.call('amazon.product', { asins: [asin] })
  } catch (err) {
    // Off, signed out, no browser linked: the hunt runs on without it, and says so.
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.info({ huntId: hunt.id, code }, 'amazon page not read')
    return unread
  }
  const list = Products.safeParse(out)
  const read = list.success ? Product.safeParse(list.data.products[0]) : null
  if (read?.success !== true || read.data.price === null || read.data.inStock === false) {
    ctx.log.info({ huntId: hunt.id }, 'amazon page gave no price')
    return unread
  }
  const p = read.data
  const price = read.data.price
  const at = ctx.now().toISOString()
  const key = storeKey(STORE)
  const profile = {
    newHere: shopping.stores.some((s) => storeKey(s.name) === key && s.ordered === false),
    orderedHere: shopping.orderedAt.some((s) => storeKey(s) === key),
    day: ctx.dayOf(),
  }
  const known = shopping.stores.find((s) => storeKey(s.name) === key)
  const discounts = discountsOf(p, price)
  const offer = { store: STORE, price, shipping: null, priceIncludes: false, discounts }
  const atCheckout = stackOffer(offer, profile, price.minor)
  const { shipping, shortOfFree } = deliveryFor(atCheckout.today, shippingOf(p, price.currency), {
    min: sameCurrency(known?.freeDeliveryMin ?? null, price.currency),
    fee: known?.delivery ?? null,
    memberFree: false,
  })
  const stack = stackOffer({ ...offer, shipping }, profile, price.minor)
  const selected = p.sizes.find((s) => s.selected)?.label ?? null
  const size = selected === null ? null : noLinks(selected).slice(0, MAX_LABEL) || null
  const title = noLinks(p.name).slice(0, MAX_TITLE) || 'Amazon product'
  const words = discounts.map((d) => d.label).join('; ')
  const off = price.minor - atCheckout.today.minor
  const main: OfferDraft = {
    kind: 'same',
    title,
    store: STORE,
    url: p.url,
    price,
    shipping,
    shortOfFree,
    coupon: words === '' ? null : words,
    couponMinor: off > 0 ? off : null,
    discounts: stack.discounts,
    after: stack.after,
    repeat: stack.repeat,
    size,
    quality: 'same',
    why: 'Your own signed-in Amazon price, read from its page just now.',
    confidence: 100,
    checkedAt: at,
    signedIn: true,
  }

  // The page's size with the lowest price per unit, when it beats this one's.
  const mine = unitPrice(stack.today, size)
  let better: OfferDraft | null = null
  let low = mine?.minor ?? Infinity
  for (const s of mine === null ? [] : p.sizes) {
    const sp = sameCurrency(s.price, price.currency)
    if (s.selected || sp === null || s.asin === null) continue
    const label = noLinks(s.label).slice(0, MAX_LABEL)
    const unit = unitPrice(sp, label)
    const url = sizeUrl(p.url, s.asin)
    if (unit === null || unit.per !== mine?.per || url === null) continue
    if (unit.minor >= low) continue
    low = unit.minor
    better = {
      kind: 'bulk',
      title: `${title} (${label})`,
      store: STORE,
      url,
      price: sp,
      shipping: null,
      coupon: null,
      couponMinor: null,
      size: label,
      quality: 'same',
      why: 'Another size on your own Amazon page, with a lower price per unit.',
      confidence: 90,
      checkedAt: at,
      signedIn: true,
    }
  }
  ctx.log.info(
    {
      huntId: hunt.id,
      discounts: discounts.length,
      sizes: p.sizes.length,
      better: better !== null,
    },
    'amazon page read',
  )
  return { drafts: better === null ? [main] : [main, better], amazon: 'read' }
}
