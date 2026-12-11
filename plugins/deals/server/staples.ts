// What the owner buys (habits lane): items, purchases, how often, and which watched items are due
// for a hunt. Learning is deterministic: no AI. The purchases noted from Amazon's orders stay in
// the table, unread since Amazon was decommissioned (ADR-0091): nothing shown, priced, learned or
// answered comes from them.
import { type PluginContext, uuidv7 } from '@silas/sdk'
import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
  type SQL,
} from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { ItemSource, type Item, type Money } from '../contract.ts'
import { storeKey } from './links.ts'
import { sizeOf } from './money.ts'
import { amazonPrices, hunts, items, purchases } from './schema.ts'
import type { OwnFind, PurchaseInput } from './types.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
type ItemRow = typeof items.$inferSelect

/** The source of the purchases and items Amazon's orders made, kept unread (ADR-0091). */
const AMAZON = 'amazon'

/** A purchase Deals reads: any but one noted from Amazon's orders. */
export const READ_PURCHASE: SQL = ne(purchases.source, AMAZON)

/**
 * An item Deals reads: any but one only Amazon's orders taught it (ADR-0091). Such an item comes
 * back once the owner watches it or a purchase Deals reads lands on it.
 */
export const READ_ITEM: SQL = sql`(${items.source} <> ${AMAZON} or ${items.watch} = 1 or exists (select 1 from ${purchases} where ${purchases.itemId} = ${items.id} and ${purchases.source} <> ${AMAZON}))`

const DAY_MS = 86_400_000
/** A watched item is hunted again at most this often. */
const HUNT_EVERY_DAYS = 7
/** How alike two keys' words must be (Jaccard) to be the same item. */
const MATCH = 0.6

const UNITS = [
  'fl\\.?\\s*oz',
  'fluid\\s+ounces?',
  'oz',
  'ounces?',
  'lbs?',
  'pounds?',
  'kgs?',
  'kilos?',
  'kilograms?',
  'mg',
  'grams?',
  'gr?',
  'ml',
  'cl',
  'litres?',
  'liters?',
  'l',
  'gal',
  'gallons?',
  'qts?',
  'quarts?',
  'pts?',
  'pints?',
  'ct',
  'counts?',
  'pk',
  'packs?',
  'pcs?',
  'pieces?',
  'sheets?',
  'rolls?',
  'cans?',
  'bottles?',
  'tabs?',
  'tablets?',
  'caps?',
  'capsules?',
  'iu',
]
const NUMBER = '\\d+(?:[.,]\\d+)?'
/** "64 fl oz", "2-pack", "500ml", "1.5 l". */
const SIZE = new RegExp(`\\b${NUMBER}\\s*-?\\s*(?:${UNITS.join('|')})(?![a-z])`, 'g')
/** "6 x 500 ml" and "6x": the count before a size. */
const TIMES = new RegExp(`\\b${NUMBER}\\s*[x×](?![a-z])`, 'g')
/** "pack of 6", "box of 12". */
const PACK_OF = /\b(?:pack|box|case|set|bag)\s+of\s+\d+\b/g
const FILLER = new Set([
  'a',
  'an',
  'and',
  'the',
  'of',
  'with',
  'for',
  'in',
  'by',
  'pack',
  'pk',
  'count',
  'ct',
  'each',
  'ea',
  'x',
])

/**
 * "milks" to "milk", "boxes" to "box", "glasses" to "glass"; short words and "-ss" stay. A
 * closing "ie" becomes "y", so "berries", "berry", "cookies" and "cookie" each meet one form.
 */
function singular(word: string): string {
  if (word.length <= 3 || /\d/.test(word)) return word
  let one = word
  if (word.endsWith('ies') && word.length > 4) one = `${word.slice(0, -3)}y`
  else if (/(?:sses|xes|ches|shes)$/.test(word)) one = word.slice(0, -2)
  else if (word.endsWith('s') && !/(?:ss|us|is)$/.test(word)) one = word.slice(0, -1)
  return one.length > 3 && one.endsWith('ie') ? `${one.slice(0, -2)}y` : one
}

