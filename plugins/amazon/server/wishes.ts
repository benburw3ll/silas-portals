// Shopping for the owner (#1019): a thing they never bought becomes a wish, and one search of
// their own store through their browser gives it up to five candidates to pick from. A search
// runs only for a wish the owner asked for (their message, the body's field, Telegram, or their
// Refresh), never from a job, and at most MAX_SEARCHES_PER_DAY a day on top of the browser's own
// pace. Candidate names are page text: untrusted, cut short, and passed to Silas as data. The
// portal makes no AI call. Logs hold ids and counts, never the owner's words or a product name.
import { ActionError, CHAT_PHOTOS_FIELD, type ChatPhoto, type PluginContext } from '@silas/sdk'
import { and, asc, eq, inArray, isNotNull, like, ne, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Candidate, Wish } from '../contract.ts'
import { currencyOf, searchUrl } from './cart.ts'
import { DEAL_CHARS, DELIVERY_CHARS, parseSearch } from './pages.ts'
import { chatPhotosOf, keepPictures, type FetchPicture } from './pictures.ts'
import { linkState, pageChanged, pageGood, readPage, STOP_TEXT } from './reading.ts'
import { lines, state, wishes } from './schema.ts'
import { moneyText, productLink } from './shop.ts'
import { getState } from './state.ts'

/** The most searches of Amazon a day, whoever asked. */
export const MAX_SEARCHES_PER_DAY = 10
/** The most candidates a wish keeps. */
export const MAX_CANDIDATES = 5
/** The wishes still open: waiting, to pick from, or with nothing found. */
export const OPEN_WISHES = ['looking', 'pick', 'none'] as const

const SEARCHES = 'searches'

/** A candidate as amazon_wishes keeps it; one kept before #1040 has no regular price or words. */
const Stored = z.object({
  asin: z.string(),
  name: z.string(),
  priceMinor: z.int().nullable(),
  currency: z.string().nullable(),
  listMinor: z.int().nullable().default(null),
  deal: z.string().max(DEAL_CHARS).nullable().default(null),
  rating: z.number().nullable(),
  ratings: z.int().nullable(),
  delivery: z.string().max(DELIVERY_CHARS).nullable().default(null),
  image: z.string().nullable(),
})
type Stored = z.infer<typeof Stored>

export const storedCandidates = (json: string): Stored[] => {
  try {
    const parsed = z.array(Stored).safeParse(JSON.parse(json))
    return parsed.success ? parsed.data : []
  } catch {
    return []
  }
}

const money = (minor: number | null, currency: string | null) =>
  minor !== null && currency?.length === 3 ? { minor, currency } : null

const toCandidate = (c: Stored, store: string | null): Candidate => ({
  asin: c.asin,
  name: c.name,
  price: money(c.priceMinor, c.currency),
  listPrice: money(c.listMinor, c.currency),
  deal: c.deal,
  rating: c.rating,
  ratings: c.ratings,
  delivery: c.delivery,
  image: c.image,
  url: productLink(store, c.asin),
})

type Row = typeof wishes.$inferSelect

/** A wish for the contract; its candidates link to `store`, the one the owner's links go to. */
export const toWish = (r: Row, waiting: string | null, store: string | null): Wish => ({
  id: r.id,
  words: r.words,
  quantity: r.quantity,
  maxPrice: money(r.maxMinor, r.currency),
  note: r.note,
  state: r.state as Wish['state'],
  waiting: r.state === 'looking' ? waiting : null,
  candidates: storedCandidates(r.candidates).map((c) => toCandidate(c, store)),
  askedAt: r.createdAt,
})

/** The day's search count's key: one per owner's day. */
export const searchesKey = (day: string) => `${SEARCHES}:${day}`

/** How many searches went out today (the owner's day). */
export async function searchesToday(ctx: PluginContext): Promise<number> {
  const v = await getState(ctx, searchesKey(ctx.dayOf()))
  return typeof v === 'number' && Number.isInteger(v) ? v : 0
}

/**
 * Counts one search against today, in one statement so two asks at once can't both slip under
 * the limit; answers the count with this one in. Earlier days' counts go.
 */
