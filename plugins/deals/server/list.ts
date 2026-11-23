// A list of things, priced (#982): deals.compare answers what the portal already knows each thing
// costs where (no AI, no web): the last hunt's find, what the owner last paid, and the last Amazon
// price, read through core with schemas of our own. deals.findMany queues quick hunts for the rest,
// only as many as today's budget holds. A todo.itemBought event notes a purchase. Logs carry ids
// and counts only.
import type { ListenerEvent, PluginContext } from '@silas/sdk'
import { desc, eq, inArray } from 'drizzle-orm'
import { z } from 'zod'
import {
  FRESH_DAYS,
  purchaseNoted,
  type Budget,
  type HuntStatus,
  type ListPrice,
  type Money,
  type Offer,
  type PricedItem,
  type StoreTotal,
} from '../contract.ts'
import { budgetOf } from './budget.ts'
import { unitPrice } from './money.ts'
import { hunts } from './schema.ts'
import { findItem, getItem, itemKey, knownRefs, notePurchase } from './staples.ts'
import { emitUpdated, getHunt, lastCurrency, queuedCount, queueHunt } from './store.ts'

const DAY_MS = 86_400_000
/** How many finished hunts a list's names are matched against, newest first. */
const HUNTS_READ = 500
/** Statuses of a hunt still under way. */
const OPEN: HuntStatus[] = ['queued', 'running', 'waiting']

/** One product as amazon.usual answers it: our own reading, never the Amazon contract. */
const Usual = z.object({
  name: z.string().min(1),
  lastAt: z.iso.datetime({ offset: true }),
  lastPrice: z.object({ minor: z.int().min(0), currency: z.string().length(3) }).nullable(),
  url: z.url().nullable().catch(null),
  priceNow: z
    .object({
      minor: z.int().min(0),
      currency: z.string().length(3),
      seenAt: z.iso.datetime({ offset: true }),
    })
    .nullable()
    .catch(null),
})
const UsualAnswer = z.object({ products: z.array(z.unknown()) })

const words = (name: string): string[] =>
  itemKey(name)
    .split(' ')
    .filter((w) => w !== '')

/** An offer the hunt is sure enough of to price a list with. */
const trusted = (o: Offer): boolean => o.quality !== 'unsure' || o.confidence >= 70

/** What the price lookups share across one list: the hunts read once, and whether Amazon answers. */
interface Lookup {
  done: { id: string; itemId: string | null; key: string }[]
  open: { id: string; itemId: string | null; key: string; status: HuntStatus }[]
  amazon: boolean
}

async function lookupOf(ctx: PluginContext): Promise<Lookup> {
  const [done, open] = await Promise.all([
    ctx.db
      .select({ id: hunts.id, itemId: hunts.itemId, query: hunts.query })
      .from(hunts)
      .where(eq(hunts.status, 'done'))
      .orderBy(desc(hunts.finishedAt), desc(hunts.id))
      .limit(HUNTS_READ),
    ctx.db
      .select({ id: hunts.id, itemId: hunts.itemId, query: hunts.query, status: hunts.status })
      .from(hunts)
      .where(inArray(hunts.status, OPEN))
      .orderBy(desc(hunts.createdAt)),
  ])
  return {
    done: done.map((h) => ({ id: h.id, itemId: h.itemId, key: itemKey(h.query) })),
    open: open.map((h) => ({
      id: h.id,
      itemId: h.itemId,
      key: itemKey(h.query),
      status: h.status as HuntStatus,
    })),
    amazon: true,
  }
}

/** The best find of the item's last finished hunt, else of the newest one for the same words. */
async function huntPrice(
  key: string,
  itemId: string | null,
  look: Lookup,
  ctx: PluginContext,
): Promise<ListPrice | null> {
  const row =
    (itemId === null ? undefined : look.done.find((h) => h.itemId === itemId)) ??
    look.done.find((h) => h.key === key)
  if (row === undefined) return null
  const hunt = await getHunt(row.id, ctx)
  const offer = hunt?.best ?? hunt?.offers.find(trusted) ?? null
  if (offer === null) return null
  return {
    store: offer.store,
    landed: offer.landed,
    unitPrice: offer.unitPrice,
    url: offer.url,
    source: 'hunt',
    seenAt: offer.seenAt,
  }
}

/**
 * Amazon's price, when the product's name has every word of the list's name: today's from the
 * owner's Buy Again page when it was seen in the last FRESH_DAYS (source amazon-now), else the
 * last price paid there (source amazon).
 */