/** The matching key of a name: lowercased, sizes and punctuation dropped, plurals folded. */
export const itemKey = (name: string): string => {
  const lower = name.toLowerCase().replace(/['’]/g, '')
  const words = lower
    .replace(PACK_OF, ' ')
    .replace(TIMES, ' ')
    .replace(SIZE, ' ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .split(' ')
    .filter((w) => w !== '')
    .map(singular)
    .filter((w) => !FILLER.has(w))
  if (words.length > 0) return words.join(' ')
  // A name that is all size or filler keeps its plain words, so it still has a key.
  return lower.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
}

/** The typical days between purchases, or null with fewer than two. */
export const cadence = (boughtAts: readonly string[]): number | null => {
  const times = boughtAts
    .map((at) => Date.parse(at))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)
  const gaps: number[] = []
  let from: number | undefined
  for (const t of times) {
    if (from === undefined) from = t
    else if (t - from >= DAY_MS) {
      gaps.push((t - from) / DAY_MS)
      from = t
    }
  }
  gaps.sort((a, b) => a - b)
  const mid = Math.floor(gaps.length / 2)
  const hi = gaps[mid]
  if (hi === undefined) return null
  const median = gaps.length % 2 === 1 ? hi : ((gaps[mid - 1] ?? hi) + hi) / 2
  return Math.round(median * 10) / 10
}

const words = (key: string): Set<string> => new Set(key.split(' ').filter((w) => w !== ''))

/**
 * Two keys that start with different words, neither of them in the other name, such as
 * "zorbo kibble" and "example kibble": two brands of a thing, never one item (#1162). "organic
 * oat milk" and "oat milk" are not.
 */
const twoBrands = (a: string, b: string): boolean => {
  const [first = ''] = a.split(' ')
  const [other = ''] = b.split(' ')
  return first !== other && !words(b).has(first) && !words(a).has(other)
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0
  let both = 0
  for (const w of a) if (b.has(w)) both++
  return both / (a.size + b.size - both)
}

const isoPlusDays = (at: string, days: number): string | null => {
  const t = Date.parse(at)
  return Number.isFinite(t) ? new Date(t + days * DAY_MS).toISOString() : null
}

/** A web address the contract takes, or null. */
function webUrl(url: string | null | undefined): string | null {
  if (url === null || url === undefined) return null
  try {
    const u = new URL(url.trim())
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null
  } catch {
    return null
  }
}

const blank = (s: string | null | undefined): string | null => {
  const t = s?.trim()
  return t === undefined || t === '' ? null : t
}

function toItem(row: ItemRow): Item {
  const lastPrice: Money | null =
    row.lastPriceMinor !== null && row.currency !== null
      ? { minor: row.lastPriceMinor, currency: row.currency }
      : null
  return {
    id: row.id,
    name: row.name,
    brand: row.brand,
    size: row.size,
    store: row.store,
    url: webUrl(row.url),
    lastPrice,
    bought: row.bought,
    lastBoughtAt: row.lastBoughtAt,
    everyDays: row.everyDays,
    nextAt:
      row.lastBoughtAt !== null && row.everyDays !== null
        ? isoPlusDays(row.lastBoughtAt, row.everyDays)
        : null,
    watch: row.watch,
    source: ItemSource.safeParse(row.source).data ?? 'manual',
    lastHuntAt: row.lastHuntAt,
    best: null,
  }
}

/**
 * The item row a name matches: the key, then words. A purchase or a watch matches any item, so an
 * item only Amazon's orders taught is read again once one lands on it; a read (`only`) matches
 * among the items Deals reads.
 */
async function matchRow(name: string, ctx: PluginContext, only?: SQL): Promise<ItemRow | null> {
  const key = itemKey(name)
  if (key === '') return null
  const [exact] = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.key, key), only))
    .orderBy(asc(items.createdAt))
    .limit(1)
  if (exact !== undefined) return exact
  const want = words(key)
  const all = await ctx.db
    .select({ id: items.id, key: items.key, bought: items.bought })
    .from(items)
    .where(only)
  let best: { id: string; score: number; bought: number } | null = null
  for (const row of all) {
    if (twoBrands(key, row.key)) continue
    const score = jaccard(want, words(row.key))
    if (score < MATCH) continue
    if (best === null || score > best.score || (score === best.score && row.bought > best.bought))
      best = { id: row.id, score, bought: row.bought }
  }
  if (best === null) return null
  return (await rowById(best.id, ctx)) ?? null
}