async function countSearch(ctx: PluginContext): Promise<number> {
  const key = searchesKey(ctx.dayOf())
  const at = ctx.now().toISOString()
  const [row] = await ctx.db
    .insert(state)
    .values({ key, value: '1', updatedAt: at })
    .onConflictDoUpdate({
      target: state.key,
      set: { value: sql`cast(cast(${state.value} as integer) + 1 as text)`, updatedAt: at },
    })
    .returning({ value: state.value })
  await ctx.db.delete(state).where(and(like(state.key, `${SEARCHES}:%`), ne(state.key, key)))
  return Number(row?.value ?? '0')
}

/** Why a wish still looking waits, or null when nothing holds it back. */
export async function waitingWhy(ctx: PluginContext, store: string | null): Promise<string | null> {
  if (store === null) return 'Pick your Amazon store first, on the hub’s Portals page.'
  const link = await linkState(ctx)
  if (!link.linked) return STOP_TEXT['not-linked']
  if (link.away) return 'The browser is closed: it searches when you press Refresh.'
  if ((await searchesToday(ctx)) >= MAX_SEARCHES_PER_DAY) {
    return `Amazon was searched ${String(MAX_SEARCHES_PER_DAY)} times today: it searches again tomorrow.`
  }
  return null
}

/** The open wishes, oldest first. */
export async function openWishes(ctx: PluginContext, store: string | null): Promise<Wish[]> {
  const rows = await ctx.db
    .select()
    .from(wishes)
    .where(inArray(wishes.state, [...OPEN_WISHES]))
    .orderBy(asc(wishes.createdAt), asc(wishes.id))
  const waiting = rows.some((r) => r.state === 'looking') ? await waitingWhy(ctx, store) : null
  return rows.map((r) => toWish(r, waiting, store))
}

/**
 * The candidates' kept pictures for the owner's chat (#1040), in the wishes' order, at most five:
 * each captioned with its number in its wish, its name and its price ("2. Example Lamp · $24.99").
 * With candidates of more than one wish, the wish's words go first, so the numbers stay plain.
 */
export async function candidatePhotos(
  ctx: PluginContext,
  open: readonly Wish[],
): Promise<ChatPhoto[]> {
  const shown = open.filter((w) => w.candidates.some((c) => c.image !== null))
  const wanted = shown.flatMap((w) =>
    w.candidates.map((c, i) => {
      const price = c.price === null ? '' : ` · ${moneyText(c.price)}`
      const lead = shown.length > 1 ? `${w.words}, ` : ''
      return { image: c.image, caption: `${lead}${String(i + 1)}. ${c.name}${price}` }
    }),
  )
  return chatPhotosOf(ctx, wanted)
}

/** An answer with its wishes' candidate pictures for the chat, when any was kept (#1040). */
export async function withPhotos<T extends { wishes: Wish[] }>(
  ctx: PluginContext,
  out: T,
): Promise<T & { [CHAT_PHOTOS_FIELD]?: ChatPhoto[] }> {
  const photos = await candidatePhotos(ctx, out.wishes)
  if (photos.length > 0) ctx.log.info({ photos: photos.length }, 'pictures for the chat')
  return photos.length === 0 ? out : { ...out, [CHAT_PHOTOS_FIELD]: photos }
}

/** The ASINs that have a picture already: on an order line, or on a candidate. */
async function knownPictures(ctx: PluginContext): Promise<Set<string>> {
  const known = new Set(
    (
      await ctx.db.selectDistinct({ asin: lines.asin }).from(lines).where(isNotNull(lines.image))
    ).map((r) => r.asin),
  )
  for (const w of await ctx.db.select({ candidates: wishes.candidates }).from(wishes)) {
    for (const c of storedCandidates(w.candidates)) if (c.image !== null) known.add(c.asin)
  }
  return known
}

/** A picture already kept for an ASIN on a candidate, by ASIN. */
async function candidatePictures(ctx: PluginContext): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const w of await ctx.db.select({ candidates: wishes.candidates }).from(wishes)) {
    for (const c of storedCandidates(w.candidates)) {
      if (c.image !== null && !out.has(c.asin)) out.set(c.asin, c.image)
    }
  }
  return out
}

/** What one search did: whether it went out, and the plain reason when it didn't. */
export type SearchDone = { searched: true } | { searched: false; why: string }

