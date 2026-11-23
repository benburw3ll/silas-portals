// Settling (#1091): an order the portal holds whose status isn't known is asked its own details
// page where it stands. The daily read sees only the list's first page and the walk back leaves an
// order it holds as it is (order-read.ts, history.ts), so an order past the first page that was
// last read on its way, or in words the reader didn't know, would stay "Status unknown" for good
// (orders.ts, statusNow). After the walk, at most SETTLE_PER_RUN such orders a run (never one the
// first page still shows: those are the daily read's to tell) get their page:
// a plain GET of an address built from the order id on the store's own host (cart.ts), inside the
// walk's pages for the day. The page's status lines are read by the list's own shipmentStatus();
// a stored status changes only to one the page says. An order its page does not settle waits
// SETTLE_AGAIN_DAYS before it is asked again. These orders are history: never amazon.ordered or
// amazon.delivered. Logs hold counts: never an id or a page's words.
import type { PluginContext } from '@silas/sdk'
import { and, asc, desc, eq, inArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { orderDetailsUrl } from './cart.ts'
import { addDays } from './days.ts'
import { dayPagesOf, PAGES_PER_DAY } from './history.ts'
import { ANSWERED, LINE_STATUS } from './order-read.ts'
import { standingOf, statusNow } from './orders.ts'
import { readOrderStanding } from './pages.ts'
import { readPage, STOP_TEXT, type ReadStop } from './reading.ts'
import { lines, orders } from './schema.ts'
import type { Shop } from './shop.ts'
import { getState, KEYS, stateWrite } from './state.ts'

/** The most held orders one run asks their own page of. */
export const SETTLE_PER_RUN = 5
/** The days before an order its page did not settle is asked again. */
export const SETTLE_AGAIN_DAYS = 7
/** The most orders the asked-on days are kept for. */
const MAX_ASKED = 500

/** What one run of the settling did. */
export interface Settled {
  /** Details pages asked of the browser, and the ones Amazon answered. */
  asked: number
  pages: number
  /** Orders whose stored status changed to what their page says. */
  settled: number
  /** A stop that ended it (a sign-in, a robot check, the link's own), in words, or null. */
  why: string | null
}

/** The owner's day each order was last asked on, as amazon_state keeps it. */
const askedOf = (value: unknown): Map<string, string> =>
  new Map(
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.entries(value).filter(
          (e): e is [string, string] =>
            typeof e[1] === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e[1]),
        )
      : [],
  )

const ON_THE_WAY = new Set(['ordered', 'shipped', 'out-for-delivery'])

/**
 * The stops that are one order's page alone (it didn't answer, is of another kind, is too big, or
 * left the store's host): the run goes on. Any other stop ends it.
 */
const ALONE: ReadonlySet<ReadStop> = new Set(['failed', 'changed', 'too-big', 'left-host'])

/**
 * One run: the held orders past the list's first page whose given status is unknown and that
 * have no day still to come, the longest unasked first, each asked its details page once. Nothing while no store is known; a sign-in, a
 * robot check or a stop of the link ends it where it is.
 */
export async function settleOrders(ctx: PluginContext, shop: Shop): Promise<Settled> {
  const out: Settled = { asked: 0, pages: 0, settled: 0, why: null }
  const store = shop.store
  if (store === null) return out
  const at = await standingOf(ctx)
  const held = await ctx.db
    .select()
    .from(orders)
    .where(inArray(orders.status, [...ON_THE_WAY, 'unknown']))
    .orderBy(desc(orders.orderedAt), asc(orders.orderId))
  // An unknown status with a day still to come is on its way, and waits for that day. An order
  // the list's first page still shows is the daily read's to tell: settled here, its
  // amazon.delivered would never be sent.
  const open = held.filter(
    (r) =>
      statusNow(r, at) === 'unknown' &&
      !at.listed.has(r.orderId) &&
      !(r.expectedDay !== null && r.expectedDay >= at.today) &&
      (r.store ?? store) === store,
  )
  const asked = askedOf(await getState(ctx, KEYS.settle))
  const again = addDays(at.today, -SETTLE_AGAIN_DAYS)
  // The longest unasked first (never asked before any asked), the newest first among those.
  const due = open
    .filter((r) => (asked.get(r.orderId) ?? '') <= again)
    .sort((a, b) => (asked.get(a.orderId) ?? '').localeCompare(asked.get(b.orderId) ?? ''))
  if (due.length === 0) return out

  let dayPages = await dayPagesOf(ctx, at.today)
  const now = ctx.now().toISOString()
  const writes: BatchItem<'sqlite'>[] = []
  for (const row of due.slice(0, SETTLE_PER_RUN)) {
    if (dayPages >= PAGES_PER_DAY) break
    const url = orderDetailsUrl(store, row.orderId)
    if (url === null) {
      asked.set(row.orderId, at.today)
      continue
    }
    out.asked += 1
    dayPages += 1
    const page = await readPage(ctx, url, 'order-details', { quiet: true })
    if (!page.ok) {
      if (ANSWERED.has(page.stop)) out.pages += 1
      if (ALONE.has(page.stop)) {
        // That order's page alone: it waits its week, the others are asked.
        asked.set(row.orderId, at.today)
        continue
      }
      // A sign-in, a robot check or the link's own stop: nothing more goes to Amazon now, and
      // this order is asked again next time.
      out.why = STOP_TEXT[page.stop]
      break
    }
    out.pages += 1
    asked.set(row.orderId, at.today)
    const read = readOrderStanding(page.html, at.today)
    const said = read !== null && read.orderId === row.orderId ? read.standing : null
    if (said === null) continue
    // "On the way" with no day to come says nothing the list didn't: the order stays as it is.
    const toCome = said.expectedDay !== null && said.expectedDay >= at.today
    if (ON_THE_WAY.has(said.status) && !toCome) continue
    writes.push(
      ctx.db
        .update(orders)
        .set({
          status: said.status,
          expectedDay: said.expectedDay,
          deliveredDay: said.deliveredDay ?? row.deliveredDay,
          updatedAt: now,
        })
        .where(eq(orders.orderId, row.orderId)),
      // Its lines follow, where they still hold the reader's own word for an order on its way.
      ctx.db
        .update(lines)
        .set({ status: LINE_STATUS[said.status], updatedAt: now })
        .where(and(eq(lines.orderId, row.orderId), inArray(lines.status, ['Ordered', 'Shipped']))),
    )
    out.settled += 1
  }

  // The days asked on, for the orders still not known (a settled one needs none), newest kept.
  const still = new Set(open.map((r) => r.orderId))
  const kept = Object.fromEntries([...asked].filter(([id]) => still.has(id)).slice(-MAX_ASKED))
  await ctx.db.batch([
    stateWrite(ctx, KEYS.settle, kept),
    stateWrite(ctx, KEYS.historyDay, { day: at.today, pages: dayPages }),
    ...writes,
  ])
  ctx.log.info(
    { due: due.length, asked: out.asked, settled: out.settled, stopped: out.why !== null },
    'orders settled',
  )
  return out
}