async function rowById(id: string, ctx: PluginContext): Promise<ItemRow | undefined> {
  const [row] = await ctx.db.select().from(items).where(eq(items.id, id)).limit(1)
  return row
}

/** The store seen most; on a tie, the one seen last. */
function mostSeen(seen: readonly { store: string | null; boughtAt: string }[]): string | null {
  const tally = new Map<string, { n: number; last: string }>()
  for (const { store, boughtAt } of seen) {
    if (store === null) continue
    const t = tally.get(store)
    if (t === undefined) tally.set(store, { n: 1, last: boughtAt })
    else tally.set(store, { n: t.n + 1, last: boughtAt > t.last ? boughtAt : t.last })
  }
  let best: { store: string; n: number; last: string } | null = null
  for (const [store, t] of tally) {
    if (best === null || t.n > best.n || (t.n === best.n && t.last > best.last))
      best = { store, ...t }
  }
  return best?.store ?? null
}

/** Notes a purchase on its item, adding the item when it is new. */
export const notePurchase = async (p: PurchaseInput, ctx: PluginContext): Promise<Item> => {
  const now = ctx.now()
  const iso = now.toISOString()
  const ref = blank(p.ref)
  if (ref !== null) {
    // An import seen before (the same order line or receipt line): answer its item, add nothing.
    const [prior] = await ctx.db
      .select({ itemId: purchases.itemId })
      .from(purchases)
      .where(eq(purchases.ref, ref))
      .limit(1)
    const row = prior === undefined ? undefined : await rowById(prior.itemId, ctx)
    if (row !== undefined) return toItem(row)
  }

  const name = p.name.trim()
  const at =
    p.boughtAt !== undefined && Number.isFinite(Date.parse(p.boughtAt)) ? new Date(p.boughtAt) : now
  const boughtAt = at.toISOString()
  const store = blank(p.store)
  const size = blank(p.size)
  const price = p.price ?? null

  const found = await matchRow(name, ctx)
  const id = found?.id ?? uuidv7()
  const before =
    found !== null
      ? await ctx.db
          .select({ store: purchases.store, boughtAt: purchases.boughtAt })
          .from(purchases)
          .where(and(eq(purchases.itemId, id), READ_PURCHASE))
      : []
  const seen = [...before, { store, boughtAt }]
  const lastBoughtAt = seen.reduce((a, b) => (b.boughtAt > a ? b.boughtAt : a), boughtAt)
  const latest = lastBoughtAt === boughtAt
  const learned = {
    bought: seen.length,
    lastBoughtAt,
    lastPriceMinor: latest && price !== null ? price.minor : (found?.lastPriceMinor ?? null),
    currency: latest && price !== null ? price.currency : (found?.currency ?? null),
    store: mostSeen(seen) ?? found?.store ?? null,
    brand: found?.brand ?? blank(p.brand),
    size: found?.size ?? size,
    url: found?.url ?? webUrl(p.url),
    everyDays: cadence(seen.map((s) => s.boughtAt)),
    updatedAt: iso,
  }

  const itemWrite =
    found === null
      ? ctx.db.insert(items).values({
          id,
          name,
          key: itemKey(name),
          watch: false,
          source: p.source,
          createdAt: iso,
          ...learned,
        })
      : ctx.db.update(items).set(learned).where(eq(items.id, id))
  await ctx.db.batch([
    itemWrite,
    ctx.db.insert(purchases).values({
      id: uuidv7(),
      itemId: id,
      store,
      priceMinor: price?.minor ?? null,
      currency: price?.currency ?? null,
      quantity: Math.max(1, Math.trunc(p.quantity ?? 1)),
      size,
      boughtAt,
      day: ctx.dayOf(at),
      source: p.source,
      ref,
      receiptId: blank(p.receiptId),
      coupon: blank(p.coupon),
      huntId: blank(p.huntId),
      createdAt: iso,
      updatedAt: iso,
    }),
  ])
  const row = await rowById(id, ctx)
  if (row === undefined) throw new Error('deals: the item went missing as it was noted')
  return toItem(row)
}