/**
 * Searches the owner's store once for a wish still looking, and keeps up to MAX_CANDIDATES:
 * sponsored results out, and those over the wish's price (or with no price shown, when it has
 * one). The wish moves to `pick`, or `none` when nothing is left; on any stop it stays looking.
 */
export async function searchWish(
  ctx: PluginContext,
  id: number,
  store: string | null,
  fetchPicture: FetchPicture,
): Promise<SearchDone> {
  const [row] = await ctx.db.select().from(wishes).where(eq(wishes.id, id))
  if (row?.state !== 'looking') return { searched: false, why: 'Not waiting for a search.' }
  const why = await waitingWhy(ctx, store)
  if (why !== null || store === null) return { searched: false, why: why ?? '' }
  // Counted before the page goes out, so a failed page still counts against the day.
  if ((await countSearch(ctx)) > MAX_SEARCHES_PER_DAY) {
    return { searched: false, why: (await waitingWhy(ctx, store)) ?? '' }
  }
  const read = await readPage(ctx, searchUrl(store, row.words), 'search')
  if (!read.ok) return { searched: false, why: STOP_TEXT[read.stop] }
  const currency = currencyOf(store)
  const results = parseSearch(read.html, currency)
  if (results === null) {
    await pageChanged(ctx)
    return { searched: false, why: STOP_TEXT.changed }
  }
  await pageGood(ctx)
  const fit = results
    .filter((r) => !r.sponsored)
    .filter((r) => row.maxMinor === null || (r.priceMinor !== null && r.priceMinor <= row.maxMinor))
    .slice(0, MAX_CANDIDATES)
  const kept = await keepPictures(
    ctx,
    fetchPicture,
    fit.map((r) => ({ asin: r.asin, src: r.imageSrc })),
    await knownPictures(ctx),
  )
  const already = await candidatePictures(ctx)
  const stored: Stored[] = fit.map((r) => ({
    asin: r.asin,
    name: r.name,
    priceMinor: r.priceMinor,
    currency: r.priceMinor === null ? null : currency,
    listMinor: r.priceMinor === null ? null : r.listMinor,
    deal: r.deal,
    rating: r.rating,
    ratings: r.ratings,
    delivery: r.delivery,
    image: kept.get(r.asin) ?? already.get(r.asin) ?? null,
  }))
  await ctx.db
    .update(wishes)
    .set({
      candidates: JSON.stringify(stored),
      state: stored.length > 0 ? 'pick' : 'none',
      updatedAt: ctx.now().toISOString(),
    })
    .where(and(eq(wishes.id, id), eq(wishes.state, 'looking')))
  ctx.log.info({ wish: id, results: results.length, candidates: stored.length }, 'wish searched')
  return { searched: true }
}

/**
 * The candidate the owner picked for a wish, checked: the wish is open and the ASIN is one of
 * its candidates. Answers the candidate and how many it was picked from.
 */
export async function pickedCandidate(
  ctx: PluginContext,
  id: number,
  asin: string,
): Promise<{ candidate: Stored; from: number; words: string; quantity: number }> {
  const [row] = await ctx.db.select().from(wishes).where(eq(wishes.id, id))
  if (row === undefined || !(OPEN_WISHES as readonly string[]).includes(row.state)) {
    throw new ActionError('unknown_wish', `There is no open wish ${String(id)}.`, 404)
  }
  const all = storedCandidates(row.candidates)
  const candidate = all.find((c) => c.asin === asin)
  if (candidate === undefined) {
    throw new ActionError(
      'not_a_candidate',
      `${asin} isn't one of the products found for “${row.words}”.`,
      400,
    )
  }
  return { candidate, from: all.length, words: row.words, quantity: row.quantity }
}

/** For the basket: each picked product's picture and how many it was picked from, by ASIN. */
export async function pickedInfo(
  ctx: PluginContext,
): Promise<Map<string, { image: string | null; from: number }>> {
  const out = new Map<string, { image: string | null; from: number }>()
  const rows = await ctx.db
    .select({ candidates: wishes.candidates })
    .from(wishes)
    .where(eq(wishes.state, 'carted'))
  for (const r of rows) {
    const all = storedCandidates(r.candidates)
    for (const c of all) if (!out.has(c.asin)) out.set(c.asin, { image: c.image, from: all.length })
  }
  return out
}