async function amazonPrice(
  name: string,
  look: Lookup,
  ctx: PluginContext,
): Promise<ListPrice | null> {
  if (!look.amazon) return null
  let out: unknown
  try {
    out = await ctx.call('amazon.usual', { query: name.slice(0, 200), limit: 1 })
  } catch (err) {
    // The Amazon portal is off, refuses or isn't there: this source is skipped for the list.
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.debug({ code }, 'amazon prices skipped')
    look.amazon = false
    return null
  }
  const answer = UsualAnswer.safeParse(out)
  const product = answer.success ? Usual.safeParse(answer.data.products[0]) : null
  if (product?.success !== true) return null
  const has = new Set(words(product.data.name))
  if (!words(name).every((w) => has.has(w))) return null
  const now = product.data.priceNow
  const fresh = now !== null && ctx.now().getTime() - Date.parse(now.seenAt) <= FRESH_DAYS * DAY_MS
  if (fresh) {
    return {
      store: 'Amazon',
      landed: { minor: now.minor, currency: now.currency },
      unitPrice: null,
      url: product.data.url,
      source: 'amazon-now',
      seenAt: new Date(now.seenAt).toISOString(),
    }
  }
  if (product.data.lastPrice === null) return null
  return {
    store: 'Amazon',
    landed: product.data.lastPrice,
    unitPrice: null,
    url: product.data.url,
    source: 'amazon',
    seenAt: new Date(product.data.lastAt).toISOString(),
  }
}

/** The currency most of the prices are in; on a tie the owner's last, else the first by code. */
function listCurrency(prices: readonly ListPrice[], last: string | null): string {
  const tally = new Map<string, number>()
  for (const p of prices) tally.set(p.landed.currency, (tally.get(p.landed.currency) ?? 0) + 1)
  const most = Math.max(0, ...tally.values())
  const top = [...tally].filter(([, n]) => n === most).map(([c]) => c)
  if (last !== null && (top.length === 0 || top.includes(last))) return last
  return top.sort()[0] ?? 'USD'
}

const byPrice = (a: ListPrice, b: ListPrice): number =>
  a.landed.minor - b.landed.minor || b.seenAt.localeCompare(a.seenAt)

interface Gathered {
  name: string
  quantity: number
  itemId: string | null
  prices: ListPrice[]
  hunt: { id: string; status: HuntStatus } | null
}

/**
 * Prices a list: each thing's cheapest in the list's currency, whether it is fresh, a hunt under
 * way, and the stores that are cheapest for something with their totals, cheapest first.
 */
export async function priceList(
  list: readonly { name: string; quantity: number }[],
  ctx: PluginContext,
): Promise<{ items: PricedItem[]; stores: StoreTotal[]; budget: Budget }> {
  const look = await lookupOf(ctx)
  const gathered: Gathered[] = []
  for (const { name, quantity } of list) {
    const key = itemKey(name)
    const item = await findItem(name, ctx)
    const itemId = item?.id ?? null
    const prices: ListPrice[] = []
    const hunted = await huntPrice(key, itemId, look, ctx)
    if (hunted !== null) prices.push(hunted)
    if (item?.lastPrice != null && item.store !== null && item.lastBoughtAt !== null) {
      prices.push({
        store: item.store,
        landed: item.lastPrice,
        unitPrice: unitPrice(item.lastPrice, item.size),
        url: item.url,
        source: 'purchase',
        seenAt: item.lastBoughtAt,
      })
    }
    const amazon = await amazonPrice(name, look, ctx)
    if (amazon !== null) prices.push(amazon)
    const open = look.open.find((h) => (itemId !== null && h.itemId === itemId) || h.key === key)
    gathered.push({
      name,
      quantity,
      itemId,
      prices,
      hunt: open === undefined ? null : { id: open.id, status: open.status },
    })
  }

  const currency = listCurrency(
    gathered.flatMap((g) => g.prices),
    await lastCurrency(ctx),
  )
  const freshFrom = ctx.now().getTime() - FRESH_DAYS * DAY_MS
  const items: PricedItem[] = gathered.map((g) => {
    const cheapest = g.prices.filter((p) => p.landed.currency === currency).sort(byPrice)[0] ?? null
    return {
      name: g.name,
      quantity: g.quantity,
      itemId: g.itemId,
      cheapest,
      others: g.prices.filter((p) => p !== cheapest).sort(byPrice),
      fresh: cheapest !== null && Date.parse(cheapest.seenAt) >= freshFrom,
      hunt: g.hunt,
    }
  })

  const byStore = new Map<string, { names: string[]; totals: Map<string, number> }>()
  for (const i of items) {
    if (i.cheapest === null) continue
    const s = byStore.get(i.cheapest.store) ?? {
      names: [] as string[],
      totals: new Map<string, number>(),
    }
    s.names.push(i.name)
    const c = i.cheapest.landed.currency
    s.totals.set(c, (s.totals.get(c) ?? 0) + i.cheapest.landed.minor * i.quantity)
    byStore.set(i.cheapest.store, s)
  }
  const stores: StoreTotal[] = [...byStore].map(([store, s]) => ({
    store,
    names: s.names,
    totals: [...s.totals].map(([c, minor]): Money => ({ minor, currency: c })),
  }))
  const totalOf = (s: StoreTotal) => s.totals.find((t) => t.currency === currency)?.minor ?? 0
  stores.sort((a, b) => totalOf(a) - totalOf(b) || a.store.localeCompare(b.store))

  return { items, stores, budget: await budgetOf(await ctx.ai.usage(), ctx.ai) }
}