/**
 * The items the owner buys at a store, by its matching key, with a last price and a cadence: what
 * might fill an order to its free-delivery minimum (#1170).
 */
export const boughtAt = async (store: string, ctx: PluginContext): Promise<Item[]> => {
  const key = storeKey(store)
  if (key === '') return []
  const rows = await ctx.db
    .select()
    .from(items)
    .where(
      and(
        isNotNull(items.store),
        isNotNull(items.lastPriceMinor),
        isNotNull(items.everyDays),
        READ_ITEM,
      ),
    )
  return rows.filter((r) => storeKey(r.store ?? '') === key).map(toItem)
}

/** What the owner last paid for an item, where and when: its newest priced purchase Deals reads. */
export const lastPaid = async (
  itemId: string,
  ctx: PluginContext,
): Promise<{ price: Money; store: string | null; size: string | null; at: string } | null> => {
  const [row] = await ctx.db
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.itemId, itemId),
        READ_PURCHASE,
        isNotNull(purchases.priceMinor),
        isNotNull(purchases.currency),
      ),
    )
    .orderBy(desc(purchases.boughtAt), desc(purchases.createdAt))
    .limit(1)
  if (row?.priceMinor == null || row.currency === null) return null
  return {
    price: { minor: row.priceMinor, currency: row.currency },
    store: row.store,
    size: row.size,
    at: row.boughtAt,
  }
}

/** The most of the owner's own finds a hunt is told. */
const MAX_OWN_FINDS = 3

/**
 * The owner's own finds for an item, newest first (#1169): what they told Silas they bought, used
 * a coupon on, or bought after a hunt. A plain import of an order is what they pay, not a find.
 */
export const ownFinds = async (itemId: string, ctx: PluginContext): Promise<OwnFind[]> => {
  const rows = await ctx.db
    .select()
    .from(purchases)
    .where(
      and(
        eq(purchases.itemId, itemId),
        READ_PURCHASE,
        or(eq(purchases.source, 'chat'), isNotNull(purchases.coupon), isNotNull(purchases.huntId)),
      ),
    )
    .orderBy(desc(purchases.boughtAt))
    .limit(MAX_OWN_FINDS)
  return rows.map((r) => ({
    store: r.store,
    price:
      r.priceMinor === null || r.currency === null
        ? null
        : { minor: r.priceMinor, currency: r.currency },
    coupon: r.coupon,
    day: r.day,
  }))
}

/** The item Deals reads that matches a name best, or null. */
export const findItem = async (name: string, ctx: PluginContext): Promise<Item | null> => {
  const row = await matchRow(name, ctx, READ_ITEM)
  return row === null ? null : toItem(row)
}

/** Words of a container, which say nothing about which product it holds. */
const PACKAGING = new Set([
  'bag',
  'box',
  'bottle',
  'jar',
  'pouch',
  'tub',
  'can',
  'carton',
  'container',
  'tube',
])

/** A name's product words, in order: its key without the container's words. */
const productWords = (name: string): string[] =>
  itemKey(name)
    .split(' ')
    .filter((w) => w !== '' && !PACKAGING.has(w))

const allIn = (some: ReadonlySet<string>, all: ReadonlySet<string>): boolean =>
  [...some].every((w) => all.has(w))

