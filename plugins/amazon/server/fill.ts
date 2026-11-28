// The cart fill with nobody at the PC (ADR-0079, #1332). The owner's confirm hands a fill to core
// with ctx.after and answers at once ("Filling your Amazon Fresh cart…"); it writes nothing, so a
// call that fails after its hand-over (core then drops the work) leaves nothing behind. The work
// records the fill in amazon_fills as its first step, only while no other runs. Core runs it once
// the confirm answered, in no turn, under FILL_MS, in the
// owner's own chain one call deeper: it may act, it may never place. The work starts the browser
// when it is away (ctx.browser.wake), reads the link again, fills store by store and reads each
// cart back (local-cart.ts), settles the lines as each store ends, and sends one Telegram message
// when it ends (amazon.cartFilled): what each cart holds at Amazon's prices with its subtotal and
// link, what is missing and why, and plainly that nothing was ordered. One fill at a time for the
// home; one still running when core starts again was cut by the stop, is marked stopped and
// reports what went in. The work's ctx.signal is its own, never the confirm's. Logs hold the
// fill's id, counts and codes, never a name, a price or a URL.
import { defineAlert, type PluginContext } from '@silas/sdk'
import { and, eq, inArray, ne } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { LOCAL_UNIT_LIMIT, type InCart, type Missing } from '../contract.ts'
import { localMarketName } from '../stores.ts'
import { localCartUrl, mainCartUrl } from './cart.ts'
import {
  fillCarts,
  type CartLine,
  type Compared,
  type FilledCart,
  type FillStore,
} from './local-cart.ts'
import { linkState, STOP_TEXT, type ReadStop } from './reading.ts'
import { basket, fills } from './schema.ts'
import { reopenSent } from './sent.ts'
import { loadShop, moneyText, plural, type Shop } from './shop.ts'
import type { WriteSkeleton } from './skeleton.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** How long a fill may run once handed over: 40 units at the pace, and starting the browser. */
export const FILL_MS = 600_000

/** One line a fill was asked to put in: never a name or a link. */
export interface FillLine {
  asin: string
  quantity: number
  /** The local-market store's id, or null for the main store. */
  brand: string | null
}

/** How a fill ended besides a stop of its acts or reads: the confirm's own refusal codes. */
export type FillEnd = ReadStop | 'browser_away' | 'browser_paused' | 'acting_off' | 'stopped'

type Row = typeof fills.$inferSelect

const isFillLine = (v: unknown): v is FillLine =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as FillLine).asin === 'string' &&
  typeof (v as FillLine).quantity === 'number' &&
  ((v as FillLine).brand === null || typeof (v as FillLine).brand === 'string')

const jsonList = <T>(raw: string, ok: (v: unknown) => v is T): T[] => {
  try {
    const v: unknown = JSON.parse(raw)
    return Array.isArray(v) ? v.filter(ok) : []
  } catch {
    return []
  }
}

const linesOf = (row: Row): FillLine[] => jsonList(row.lines, isFillLine)
const settledOf = (row: Row): string[] =>
  jsonList(row.settled, (v): v is string => typeof v === 'string')

/**
 * The fill's one Telegram message (ADR-0079 point 11): the answer to the owner's own ask, sent
 * once when the fill ends. No buttons: the owner opens the cart on Amazon and buys there.
 */
export const cartFilled = defineAlert({
  name: 'amazon.cartFilled',
  title: 'Your Amazon cart is filled',
  description:
    'Sent once when a cart fill you asked for ends: what each cart holds at Amazon’s prices, what is missing and why, each cart’s link, and that nothing was ordered.',
  closeOnSend: true,
})