/** "1 thing", "3 things". */
const things = (n: number) => `${String(n)} ${n === 1 ? 'thing' : 'things'}`

/**
 * Queues one quick hunt (generics on) per name with no fresh price and none under way, in the
 * list's order, only as many as today's budget holds after the hunts already waiting to run.
 * Hunts asked via `list` send no message each: the list shows them.
 */
export async function findMany(
  names: readonly string[],
  ctx: PluginContext,
): Promise<{
  queued: { name: string; huntId: string }[]
  skipped: { name: string; why: 'fresh' | 'running' | 'budget' }[]
  note: string
}> {
  const seen = new Set<string>()
  const list: { name: string; quantity: number }[] = []
  for (const raw of names) {
    const name = raw.replace(/\s+/g, ' ').trim()
    const key = itemKey(name)
    if (name === '' || seen.has(key)) continue
    seen.add(key)
    list.push({ name, quantity: 1 })
  }
  const priced = await priceList(list, ctx)
  let room = Math.max(0, priced.budget.quickHuntsLeft - (await queuedCount(ctx)))
  const queued: { name: string; huntId: string }[] = []
  const skipped: { name: string; why: 'fresh' | 'running' | 'budget' }[] = []
  for (const p of priced.items) {
    if (p.fresh) skipped.push({ name: p.name, why: 'fresh' })
    else if (p.hunt !== null) skipped.push({ name: p.name, why: 'running' })
    else if (room <= 0) skipped.push({ name: p.name, why: 'budget' })
    else {
      const item = p.itemId === null ? null : await getItem(p.itemId, ctx)
      const hunt = await queueHunt(
        {
          query: p.name,
          baseline: {
            price: item?.lastPrice ?? null,
            store: item?.store ?? null,
            size: item?.size ?? null,
          },
          depth: 'quick',
          generics: true,
          askedVia: 'list',
          itemId: p.itemId,
        },
        ctx,
      )
      queued.push({ name: p.name, huntId: hunt.id })
      room--
    }
  }
  if (queued.length > 0) await emitUpdated(ctx)
  const waiting = skipped.filter((s) => s.why === 'budget').length
  const need = queued.length + waiting
  ctx.log.info({ queued: queued.length, skipped: skipped.length, waiting }, 'list looked up')
  const note =
    need === 0
      ? 'Nothing to look up: every price is fresh or already being looked up.'
      : queued.length === 0
        ? `Today's AI budget has no room for a look-up, so the ${things(waiting)} wait for tomorrow's budget.`
        : waiting === 0
          ? `Looking up ${things(queued.length)}: the prices show on the list in a few minutes.`
          : `Looking up ${String(queued.length)} of ${String(need)}; the other ${String(waiting)} wait for tomorrow's budget.`
  return { queued, skipped, note }
}

/** todo.itemBought as we read it: ids and numbers only. */
const ItemBought = z.object({
  itemId: z.string().min(1).max(64),
  quantity: z.int().min(1).catch(1),
  at: z.iso.datetime({ offset: true }),
})
/** One line of todo.shopping, as we read it. */
const ShopLine = z.object({ id: z.string(), name: z.string().min(1) })
const ShoppingAnswer = z.object({ bought: z.array(z.unknown()) })

/**
 * Notes a purchase for a shopping line ticked bought: its name read from todo.shopping by the
 * event's id, no price, the event's quantity, under the source `list`. A line ticked again (put
 * back, then ticked) counts once. Answers whether one was noted.
 */
export async function noteListPurchase(event: ListenerEvent, ctx: PluginContext): Promise<boolean> {
  const bought = ItemBought.safeParse(event.payload)
  if (!bought.success) return false
  const ref = `todo:${bought.data.itemId}`
  if ((await knownRefs([ref], ctx)).size > 0) return false
  let out: unknown
  try {
    out = await ctx.call('todo.shopping', {})
  } catch (err) {
    const code = err instanceof Error && 'code' in err ? String(err.code) : 'refused'
    ctx.log.debug({ code }, 'shopping list unreadable')
    return false
  }
  const answer = ShoppingAnswer.safeParse(out)
  if (!answer.success) return false
  // Still bought when read: a line put back in the meantime was not a purchase.
  const line = answer.data.bought
    .map((l) => ShopLine.safeParse(l))
    .find((l) => l.success && l.data.id === bought.data.itemId)
  if (line?.success !== true) return false
  const item = await notePurchase(
    {
      name: line.data.name,
      price: null,
      store: null,
      quantity: bought.data.quantity,
      boughtAt: new Date(bought.data.at).toISOString(),
      source: 'list',
      ref,
    },
    ctx,
  )
  ctx.emit(purchaseNoted, { itemId: item.id, at: ctx.now().toISOString() })
  await emitUpdated(ctx)
  ctx.log.info({ itemId: item.id }, 'list purchase noted')
  return true
}