/**
 * Whether a hunt's words name the same product as an item, in any size (#1162): the same brand
 * (the item's when known, else the first word of its name, which the hunt's words must start
 * with) and one's product words all among the other's. Plain words, never a guess across brands.
 */
export const sameProduct = (
  query: string,
  item: { name: string; brand: string | null },
): boolean => {
  const q = productWords(query)
  const named = productWords(item.name)
  const brand = item.brand === null ? null : productWords(item.brand)
  if (q.length < 2 || named.length === 0) return false
  if (brand === null) {
    if (q[0] !== named[0]) return false
  } else if (brand.length === 0 || !brand.every((w) => q.includes(w))) return false
  const asked = new Set(q)
  const known = new Set([...(brand ?? []), ...named])
  return known.size >= 2 && (allIn(asked, known) || allIn(known, asked))
}

/**
 * The item the owner buys that a hunt's words name in any size, watched or not: the one bought
 * most, then last, or null. Its size is read from its name when it has none yet.
 */
export const sameProductItem = async (query: string, ctx: PluginContext): Promise<Item | null> => {
  const rows = await ctx.db
    .select({ id: items.id, name: items.name, brand: items.brand })
    .from(items)
    .where(READ_ITEM)
    .orderBy(desc(items.bought), desc(items.lastBoughtAt), asc(items.createdAt))
  const hit = rows.find((r) => sameProduct(query, r))
  const row = hit === undefined ? undefined : await rowById(hit.id, ctx)
  if (row === undefined) return null
  const item = toItem(row)
  return { ...item, size: item.size ?? sizeOf(item.name) }
}

/**
 * Fills in the size of items saved without one from their name ("Example Kibble, 5 lb Bag"),
 * once (#1162): an item whose name gives none stays without. Answers how many it filled.
 */
export const backfillSizes = async (ctx: PluginContext): Promise<number> => {
  const iso = ctx.now().toISOString()
  const rows = await ctx.db
    .select({ id: items.id, name: items.name })
    .from(items)
    .where(isNull(items.size))
  const writes: BatchItem<'sqlite'>[] = []
  for (const row of rows) {
    const size = sizeOf(row.name)
    if (size === null) continue
    writes.push(ctx.db.update(items).set({ size, updatedAt: iso }).where(eq(items.id, row.id)))
  }
  if (writes.length > 0) await ctx.db.batch(writes as Batch)
  return writes.length
}

/** One item by id, or null. */
export const getItem = async (id: string, ctx: PluginContext): Promise<Item | null> => {
  const row = await rowById(id, ctx)
  return row === undefined ? null : toItem(row)
}

/**
 * Cancels an item's sweep hunts not yet run (queued, or waiting for the budget): what a stopped
 * watch or a forgotten item leaves. A statement, to await or to batch.
 */
export const cancelSweepHunts = (itemId: string, ctx: PluginContext) => {
  const at = ctx.now().toISOString()
  return ctx.db
    .update(hunts)
    .set({ status: 'cancelled', finishedAt: at, updatedAt: at })
    .where(
      and(
        eq(hunts.itemId, itemId),
        eq(hunts.askedVia, 'sweep'),
        inArray(hunts.status, ['queued', 'waiting']),
      ),
    )
}

/**
 * Starts or stops watching an item, adding it when it is new. Stopping cancels the item's sweep
 * hunts not yet run, so none spends or sends "Cheaper:" for an item no longer watched.
 */