/** Why a line isn't in its store's cart in full, in a few words. */
export const missingWords = (m: Missing, confirmed: number): string => {
  switch (m.why) {
    case 'fewer':
      return `${String(m.inCart ?? 0)} of ${String(confirmed)} in the cart`
    case 'out-of-stock':
      return 'out of stock'
    case 'not-on-store':
      return 'not sold there now'
    case 'over-limit':
      return `over the ${String(LOCAL_UNIT_LIMIT)} items one fill puts in`
    case 'not-read':
      return "not known: the cart wasn't read"
    case 'not-added':
      return 'not added'
  }
}

/** "3 items, $12.34": what a read cart holds, and its subtotal when known. */
export const cartSum = (c: Pick<InCart, 'lines' | 'subtotal'>): string => {
  const n = c.lines.reduce((sum, l) => sum + l.quantity, 0)
  return `${plural(n, 'item', 'items')}${c.subtotal === null ? '' : `, ${moneyText(c.subtotal)}`}`
}

/** A store's name in the owner's words: its own, or "Amazon" for the main store. */
const nameOf = (store: FillStore): string => store?.name ?? 'Amazon'

/** The store's own cart page. */
const cartLink = (host: string, store: FillStore): string =>
  store === null ? mainCartUrl(host) : localCartUrl(host, store.brand)

/** The stores of some lines, once each: the local-market ones first, then the main store. */
export const storesOf = (lines: readonly { store: FillStore }[]): FillStore[] => {
  const out: FillStore[] = []
  for (const l of [
    ...lines.filter((x) => x.store !== null),
    ...lines.filter((x) => x.store === null),
  ]) {
    if (!out.some((s) => (s?.brand ?? null) === (l.store?.brand ?? null))) out.push(l.store)
  }
  return out
}

