// The walk back through the owner's older orders (#1038). The hourly read takes the orders list's
// first page; beside it, the walk reads older list pages through the list's own time filter, a
// year at a time, newest first, and each page's new orders' details as the hourly read does
// (order-read.ts, readListed). It ends at the years the owner asked for (the `historyYears` want,
// HISTORY_YEARS while unset) or at the list's end, and goes on from where it stopped when the
// owner asks for more years. Its orders are history: never amazon.ordered or amazon.delivered,
// and an order the portal holds already (from the export, say) is left as it is.
//
// The pace: per hourly run at most LISTS_PER_RUN list pages (each a drawn read, a background tab
// each) and DETAILS_PER_RUN details pages; per owner's day at most PAGES_PER_DAY pages, so the
// shopping and the prices keep room under core's pace for the host (60 an hour, 300 a day). A
// sign-in, a robot check, a pause or any other stop of the link ends the run where it is.
//
// Every address is built here: the store's own host (cart.ts), the filter's name and a year's
// value as the page's own select names them, each checked against its shape, and a page number
// the walk counts itself. No link on a page is followed, and only GET pages are asked for. The
// cursor (the filter and the page reached) and whether the walk ended live in amazon_state, so
// a restart goes on from it. Logs hold counts and states: never an id, a name or an address.
import type { PluginContext } from '@silas/sdk'
import { min } from 'drizzle-orm'
import { z } from 'zod'
import { currencyOf, ordersUrl } from './cart.ts'
import { ORDERS_DRAWN, readListed, type OrderReadDeps, type WalkStart } from './order-read.ts'
import {
  FILTER_NAME,
  parseListPager,
  parseOrderList,
  YEAR_FILTER,
  type ListPager,
  type OrderList,
} from './pages.ts'
import { pageGood, readPage, STOP_TEXT } from './reading.ts'
import { lines } from './schema.ts'
import type { Shop } from './shop.ts'
import { keepSkeleton } from './skeleton.ts'
import { getState, KEYS, stateWrite } from './state.ts'

/** How many years back the orders are read while the owner set no `historyYears`. */
export const HISTORY_YEARS = 3
/**
 * The most list pages, and details pages, one daily run of the walk asks for. With the first
 * page, its five details and the price read, a morning stays under the link's 60 pages an hour.
 */
export const LISTS_PER_RUN = 8
export const DETAILS_PER_RUN = 30
/** The most pages the walk asks for in one of the owner's days. */
export const PAGES_PER_DAY = 150
/** The most pages of one year the walk counts to: past it, that year is taken as read. */
const MAX_PAGE = 200

/** Where the walk is: the filter's name and year, the page, and whether (and why) it ended. */
const Cursor = z.object({
  /**
   * 2 since the store's page numbers were read right (#1084): a cursor without it was left by a
   * walk that skipped every year past its first page, so it doesn't parse and the walk starts again
   * from the newest year.
   */
  v: z.literal(2),
  name: z
    .string()
    .regex(FILTER_NAME)
    .refine((n) => n.toLowerCase() !== 'page'),
  filter: z.string().regex(YEAR_FILTER),
  page: z.int().min(1).max(MAX_PAGE),
  /** `years`: it reached the years asked for; `end`: the list's end; null while it goes on. */
  done: z.enum(['years', 'end']).nullable(),
  /** The years asked for when it last read: a larger want starts it again after `years`. */
  years: z.int().min(1).max(10),
})
type Cursor = z.infer<typeof Cursor>

const DayCount = z.object({ day: z.iso.date(), pages: z.int().min(0) })

/**
 * The pages asked for so far on one of the owner's days: the walk's, and the settling's
 * (settle.ts, #1091), which shares the day's budget.
 */
export async function dayPagesOf(ctx: PluginContext, today: string): Promise<number> {
  const counted = DayCount.safeParse(await getState(ctx, KEYS.historyDay))
  return counted.success && counted.data.day === today ? counted.data.pages : 0
}

/** The years the owner asked for (the `historyYears` want), HISTORY_YEARS while unset. */
export async function historyYears(ctx: PluginContext): Promise<number> {
  const v = (await ctx.wants()).historyYears
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 10 ? v : HISTORY_YEARS
}