export const setWatch = async (
  name: string,
  fields: { price: Money | null; store: string | null; size: string | null; watch: boolean },
  ctx: PluginContext,
): Promise<Item> => {
  const iso = ctx.now().toISOString()
  const store = blank(fields.store)
  const size = blank(fields.size)
  const set = {
    watch: fields.watch,
    updatedAt: iso,
    ...(fields.price !== null
      ? { lastPriceMinor: fields.price.minor, currency: fields.price.currency }
      : {}),
    ...(store !== null ? { store } : {}),
    ...(size !== null ? { size } : {}),
  }
  const found = await matchRow(name, ctx)
  const id = found?.id ?? uuidv7()
  if (found === null) {
    const clean = name.trim()
    await ctx.db.insert(items).values({
      id,
      name: clean,
      key: itemKey(clean),
      source: 'manual',
      bought: 0,
      createdAt: iso,
      ...set,
    })
  } else {
    const update = ctx.db.update(items).set(set).where(eq(items.id, id))
    if (fields.watch) await update
    else await ctx.db.batch([update, cancelSweepHunts(id, ctx)])
  }
  const row = await rowById(id, ctx)
  if (row === undefined) throw new Error('deals: the item went missing as it was watched')
  return toItem(row)
}

/** Items, most bought first, filtered. */
export const listItems = async (
  q: { query?: string | undefined; watching?: boolean | undefined; limit: number },
  ctx: PluginContext,
): Promise<Item[]> => {
  const where: SQL[] = [READ_ITEM]
  for (const word of (q.query ?? '').toLowerCase().split(/\s+/)) {
    if (word !== '') where.push(sql`instr(lower(${items.name}), ${word}) > 0`)
  }
  if (q.watching !== undefined) where.push(eq(items.watch, q.watching))
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(...where))
    .orderBy(desc(items.bought), desc(items.lastBoughtAt), desc(items.createdAt))
    .limit(q.limit)
  return rows.map(toItem)
}

/** How many items there are, and how many are watched. */
export const itemCounts = async (
  ctx: PluginContext,
): Promise<{ items: number; watching: number }> => {
  const [row] = await ctx.db
    .select({
      items: count(),
      watching: sql<number>`coalesce(sum(case when ${items.watch} then 1 else 0 end), 0)`.mapWith(
        Number,
      ),
    })
    .from(items)
    .where(READ_ITEM)
  return { items: row?.items ?? 0, watching: row?.watching ?? 0 }
}

/**
 * Forgets an item, its purchases and its Amazon prices by day: the owner's own ask, so the rows
 * kept unread since ADR-0091 go with it.
 */
export const forgetItem = async (id: string, ctx: PluginContext): Promise<boolean> => {
  const iso = ctx.now().toISOString()
  const [, , , gone] = await ctx.db.batch([
    ctx.db.delete(purchases).where(eq(purchases.itemId, id)),
    ctx.db.delete(amazonPrices).where(eq(amazonPrices.itemId, id)),
    ctx.db.update(hunts).set({ itemId: null, updatedAt: iso }).where(eq(hunts.itemId, id)),
    ctx.db.delete(items).where(eq(items.id, id)).returning({ id: items.id }),
  ])
  return Array.isArray(gone) && gone.length > 0
}

type Bought = Pick<
  typeof purchases.$inferSelect,
  'itemId' | 'boughtAt' | 'store' | 'priceMinor' | 'currency' | 'source'
>

/**
 * What an item learned from Amazon's orders, learned again from its other purchases (ADR-0091): its
 * count, last purchase and store, and its last price too when that was one of Amazon's. A store or
 * price the owner gave (a watch) stays. The Amazon purchases themselves stay, unread.
 */
function withoutAmazon(
  row: ItemRow,
  read: readonly Bought[],
  amazon: readonly Bought[],
): Pick<ItemRow, 'bought' | 'lastBoughtAt' | 'store' | 'lastPriceMinor' | 'currency'> {
  const newest = [...read].sort((a, b) => (a.boughtAt < b.boughtAt ? 1 : -1))
  const priced = newest.find((p) => p.priceMinor !== null && p.currency !== null)
  const storeWasAmazon =
    row.store !== null &&
    amazon.some((p) => p.store !== null && storeKey(p.store) === storeKey(row.store ?? ''))
  const priceWasAmazon =
    row.lastPriceMinor !== null &&
    amazon.some((p) => p.priceMinor === row.lastPriceMinor && p.currency === row.currency)
  return {
    bought: read.length,
    lastBoughtAt: newest[0]?.boughtAt ?? null,
    store: mostSeen(read) ?? (storeWasAmazon ? null : row.store),
    lastPriceMinor: priceWasAmazon ? (priced?.priceMinor ?? null) : row.lastPriceMinor,
    currency: priceWasAmazon ? (priced?.currency ?? null) : row.currency,
  }
}