/** "your Amazon Fresh cart", "your Amazon Fresh and Amazon carts". */
const cartsWords = (stores: readonly FillStore[]): string => {
  const names = stores.map(nameOf)
  const list =
    names.length <= 1
      ? (names[0] ?? 'Amazon')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`
  return `your ${list} ${names.length > 1 ? 'carts' : 'cart'}`
}

/** What the confirm answers when it handed a fill over (#1332): it reports by itself at its end. */
export const fillingText = (stores: readonly FillStore[]): string =>
  `Filling ${cartsWords(stores)}… A message says what went in once it’s done; nothing is ordered.`

/** What a confirm hands over: who asked, and the lines to put in. Never a row: the work makes it. */
export interface FillAsk {
  via: string
  lines: readonly FillLine[]
}

/**
 * The handed-over work's first step (#1332): records the fill as running, in one insert that
 * does nothing while another fill runs (the table's `amazon_fills_one_running` index). Answers its
 * id, or null when another fill got there first. A confirm whose work core drops (the call failed
 * after it handed over) so leaves nothing behind.
 */
export async function claimFill(
  ctx: PluginContext,
  ask: FillAsk,
  start: string,
): Promise<number | null> {
  const at = ctx.now()
  const [row] = await ctx.db
    .insert(fills)
    .values({
      state: 'running',
      via: ask.via,
      lines: JSON.stringify(ask.lines),
      start,
      startedAt: at.toISOString(),
      day: ctx.dayOf(at),
    })
    .onConflictDoNothing()
    .returning({ id: fills.id })
  return row?.id ?? null
}

/** How much past its own time limit a running fill of this core start still counts as running. */
export const FILL_MARGIN_MS = 120_000

/** The fills recorded as running. */
export const runningFills = (ctx: PluginContext): Promise<Row[]> =>
  ctx.db.select().from(fills).where(eq(fills.state, 'running'))

/**
 * Ends a running fill: `done` with the code it ended on, or `stopped` when core stopped under it.
 * Answers whether this call ended it (another may have, a moment before).
 */
export async function endFill(
  ctx: PluginContext,
  id: number,
  state: 'done' | 'stopped',
  ended: FillEnd | null,
): Promise<boolean> {
  const changed = await ctx.db
    .update(fills)
    .set({ state, ended, endedAt: ctx.now().toISOString() })
    .where(and(eq(fills.id, id), eq(fills.state, 'running')))
    .returning({ id: fills.id })
  return changed.length > 0
}

/** Adds the ASINs a cart was found to hold to the fill's record. */
const addSettled = async (ctx: PluginContext, id: number, asins: readonly string[]) => {
  const [row] = await ctx.db.select().from(fills).where(eq(fills.id, id))
  if (row === undefined) return
  const settled = [...new Set([...settledOf(row), ...asins])]
  await ctx.db
    .update(fills)
    .set({ settled: JSON.stringify(settled) })
    .where(eq(fills.id, id))
}

/** A fill's lines as the basket holds them now (still waiting), with their stores named. */
async function linesNow(ctx: PluginContext, shop: Shop, asked: readonly FillLine[]) {
  if (asked.length === 0) return []
  const rows = await ctx.db
    .select()
    .from(basket)
    .where(
      and(
        inArray(
          basket.asin,
          asked.map((l) => l.asin),
        ),
        ne(basket.state, 'sent'),
      ),
    )
  return asked.flatMap((l): CartLine[] => {
    const row = rows.find((r) => r.asin === l.asin)
    if (row === undefined) return []
    const store =
      l.brand === null ? null : { brand: l.brand, name: localMarketName(shop.host, l.brand) }
    return [{ asin: l.asin, name: row.name, quantity: row.quantity, store }]
  })
}

/** What a fill's report says, from what it did. */
export interface FillReport {
  host: string
  stores: FillStore[]
  lines: readonly CartLine[]
  carts: readonly FilledCart[]
  missing: readonly Missing[]
  ended: FillEnd | null
}

/** Why a fill ended before or while filling, in the owner's words, with the one next step. */
const ENDED: Partial<Record<FillEnd, (host: string) => string>> = {
  browser_away: () =>
    'Silas couldn’t start your browser on the PC, so nothing went in and the basket still waits. Open the browser on your PC, then ask again.',
  browser_paused: () =>
    'The Silas extension is paused, so nothing went in and the basket still waits. Press Resume reading on its page, then ask again.',
  acting_off: (host) =>
    `“Let Silas click and type on this site” is off for ${host.replace(/^www\./, '')} in the Silas extension: turning it on is your own press, at the PC. The lines wait for your next ask.`,
  'not-linked': () => STOP_TEXT['not-linked'],
  'needs-sign-in': () =>
    'Amazon wants you to sign in or prove you’re a person: do that in your browser at the PC. Silas doesn’t try again by itself; the rest waits for your next ask.',
  'sign-in': () =>
    'Amazon wants you to sign in or prove you’re a person: do that in your browser at the PC. Silas doesn’t try again by itself; the rest waits for your next ask.',
}

/** Ends that kept every line out of every cart: nothing was pressed. */
const NOTHING_WENT: ReadonlySet<FillEnd> = new Set([
  'browser_away',
  'browser_paused',
  'acting_off',
  'not-linked',
])

/**
 * The fill's one message (#1332): each cart as read back at Amazon's prices with its subtotal and
 * link (a cart not read says so, with its link), what isn't in it and why, why it stopped, and
 * that nothing was ordered.
 */
export function reportText(r: FillReport): string {
  if (r.ended !== null && NOTHING_WENT.has(r.ended)) {
    return `**Amazon:** ${ENDED[r.ended]?.(r.host) ?? ''}`.trim()
  }
  const whole = r.missing.length === 0 && r.ended === null
  const out = [
    `**Amazon:** Filled ${cartsWords(r.stores)}${whole ? '' : ', but not everything went in'}.`,
  ]
  for (const store of r.stores) {
    const read = r.carts.find((c) => (c.store?.brand ?? null) === (store?.brand ?? null))
    out.push(
      read === undefined
        ? `Your ${nameOf(store)} cart wasn’t read: ${cartLink(r.host, store)}`
        : `In your ${nameOf(store)} cart: ${cartSum(read)}. ${read.link}`,
    )
    const gone = r.lines.flatMap((l) => {
      if ((l.store?.brand ?? null) !== (store?.brand ?? null)) return []
      const m = r.missing.find((x) => x.asin === l.asin)
      return m === undefined ? [] : [`${l.name} (${missingWords(m, l.quantity)})`]
    })
    if (gone.length > 0) out.push(`Not in it: ${gone.join(', ')}. It waits in the basket.`)
  }
  if (r.ended !== null) {
    out.push(ENDED[r.ended]?.(r.host) ?? `${STOP_TEXT[r.ended as ReadStop]} The rest waits.`)
  }
  out.push('Nothing was ordered: look the cart over on Amazon and buy there.')
  return out.join('\n')
}

/** A fill core stopped under (#1332): what went in, and that the rest waits. */
export function stoppedText(host: string, settled: readonly CartLine[]): string {
  const out = ['**Amazon:** The cart fill stopped when Silas restarted.']
  if (settled.length === 0) out.push('Nothing was found in a cart yet.')
  for (const store of storesOf(settled)) {
    const names = settled
      .filter((l) => (l.store?.brand ?? null) === (store?.brand ?? null))
      .map((l) => `${String(l.quantity)}x ${l.name}`)
    out.push(`In your ${nameOf(store)} cart: ${names.join(', ')}. ${cartLink(host, store)}`)
  }
  out.push('The rest waits in the basket for your next ask. Nothing was ordered.')
  return out.join('\n')
}

/**
 * Fills recorded as running that no running work of this core start holds: one another core start
 * made (core stopped under it, or before it began), or one of this start past its time limit and
 * a margin. Each is marked stopped and sends its report once, with what it put in: only the call
 * whose close changed the row sends it, so a state check and a confirm racing at a start can't
 * both. Answers how many it closed.
 */
export async function stopStale(ctx: PluginContext, start: string): Promise<number> {
  const now = ctx.now().getTime()
  const stale = (await runningFills(ctx)).filter(
    (r) => r.start !== start || now - Date.parse(r.startedAt) > FILL_MS + FILL_MARGIN_MS,
  )
  if (stale.length === 0) return 0
  const shop = await loadShop(ctx)
  let closed = 0
  for (const row of stale) {
    if (!(await endFill(ctx, row.id, 'stopped', 'stopped'))) continue
    closed += 1
    const settled = new Set(settledOf(row))
    const went = linesOf(row).flatMap((l): CartLine[] => {
      if (!settled.has(l.asin)) return []
      const name = shop.bought.get(l.asin)?.name ?? l.asin
      const store =
        l.brand === null ? null : { brand: l.brand, name: localMarketName(shop.host, l.brand) }
      return [{ asin: l.asin, name, quantity: l.quantity, store }]
    })
    // The owner was told "Filling…": they hear how far it got, once.
    await ctx.alerts
      .raise(cartFilled, String(row.id), { text: stoppedText(shop.host, went) })
      .catch(() => 'failed')
    ctx.log.info({ fill: row.id, settled: settled.size }, 'fill found stopped')
  }
  return closed
}

/** What the handed-over work needs from the portal. */
export interface FillDeps {
  writeSkeleton: WriteSkeleton
  /** After a write to the basket: its events, so the body redraws. */
  written: (ctx: PluginContext) => Promise<void>
  /** This core start's token: the rows its fills make carry it. */
  start: string
}

/**
 * The handed-over work (#1332): closes a fill core stopped under, makes its own row (and ends
 * quietly, its lines still waiting, when another fill got there first or nothing waits any
 * more), wakes the browser when it is away, reads the link again, fills the lines that still wait
 * store by store and reads each cart back, settles the lines as each store ends, re-opens a sent
 * line a cart read doesn't hold, and sends the one report. Never throws: anything unexpected ends
 * the fill with its code and still reports.
 */
export async function runFill(ctx: PluginContext, ask: FillAsk, deps: FillDeps): Promise<void> {
  await stopStale(ctx, deps.start)
  const shop = await loadShop(ctx)
  const lines = await linesNow(ctx, shop, ask.lines)
  // A fill a moment before put all of it in: nothing to do, and nothing to say.
  if (lines.length === 0) {
    ctx.log.info({ why: 'nothing-waits' }, 'fill not started')
    return
  }
  const id = await claimFill(ctx, ask, deps.start)
  if (id === null) {
    ctx.log.info({ why: 'fill-running' }, 'fill not started')
    return
  }
  const report: FillReport = {
    host: shop.host,
    stores: [],
    lines: [],
    carts: [],
    missing: [],
    ended: null,
  }
  const ended = (code: FillEnd) => {
    report.ended = code
  }
  try {
    let link = await linkState(ctx)
    if (link.linked && link.away) {
      const woke = await ctx.browser.wake({ signal: ctx.signal }).catch(() => false)
      link = await linkState(ctx)
      if (!woke || link.away) ended('browser_away')
    }
    report.lines = lines
    report.stores = storesOf(lines)
    if (report.ended !== null) {
      // The browser didn't start: nothing was tried.
    } else if (!link.linked) ended('not-linked')
    else if (link.paused) ended('browser_paused')
    else if (!link.acting.includes(shop.host)) {
      // The owner's switch is off (or went off): its page waits for them at the PC.
      await ctx.browser.open(shop.host).catch(() => 'failed')
      ended('acting_off')
    } else if (lines.length > 0) {
      const settle = async (done: Compared) => {
        const stamp = ctx.now().toISOString()
        const writes: BatchItem<'sqlite'>[] = []
        if (done.sent.length > 0) {
          writes.push(
            ctx.db
              .update(basket)
              .set({ state: 'sent', sentAt: stamp, updatedAt: stamp })
              .where(and(inArray(basket.asin, done.sent), ne(basket.state, 'sent'))),
          )
        }
        // A line the cart holds fewer of waits for the rest only, so the next ask doesn't double it.
        for (const [asin, left] of done.fewer) {
          writes.push(
            ctx.db
              .update(basket)
              .set({ quantity: left, updatedAt: stamp })
              .where(and(eq(basket.asin, asin), ne(basket.state, 'sent'))),
          )
        }
        if (writes.length === 0) return
        await ctx.db.batch(writes as Batch)
        if (done.sent.length > 0) await addSettled(ctx, id, done.sent)
        await deps.written(ctx)
      }
      const out = await fillCarts(ctx, shop, lines, {
        drawn: link.drawn.includes(shop.host),
        writeSkeleton: deps.writeSkeleton,
        settle,
      })
      report.carts = out.carts
      report.missing = out.missing
      if (out.filled.ended !== null) ended(out.filled.ended)
      if (
        (await reopenSent(
          ctx,
          shop,
          out.carts.map((c) => ({ ...c, state: 'items' })),
        )) > 0
      ) {
        await deps.written(ctx)
      }
    }
  } catch (err) {
    ctx.log.warn({ fill: id, err: err instanceof Error ? err.name : 'unknown' }, 'fill failed')
    ended(ctx.signal.aborted ? 'timeout' : 'failed')
  }
  await endFill(ctx, id, 'done', report.ended)
  await deps.written(ctx)
  ctx.log.info(
    {
      fill: id,
      lines: report.lines.length,
      carts: report.carts.length,
      missing: report.missing.length,
      ended: report.ended,
    },
    'fill ended',
  )
  // Sent for every way of asking, the body's Confirm too: a fill takes minutes, and the owner may
  // have left the PC by its end (ADR-0079).
  await ctx.alerts.raise(cartFilled, String(id), { text: reportText(report) }).catch(() => 'failed')
}