const cursorOf = async (ctx: PluginContext): Promise<Cursor | null> => {
  const read = Cursor.safeParse(await getState(ctx, KEYS.history))
  return read.success ? read.data : null
}

const yearOf = (filter: string): number => Number(YEAR_FILTER.exec(filter)?.[1] ?? Number.NaN)

/** The years the pages offer as filters, newest first. */
const yearsOffered = (...pagers: readonly ListPager[]): string[] =>
  [...new Set(pagers.flatMap((p) => p.filters).filter((f) => YEAR_FILTER.test(f)))].sort(
    (a, b) => yearOf(b) - yearOf(a),
  )

/** The owner's day `years` years before `today`: "2026-03-10" and 3 give "2023-03-10". */
export const yearsBefore = (today: string, years: number): string =>
  `${String(Number(today.slice(0, 4)) - years).padStart(4, '0')}${today.slice(4)}`

/** Whether the walk has ended for the years asked for now. */
const ended = (c: Cursor, years: number): boolean =>
  c.done === 'end' || (c.done === 'years' && years <= c.years)

/**
 * A list page's address: the store's own host, the filter's name and year, and the page. The
 * cursor counts pages as the pager shows them (from 1); the store's `page` value counts from 0
 * (its pager links page 2 as `page=1`, seen on the real list on 2026-11-22, #1084).
 */
export const historyUrl = (store: string, c: Pick<Cursor, 'name' | 'filter' | 'page'>): string =>
  `${ordersUrl(store)}?${new URLSearchParams({ [c.name]: c.filter, page: String(c.page - 1) }).toString()}`

/** How far back the orders go, as the overview's `source` says it. */
export interface HistoryView {
  /** The years asked for. */
  years: number
  /** When the oldest order the portal holds was placed, or null with none. */
  backTo: string | null
  /** Whether the walk goes on. */
  reading: boolean
}

/** How far back the orders go and whether the walk goes on; null before the walk began. */
export async function historyView(ctx: PluginContext): Promise<HistoryView | null> {
  const cursor = await cursorOf(ctx)
  if (cursor === null) return null
  const years = await historyYears(ctx)
  const [oldest] = await ctx.db.select({ at: min(lines.orderedAt) }).from(lines)
  return { years, backTo: oldest?.at ?? null, reading: !ended(cursor, years) }
}

/** What one run of the walk did. */
export interface HistoryRead {
  /** List pages and details pages asked for. */
  lists: number
  details: number
  added: number
  moved: number
  written: number
  unknown: number
  kept: number
  /** What stopped it, in the owner's words, or null. */
  why: string | null
}

/**
 * The cursor after a page read whole: the same page when an order on it is older than the years
 * asked for (the walk stops there, to go on from it when the owner asks for more), else the next
 * page, else the next older year the filter offers, else the list's end.
 */
function advance(c: Cursor, next: boolean, reaches: boolean, years: string[], last: number) {
  if (reaches) return { ...c, done: 'years' as const }
  if (next && c.page < MAX_PAGE) return { ...c, page: c.page + 1 }
  const older = years.find((f) => yearOf(f) < yearOf(c.filter))
  if (older === undefined) return { ...c, done: 'end' as const }
  const moved = { ...c, filter: older, page: 1 }
  return yearOf(older) < last ? { ...moved, done: 'years' as const } : moved
}

/**
 * One run of the walk, after the hourly read: from the cursor (or, the first time, the newest
 * year the first page's filter offers), list page by list page, each one's new orders' details,
 * within the run's and the day's pages. Nothing while no store is known or the hourly read
 * didn't read its page whole (`start` null), and nothing once the walk ended.
 */