/**
 * Works out every item's cadence again from the purchases Deals reads, and what an item learned
 * from Amazon's orders from its other purchases; answers how many items it changed.
 */
export const relearn = async (ctx: PluginContext): Promise<number> => {
  const iso = ctx.now().toISOString()
  const rows = await ctx.db.select().from(items)
  if (rows.length === 0) return 0
  const all = await ctx.db
    .select({
      itemId: purchases.itemId,
      boughtAt: purchases.boughtAt,
      store: purchases.store,
      priceMinor: purchases.priceMinor,
      currency: purchases.currency,
      source: purchases.source,
    })
    .from(purchases)
  const byItem = new Map<string, Bought[]>()
  for (const p of all) byItem.set(p.itemId, [...(byItem.get(p.itemId) ?? []), p])
  const writes: BatchItem<'sqlite'>[] = []
  for (const row of rows) {
    const mine = byItem.get(row.id) ?? []
    const read = mine.filter((p) => p.source !== AMAZON)
    const amazon = mine.filter((p) => p.source === AMAZON)
    const set: Partial<ItemRow> = {
      everyDays: cadence(read.map((p) => p.boughtAt)),
      ...(amazon.length === 0 ? {} : withoutAmazon(row, read, amazon)),
    }
    if (Object.entries(set).every(([k, v]) => row[k as keyof ItemRow] === v)) continue
    writes.push(
      ctx.db
        .update(items)
        .set({ ...set, updatedAt: iso })
        .where(eq(items.id, row.id)),
    )
  }
  if (writes.length > 0) await ctx.db.batch(writes as Batch)
  return writes.length
}

/** Watched items due for a hunt: not hunted lately, the soonest to be bought first. */
export const dueForHunt = async (limit: number, ctx: PluginContext): Promise<Item[]> => {
  const since = new Date(ctx.now().getTime() - HUNT_EVERY_DAYS * DAY_MS).toISOString()
  const rows = await ctx.db
    .select()
    .from(items)
    .where(and(eq(items.watch, true), or(isNull(items.lastHuntAt), lt(items.lastHuntAt, since))))
  // Soonest nextAt first (unknown last), then the longest since a hunt (never first).
  const byNext = (a: Item, b: Item): number =>
    a.nextAt === b.nextAt
      ? 0
      : a.nextAt === null
        ? 1
        : b.nextAt === null
          ? -1
          : a.nextAt < b.nextAt
            ? -1
            : 1
  const byHunt = (a: Item, b: Item): number =>
    a.lastHuntAt === b.lastHuntAt
      ? 0
      : a.lastHuntAt === null
        ? -1
        : b.lastHuntAt === null
          ? 1
          : a.lastHuntAt < b.lastHuntAt
            ? -1
            : 1
  return rows
    .map(toItem)
    .sort((a, b) => byNext(a, b) || byHunt(a, b))
    .slice(0, Math.max(0, limit))
}

/** Records that an item was hunted. The best offer it got lives on the hunt, read from there. */
export const markHunted = async (itemId: string, ctx: PluginContext): Promise<void> => {
  const iso = ctx.now().toISOString()
  await ctx.db.update(items).set({ lastHuntAt: iso, updatedAt: iso }).where(eq(items.id, itemId))
}

/** The purchases with these outside ids already noted, for an import to skip. */
export const knownRefs = async (
  refs: readonly string[],
  ctx: PluginContext,
): Promise<Set<string>> => {
  if (refs.length === 0) return new Set()
  const rows = await ctx.db
    .select({ ref: purchases.ref })
    .from(purchases)
    .where(inArray(purchases.ref, [...refs]))
  return new Set(rows.flatMap((r) => (r.ref === null ? [] : [r.ref])))
}