export async function readHistory(
  ctx: PluginContext,
  shop: Shop,
  start: WalkStart | null,
  deps: OrderReadDeps,
): Promise<HistoryRead> {
  const out: HistoryRead = {
    lists: 0,
    details: 0,
    added: 0,
    moved: 0,
    written: 0,
    unknown: 0,
    kept: 0,
    why: null,
  }
  const store = shop.store
  if (store === null || start === null) return out
  const years = await historyYears(ctx)
  const today = ctx.dayOf()
  const cutoff = yearsBefore(today, years)
  const lastYear = Number(cutoff.slice(0, 4))
  let cursor = await cursorOf(ctx)
  if (cursor === null) {
    const begin = Cursor.safeParse({
      v: 2,
      name: start.pager.name,
      filter: yearsOffered(start.pager)[0],
      page: 1,
      done: null,
      years,
    })
    if (!begin.success) {
      // No filter of a known shape on the first page: nothing to walk, and nothing kept.
      ctx.log.info({ filters: start.pager.filters.length }, 'history not started')
      return out
    }
    cursor = begin.data
  }
  if (ended(cursor, years)) return out
  cursor = { ...cursor, done: null, years }
  let dayPages = await dayPagesOf(ctx, today)
  const save = async (c: Cursor) => {
    await ctx.db.batch([
      stateWrite(ctx, KEYS.history, c),
      stateWrite(ctx, KEYS.historyDay, { day: today, pages: dayPages }),
    ])
  }
  const currency = currencyOf(store)
  const pictured = new Set(shop.images.keys())

  while (
    cursor.done === null &&
    out.lists < LISTS_PER_RUN &&
    out.details < DETAILS_PER_RUN &&
    dayPages < PAGES_PER_DAY
  ) {
    if (yearOf(cursor.filter) < lastYear) {
      cursor = { ...cursor, done: 'years' }
      break
    }
    out.lists += 1
    dayPages += 1
    const page = await readPage(ctx, historyUrl(store, cursor), 'orders', {
      drawn: ORDERS_DRAWN,
      // One odd old page says nothing of the pages the hourly read reads.
      quiet: true,
      onChanged: (html) => keepSkeleton(ctx, deps.writeSkeleton, 'orders', html),
    })
    if (!page.ok) {
      // It is read again next time, from the same page.
      out.why = STOP_TEXT[page.stop]
      break
    }
    const list = parseOrderList(page.html, { today, currency })
    const pager = parseListPager(page.html)
    if (list === null || pager === null) {
      out.why = STOP_TEXT.changed
      break
    }
    // Amazon answered another span of time than the one asked for: the filter isn't read as the
    // walk thinks, so it ends rather than guess.
    if (pager.selected !== null && pager.selected !== cursor.filter) {
      ctx.log.info({ lists: out.lists }, 'history filter not taken')
      cursor = { ...cursor, done: 'end' }
      break
    }
    await pageGood(ctx)
    // Another page than the one asked for: that year's pages aren't read as the walk thinks.
    const samePage = pager.page === null || pager.page === cursor.page
    // Numbers only (#1084): a page the store answers with another number than asked is dropped.
    if (!samePage) ctx.log.info({ asked: cursor.page, shown: pager.page }, 'history page not asked')
    ctx.log.info(
      { page: cursor.page, cards: list.orders.length + list.unread.length, next: pager.next },
      'history page read',
    )
    const older = (day: string | null) => day !== null && day < cutoff
    const reaches = list.orders.some((o) => older(o.day)) || list.unread.some((u) => older(u.day))
    const inRange: OrderList = {
      ...list,
      orders: samePage ? list.orders.filter((o) => !older(o.day)) : [],
      unread: samePage ? list.unread.filter((u) => !older(u.day)) : [],
    }
    const done = await readListed(
      ctx,
      store,
      deps,
      inRange,
      {
        history: true,
        most: Math.min(DETAILS_PER_RUN - out.details, PAGES_PER_DAY - dayPages),
        skip: start.ids,
      },
      pictured,
    )
    out.details += done.asked
    dayPages += done.asked
    out.added += done.added
    out.moved += done.moved
    out.written += done.written
    out.unknown += done.unknown
    out.kept += done.kept
    for (const asin of done.pictured) pictured.add(asin)
    if (done.stop !== null) {
      out.why = done.stop
      break
    }
    // Some of the page's orders wait for the details budget: the page is read again next time.
    if (done.waiting > 0) break
    cursor = advance(
      cursor,
      samePage && pager.next,
      samePage && reaches,
      yearsOffered(pager, start.pager),
      lastYear,
    )
    await save(cursor)
  }
  await save(cursor)
  ctx.log.info(
    {
      lists: out.lists,
      details: out.details,
      written: out.written,
      added: out.added,
      unknown: out.unknown,
      kept: out.kept,
      day: dayPages,
      state: cursor.done ?? 'reading',
      stopped: out.why !== null,
    },
    'history read',
  )
  return out
}
