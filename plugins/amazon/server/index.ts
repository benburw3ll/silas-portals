// Amazon on the server: the orders and their lines, what is arriving, the products the owner
// usually buys, and the basket that becomes Amazon's add-to-cart link. Everything comes from ctx:
// ctx.now(), ctx.dayOf(), ctx.emit(), ctx.db, ctx.secrets, ctx.blobs and ctx.browser. Core never
// signs in to Amazon or holds its session: the owner's own browser fetches the pages that arrive
// whole, when the owner linked it (ADR-0051), and reads the orders list after drawing it once the
// owner turned that on for the store's site (ADR-0052, order-read.ts); Amazon's export is the
// history and the correction. It never buys: the owner confirms the cart on Amazon's own page.
import { randomUUID } from 'node:crypto'
import {
  ActionError,
  defineCommand,
  defineJob,
  definePlugin,
  implement,
  isImageBlobType,
  needsSetup,
  NotSetUpError,
  READY,
  type CommandReply,
  type PluginContext,
  type PortalStatus,
} from '@silas/sdk'
import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gte,
  inArray,
  lt,
  max,
  ne,
  min,
  sql,
  sum,
} from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import type { z } from 'zod'
import {
  arriving,
  Asin,
  orderList,
  picture,
  basket,
  basketAdd,
  basketChanged,
  basketClear,
  basketConfirm,
  checkoutBuy,
  checkoutCancel,
  checkoutEdit,
  checkoutUsual,
  checkoutUsualView,
  basketSet,
  cart as cartAction,
  delivered,
  imported,
  importOrders,
  order as orderAction,
  ordered,
  orders,
  overview,
  priceMoved,
  prices,
  product,
  refresh,
  shop as shopAction,
  updated,
  usual,
  wishDrop,
  wishes,
  wishPick,
  type AmazonCart,
  type Basket,
  type BasketLine,
  type InCart,
  type Missing,
  type OrderLine,
  type Usual,
  type Wish,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import {
  amazonHost,
  CART_LIMIT,
  cartUrl,
  currencyOf,
  localCartUrl,
  localLinks,
  mainCartUrl,
  productUrl,
  type LocalLinks,
} from './cart.ts'
import { readCarts, type CartsRead, type WhichCarts } from './carts.ts'
import {
  buyNow,
  cancelCheckout,
  checkoutReady,
  currentCheckout,
  editOnAmazon,
  readyMessage,
  setUsual,
  startCheckout,
  usualView,
} from './checkout.ts'
import { parseOrderCsv, type ParseResult } from './csv.ts'
import { amazonGlance } from './glance.ts'
import { HINT_WORDS } from './hint-words.ts'
import { historyView, readHistory, type HistoryView } from './history.ts'
import { lineWrites } from './lines.ts'
import {
  cartFilled,
  cartSum,
  FILL_MS,
  fillingText,
  missingWords,
  runFill,
  runningFills,
  stopStale,
  type FillAsk,
  storesOf,
} from './fill.ts'
import { fillCarts, localInCart, type Compared, type FilledCart } from './local-cart.ts'
import { bestUsual, productTerms, rankUsual, type Product } from './match.ts'
import {
  arrivingCount,
  arrivingOn,
  deliveredOn,
  exportOrderWrites,
  listArriving,
  listOrders,
  listUnread,
  orderById,
  standingOf,
  statusNow,
  type Standing,
} from './orders.ts'
import { readOrders, type OrdersRead } from './order-read.ts'
import { minorDigits } from './pages.ts'
import { priceChanges, readPrices, risesOn } from './prices.ts'
import type { FetchPicture } from './pictures.ts'
import { readProducts } from './product-page.ts'
import { linkState, sourceView, STOP_TEXT, type SourceView } from './reading.ts'
import { basket as basketRows, lines, orders as orderRows, wishes as wishRows } from './schema.ts'
import {
  aggregate,
  loadShop,
  moneyText,
  mostBought,
  notCancelled,
  plural,
  price,
  toUsual,
  type Shop,
} from './shop.ts'
import { clearStaleSent, reopenSent, type CartHeld } from './sent.ts'
import { settleOrders, type Settled } from './settle.ts'
import { writeSkeletonFile, type WriteSkeleton } from './skeleton.ts'
import { attentionOf, readAtOf } from './state.ts'
import {
  OPEN_WISHES,
  openWishes,
  pickedCandidate,
  pickedInfo,
  searchWish,
  toWish,
  waitingWhy,
  withPhotos,
} from './wishes.ts'

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]

/** The two ways in (ADR-0051): the words of the portal's status while it has nothing yet. */
export const SET_UP_STEP =
  "Follow the Amazon portal's Set-up: choose your store and connect your browser, or import Amazon's Your Orders export there."
/** What the actions that need orders say while the portal has none. */
export const IMPORT_STEP = "Import Amazon's Your Orders export in the Amazon portal."
/**
 * The one step for reading orders from Amazon's own pages (ADR-0052): the owner's switch in the
 * extension. Buy Again, search and prices work without it; orders then come from the export.
 */
export const DRAWN_STEP =
  'Turn on “Read pages after the browser draws them” for your store: the Amazon portal’s Set-up opens that switch, or import Amazon’s export.'

/**
 * The secrets the retired mail source left (ADR-0051 supersedes ADR-0047), by their short
 * names: the owner's Google OAuth client and the tokens that could read all of their mail.
 */
export const RETIRED_SECRETS = ['gmail-client', 'gmail-tokens'] as const

/** The most of one product in the basket, as the contract allows. */
const MAX_QUANTITY = 99
/** The most products the overview lists, and /amazon lists when the basket is empty. */
const OVERVIEW_TOP = 10
const COMMAND_TOP = 5
/** The most searches one ask runs; the rest wait for the owner's Refresh. */
const SEARCHES_PER_ASK = 3
/** The most basket lines /amazon spells out. */
const COMMAND_LINES = 10

// --- The basket -----------------------------------------------------------------------------

type BasketRow = typeof basketRows.$inferSelect

/** One basket row as the contract shows it, from the products bought or the row itself. */
const lineOf = (
  shop: Shop,
  r: BasketRow,
  everything: () => Map<string, Product>,
  picked: Map<string, { image: string | null; from: number }>,
): BasketLine => {
  // A line whose orders were all cancelled by a later import still shows, from every line; a
  // product picked from a search was never bought, and shows from its own row.
  const p = shop.bought.get(r.asin) ?? everything().get(r.asin)
  const base: Usual | Omit<BasketLine, 'quantity' | 'query' | 'price' | 'state' | 'why' | 'from'> =
    p === undefined
      ? {
          asin: r.asin,
          name: r.name,
          times: 0,
          units: 0,
          lastAt: null,
          lastPrice: null,
          url: productUrl(shop.host, r.asin),
          image: null,
          priceNow: null,
          lowest: null,
          store: null,
        }
      : toUsual(shop, p)
  const pick = picked.get(r.asin)
  return {
    ...base,
    image: base.image ?? pick?.image ?? null,
    quantity: r.quantity,
    query: r.query,
    price: price(r.priceMinor, r.currency) ?? base.lastPrice,
    state: r.state as BasketLine['state'],
    why: r.why as BasketLine['why'],
    from: r.why === 'picked' ? (pick?.from ?? null) : null,
  }
}

/** About what lines cost, in the first priced line's currency; null when none has a price. */
const estimateOf = (lines: readonly BasketLine[]) => {
  const priced = lines.filter((l) => l.price !== null)
  const currency = priced[0]?.price?.currency
  if (currency === undefined) return null
  const minor = priced
    .filter((l) => l.price?.currency === currency)
    .reduce((n, l) => n + (l.price?.minor ?? 0) * l.quantity, 0)
  return { minor, currency }
}

const basketView = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  const rows = await ctx.db
    .select()
    .from(basketRows)
    .orderBy(asc(basketRows.createdAt), asc(basketRows.asin))
  let all: Map<string, Product> | undefined
  const everything = () => (all ??= aggregate(shop.rows))
  const picked = rows.some((r) => r.why === 'picked')
    ? await pickedInfo(ctx)
    : new Map<string, { image: string | null; from: number }>()
  const out = rows.map((r) => lineOf(shop, r, everything, picked))
  // A confirmed line: in a cart on Amazon (sent), or its links handed over (linked, #1331).
  const confirmed = (state: string) => state === 'sent' || state === 'linked'
  const sent = out.filter((l) => confirmed(l.state))
  const sentAt = rows.reduce<string | null>(
    (at, r) =>
      confirmed(r.state) && r.sentAt !== null && (at === null || r.sentAt > at) ? r.sentAt : at,
    null,
  )
  // The links exist only once the owner confirmed: the confirm is the one gate (#1019). The add
  // page fills the main store's cart only; a local-market store's lines get its own (#1135). The
  // add link holds only linked lines, so opening it again never adds one a cart holds (#1331).
  const local = localLinks(shop.host, sent)
  return {
    lines: out,
    units: out.reduce((n, l) => n + l.quantity, 0),
    cartUrl: cartUrl(
      shop.host,
      sent.filter((l) => l.store === null && l.state === 'linked'),
    ),
    mainCartUrl: mainCartUrl(shop.host),
    ...(local.length === 0 ? {} : { localLinks: local }),
    estimate: estimateOf(out.filter((l) => l.state !== 'sent')),
    sentAt,
    ...(await currentCheckout(ctx).then((c) => (c === null ? {} : { checkout: c }))),
  }
}

/**
 * The write that puts a product in the basket, or adds to its amount up to 99. A line a confirm
 * already sent or linked (#1331) comes back to wait for the next confirm with the new amount and
 * reason: a second "x3" after a links-only confirm is 3, never 6.
 */
const basketPut = (
  ctx: PluginContext,
  line: {
    asin: string
    name: string
    quantity: number
    query: string | null
    state: 'added' | 'proposed'
    why: BasketLine['why']
    price: { minor: number; currency: string } | null
  },
) => {
  const at = ctx.now().toISOString()
  return ctx.db
    .insert(basketRows)
    .values({
      asin: line.asin,
      name: line.name,
      quantity: line.quantity,
      query: line.query,
      state: line.state,
      why: line.why,
      priceMinor: line.price?.minor ?? null,
      currency: line.price?.currency ?? null,
      createdAt: at,
      updatedAt: at,
    })
    .onConflictDoUpdate({
      target: basketRows.asin,
      set: {
        name: line.name,
        // A sent or linked line starts again from the new amount: the old one went to Amazon, or
        // its links to the owner, already.
        quantity: sql`case when ${basketRows.state} in ('sent', 'linked') then excluded.quantity else min(${MAX_QUANTITY}, ${basketRows.quantity} + excluded.quantity) end`,
        query: sql`coalesce(excluded.query, ${basketRows.query})`,
        state: sql`case when ${basketRows.state} in ('sent', 'linked') then excluded.state else ${basketRows.state} end`,
        why: sql`case when ${basketRows.state} in ('sent', 'linked') then excluded.why else ${basketRows.why} end`,
        priceMinor: sql`coalesce(excluded.price_minor, ${basketRows.priceMinor})`,
        currency: sql`coalesce(excluded.currency, ${basketRows.currency})`,
        sentAt: sql`case when ${basketRows.state} in ('sent', 'linked') then null else ${basketRows.sentAt} end`,
        updatedAt: at,
      },
    })
}

/**
 * What the confirm says with acting off (#1135): the owner's switch in the extension, and where
 * the body opens it.
 */
export const howToAct = (host: string): string =>
  `To let Silas fill the cart next time, turn on “Let Silas click and type on this site” for ${host.replace(/^www\./, '')} in the Silas extension: the Checkout line in the Amazon portal’s Connection tab opens it.`

/** Why a confirm put nothing in a cart: the linked browser is closed, or the owner paused it. */
export const NOT_REACHED = {
  away: 'Silas can’t reach your browser (it’s closed, or the Silas extension is off), so nothing went to Amazon and the cart still waits.',
  paused: 'The Silas extension is paused, so nothing went to Amazon and the cart still waits.',
} as const

/** The one next step after each refusal of the confirm (#1333): said once, after its message. */
export const CONFIRM_NEXT = {
  away: 'Open the browser on your PC, then confirm again.',
  paused: 'Press Resume reading on the Silas extension’s page, then confirm again.',
  empty: 'Add things to the basket first, then confirm.',
  inCart: 'Open your cart on Amazon to look it over and buy there.',
  running: 'Wait for its message, then ask again.',
  actingOff: 'At the PC, turn it on on the Silas extension’s page for your store, then ask again.',
} as const

/**
 * Why a confirm with acting off sent nothing (#1334): the switch, that it is the owner's own press
 * at the PC, and that the lines wait; whether its page is open there now.
 */
export const actingOff = (host: string, opened: boolean): string =>
  `“Let Silas click and type on this site” is off for ${host.replace(/^www\./, '')} in the Silas extension, so nothing went to Amazon and the lines wait for your next ask. Turning it on is your own press, at the PC${opened ? ': its page is open there now' : ''}.`

/** A confirmed line as the texts weigh it. */
type ConfirmedLine = Pick<BasketLine, 'asin' | 'name' | 'quantity' | 'store'>

/**
 * What the carts hold when every line of the basket is in one already (#1331): each cart as read
 * now, at Amazon's prices, with its link; else, the browser not answering, the lines Silas put in
 * each, with that cart's link. Nothing was ordered.
 */
export function inCartsText(
  host: string,
  sent: readonly ConfirmedLine[],
  carts: readonly AmazonCart[],
): string {
  const groups = new Map<string, { name: string; link: string; lines: ConfirmedLine[] }>()
  for (const l of sent) {
    const key = l.store?.brand ?? ''
    let g = groups.get(key)
    if (g === undefined) {
      g = {
        name: l.store?.name ?? 'Amazon',
        link: l.store === null ? mainCartUrl(host) : localCartUrl(host, l.store.brand),
        lines: [],
      }
      groups.set(key, g)
    }
    g.lines.push(l)
  }
  const out = ['Everything in the basket is in your carts on Amazon already; nothing was ordered.']
  for (const [brand, g] of groups) {
    const read = carts.find((c) => (c.store?.brand ?? '') === brand && c.state !== 'unknown')
    const what =
      read === undefined
        ? g.lines.map((l) => `${String(l.quantity)}x ${l.name}`).join(', ')
        : read.state === 'empty'
          ? 'empty now'
          : cartSum(read)
    out.push(`Your ${g.name} cart: ${what}. ${g.link}`)
  }
  return out.join('\n')
}

/**
 * The confirm with every line in a cart already (#1331): the carts the lines are in are read
 * once, through the browser where it answers, and a sent line a cart no longer holds is re-opened
 * (the re-open rule). Answers what they hold, and how many lines were re-opened.
 */
const allInCart = async (
  ctx: PluginContext,
  shop: Shop,
  view: Basket,
  deps: { writeSkeleton: WriteSkeleton },
): Promise<{ text: string; reopened: number }> => {
  const sent = view.lines.filter((l) => l.state === 'sent')
  const main = sent.some((l) => l.store === null)
  const local = sent.some((l) => l.store !== null)
  const which = main && local ? 'all' : main ? 'main' : 'local'
  const read = await readCarts(ctx, shop, which, deps)
  const reopened = await reopenSent(ctx, shop, read.carts)
  if (reopened > 0) await basketWritten(ctx, shop)
  return { text: inCartsText(shop.host, sent, read.carts), reopened }
}

/** The lines still waiting for a confirm: not in a cart, at most CART_LIMIT. */
const waitingOf = (view: Basket): BasketLine[] =>
  view.lines.filter((l) => l.state !== 'sent').slice(0, CART_LIMIT)

/** What the confirm is given besides the shop: the skeleton's writer, and the fill's hand-over. */
export interface ConfirmDeps {
  writeSkeleton: WriteSkeleton
  /** This core start's token: a running fill it made still runs (#1332). */
  start: string
  /** Hands a fill to core, to run once the confirm has answered (ctx.after); writes nothing. */
  handOver: (ctx: PluginContext, ask: FillAsk) => void
}

/**
 * The one gate (#1019): the lines not in a cart yet (at most CART_LIMIT). With no browser linked,
 * they are handed over as links (`linked`, #1331: the next confirm takes them again): Amazon's
 * add-to-cart link for the main store's lines and, for a local-market store's lines, which the
 * add page can't reach, that store's own links (#1135). Nothing is bought: each link opens
 * Amazon's own page, where the owner presses Add to cart. With acting on, the fill runs after the
 * call (#1332): the confirm records it, hands it to core and answers at once; the fill puts every
 * store's lines in its cart, reads each back and reports on Telegram when it ends, never going on
 * to a checkout. Only `checkout` (the owner's "take it to checkout") runs inside the call as
 * ADR-0054 built it: the main lines through the add page to the checkout review held for Buy now
 * (or, when a fill already put them in the main cart, the cart straight to checkout), then the
 * local-market lines into their carts, read back. An empty basket is `nothing_to_confirm`; one
 * whose every line is in a cart is `all_in_cart`, with what the carts hold; a fill running is
 * `fill_running`.
 */
const confirmBasket = async (
  ctx: PluginContext,
  shop: Shop,
  via: 'widget' | 'silas' | 'telegram',
  deps: ConfirmDeps,
  opts: { checkout?: boolean } = {},
) => {
  const toCheckout = opts.checkout === true
  // A fill core stopped under reports first; then one fill at a time for the home (#1332).
  await stopStale(ctx, deps.start)
  if ((await runningFills(ctx)).length > 0) {
    ctx.log.info({ why: 'fill-running' }, 'cart not confirmed')
    throw new ActionError(
      'fill_running',
      'Silas is filling your Amazon cart right now, and fills one at a time.',
      409,
      CONFIRM_NEXT.running,
    )
  }
  const before = await basketView(ctx, shop)
  if (before.lines.length === 0) {
    throw new ActionError(
      'nothing_to_confirm',
      'The basket is empty: nothing waits for a confirm.',
      409,
      CONFIRM_NEXT.empty,
    )
  }
  let waiting = waitingOf(before)
  // "Take it to checkout" when a fill put the main lines in the main cart: no add, only the cart.
  const inMain = before.lines.filter((l) => l.state === 'sent' && l.store === null)
  const cartOnly = toCheckout && inMain.length > 0 && !waiting.some((l) => l.store === null)
  if (waiting.length === 0 && !cartOnly) {
    const held = await allInCart(ctx, shop, before, deps)
    if (held.reopened === 0) {
      ctx.log.info({ lines: before.lines.length }, 'cart all in carts')
      throw new ActionError('all_in_cart', held.text, 409, CONFIRM_NEXT.inCart)
    }
    // A cart no longer holds some: those go again.
    waiting = waitingOf(await basketView(ctx, shop))
  }
  const main = waiting.filter((l) => l.store === null)
  const locals = waiting.flatMap((l) => (l.store === null ? [] : [{ ...l, store: l.store }]))
  const link = cartUrl(shop.host, main)
  const local = localLinks(shop.host, waiting)
  const browser = await linkState(ctx)
  const at = ctx.now().toISOString()
  const units = waiting.reduce((n, l) => n + l.quantity, 0)
  const estimate = estimateOf(waiting)
  const refuse = (why: string, err: ActionError): never => {
    ctx.log.info({ why, lines: waiting.length }, 'cart not confirmed')
    throw err
  }
  // Closed (#1334): a fill starts the browser itself, so only the in-call checkout can't go.
  const away = browser.linked && browser.away
  if (away && toCheckout) {
    refuse('away', new ActionError('browser_away', NOT_REACHED.away, 503, CONFIRM_NEXT.away))
  }
  // Paused: the owner's own switch in the browser; nothing is marked, so the next confirm sends.
  if (browser.linked && !away && browser.paused) {
    refuse(
      'paused',
      new ActionError('browser_paused', NOT_REACHED.paused, 503, CONFIRM_NEXT.paused),
    )
  }
  const acting = browser.acting.includes(shop.host)
  /** Marks lines `state` as of this confirm. */
  const mark = async (asins: readonly string[], state: 'linked' | 'sent') => {
    if (asins.length === 0) return
    await ctx.db
      .update(basketRows)
      .set({ state, sentAt: at, updatedAt: ctx.now().toISOString() })
      .where(inArray(basketRows.asin, [...asins]))
  }
  if (!browser.linked) {
    // No browser: only links, and no cart is known to hold the lines, so the next confirm
    // takes them again (#1331).
    ctx.log.info({ why: 'not-linked' }, 'checkout not started')
    await mark(
      waiting.map((l) => l.asin),
      'linked',
    )
    ctx.log.info({ lines: waiting.length }, 'cart confirmed')
    await basketWritten(ctx, shop)
    return {
      cartUrl: link,
      localLinks: local,
      lines: waiting.map((l) => ({ ...l, state: 'linked' as const })),
      units,
      estimate,
      acting,
      howToAct: howToAct(shop.host),
    }
  }
  if (!away && !acting) {
    // The switch is the owner's own press at the PC (ADR-0054): its page opens there and waits for
    // them, and nothing is marked, so the next ask sends the same lines (#1334).
    const opened = await ctx.browser.open(shop.host).catch(() => 'failed' as const)
    refuse(
      'acting-off',
      new ActionError(
        'acting_off',
        actingOff(shop.host, opened === 'sent'),
        409,
        CONFIRM_NEXT.actingOff,
      ),
    )
  }
  if (!toCheckout) {
    // The fill outlasts the call (#1332): handed to core and answered at once, with nothing
    // written here, so a call that fails after this leaves nothing behind. The work makes the
    // fill's row itself. With the browser closed, its first step starts it (#1334).
    deps.handOver(ctx, {
      via,
      lines: waiting.map((l) => ({
        asin: l.asin,
        quantity: l.quantity,
        brand: l.store?.brand ?? null,
      })),
    })
    ctx.log.info({ lines: waiting.length, away }, 'fill handed over')
    return {
      cartUrl: null,
      localLinks: [],
      lines: waiting,
      units,
      estimate,
      acting,
      note: fillingText(storesOf(waiting)),
    }
  }
  ctx.log.info({ lines: waiting.length }, 'cart confirmed')
  // The owner asked to go to checkout (ADR-0054): Silas fills the main cart and takes it to the
  // checkout review; the owner then presses Buy now, Edit or Cancel. A main line is sent only once
  // the act reached the cart with it; refused before anything opened, its link is the owner's.
  const started = cartOnly
    ? await startCheckout(ctx, {
        host: shop.host,
        addUrl: null,
        units: inMain.reduce((n, l) => n + l.quantity, 0),
        estimate: estimateOf(inMain),
        currency: currencyOf(shop.host),
      })
    : link === null
      ? null
      : await startCheckout(ctx, {
          host: shop.host,
          addUrl: link,
          units: main.reduce((n, l) => n + l.quantity, 0),
          estimate: estimateOf(main),
          currency: currencyOf(shop.host),
        })
  const checkout = started?.view ?? null
  const sentMain = started?.reached === true ? main : []
  await mark(
    sentMain.map((l) => l.asin),
    'sent',
  )
  const linked = new Set(started === null ? main.map((l) => l.asin) : [])
  await mark([...linked], 'linked')
  if (main.length > 0 || started !== null) await basketWritten(ctx, shop)
  // The Telegram message with the same buttons answers a confirm from the chat, never the body's.
  if (checkout !== null && via !== 'widget') {
    await ctx.alerts.raise(checkoutReady, String(checkout.id), readyMessage(checkout))
  }
  if (checkout !== null) await emitUpdated(ctx)
  // Then the local-market lines, into their stores' own carts: never a checkout (#1134), each
  // store's cart read back and its lines settled as it ends (#1136).
  const sent = new Set(sentMain.map((l) => l.asin))
  const settle = async (done: Compared) => {
    const stamp = ctx.now().toISOString()
    const writes: BatchItem<'sqlite'>[] = []
    for (const a of done.sent) sent.add(a)
    if (done.sent.length > 0) {
      writes.push(
        ctx.db
          .update(basketRows)
          .set({ state: 'sent', sentAt: stamp, updatedAt: stamp })
          .where(inArray(basketRows.asin, done.sent)),
      )
    }
    // A line the cart holds fewer of waits for the rest only, so the next confirm doesn't double it.
    for (const [asin, left] of done.fewer) {
      writes.push(
        ctx.db
          .update(basketRows)
          .set({ quantity: left, updatedAt: stamp })
          .where(and(eq(basketRows.asin, asin), ne(basketRows.state, 'sent'))),
      )
    }
    if (writes.length > 0) {
      await ctx.db.batch(writes as Batch)
      await basketWritten(ctx, shop)
    }
  }
  const filled =
    locals.length > 0
      ? await fillCarts(ctx, shop, locals, {
          drawn: browser.drawn.includes(shop.host),
          writeSkeleton: deps.writeSkeleton,
          settle,
        })
      : null
  if (filled !== null) {
    // A sent line from before that a cart read now doesn't hold goes again next time (#1331).
    await reopenSent(ctx, shop, heldOf(filled.carts))
    await basketWritten(ctx, shop)
  }
  const ended = filled?.filled.ended ?? null
  return {
    cartUrl: link,
    localLinks: local,
    lines: waiting.map((l) =>
      sent.has(l.asin)
        ? { ...l, state: 'sent' as const }
        : linked.has(l.asin)
          ? { ...l, state: 'linked' as const }
          : l,
    ),
    units,
    estimate,
    acting,
    ...(checkout === null ? {} : { checkout }),
    ...(filled === null ? {} : { inCart: localInCart(filled.carts), missing: filled.missing }),
    ...(ended === null ? {} : { note: STOP_TEXT[ended] }),
  }
}

/** The carts a fill read back, as the re-open rule weighs them: each one read. */
const heldOf = (carts: readonly FilledCart[]): CartHeld[] =>
  carts.map((c) => ({ store: c.store, state: 'items', lines: c.lines }))

/** amazon.cart and /amazon cart: the carts read, and a sent line one doesn't hold re-opened. */
const readCartsNow = async (
  ctx: PluginContext,
  which: WhichCarts,
  deps: { writeSkeleton: WriteSkeleton },
): Promise<CartsRead> => {
  const shop = await loadShop(ctx)
  const read = await readCarts(ctx, shop, which, deps)
  if ((await reopenSent(ctx, shop, read.carts)) > 0) await basketWritten(ctx, shop)
  return read
}

/** A local-market store's links in words (#1135): what the owner presses, and where. */
const localText = (groups: readonly LocalLinks[]): string[] =>
  groups.flatMap((g) => [
    `${g.store.name}: on each product's page, press Add to cart in its ${g.store.name} box.`,
    ...g.products.map((p) => `${String(p.quantity)}x ${p.name}: ${p.url}`),
    `Your ${g.store.name} cart: ${g.cartUrl}`,
  ])

/**
 * With acting on (#1134, #1136): each local-market store's cart as read back, in one line ("In
 * your Amazon Fresh cart: 3 items, $12.34 · 1 not added: Example Peas") with its link, then what
 * isn't in it with its product's page there for the owner's own press; a cart not read says so.
 */
const filledText = (
  groups: readonly LocalLinks[],
  inCart: readonly InCart[],
  missing: readonly Missing[],
): string[] =>
  groups.flatMap((g) => {
    const gone = g.products.flatMap((p) => {
      const m = missing.find((x) => x.asin === p.asin)
      return m === undefined ? [] : [{ p, words: missingWords(m, p.quantity) }]
    })
    const read = inCart.find((c) => c.store.brand === g.store.brand)
    const names = gone.map(({ p }) => p.name).join(', ')
    const tail = gone.length === 0 ? '' : ` · ${String(gone.length)} not added: ${names}`
    const head =
      read === undefined
        ? `Your ${g.store.name} cart: ${g.cartUrl}`
        : `In your ${g.store.name} cart: ${cartSum(read)}${tail}. ${read.link}`
    return [head, ...gone.map(({ p, words }) => `${p.name} (${words}): ${p.url}`)]
  })

/** What a confirm answered, as its texts read it. */
interface Sent {
  cartUrl: string | null
  localLinks: readonly LocalLinks[]
  units: number
  howToAct?: string | undefined
  checkout?: { line: string } | undefined
  inCart?: readonly InCart[] | undefined
  missing?: readonly Missing[] | undefined
  note?: string | undefined
}

/** The confirm's answer after its head: the links, or the carts as read back, and what's next. */
const confirmBody = (sent: Sent): string[] => [
  ...(sent.checkout === undefined && sent.cartUrl !== null
    ? [`Amazon's add page shows them: press Add to cart there. ${sent.cartUrl}`]
    : []),
  ...(sent.missing === undefined
    ? localText(sent.localLinks)
    : [
        ...filledText(sent.localLinks, sent.inCart ?? [], sent.missing),
        'Nothing was ordered: it waits in your cart on Amazon.',
      ]),
  ...(sent.note === undefined ? [] : [sent.note]),
  ...(sent.howToAct === undefined ? [] : [sent.howToAct]),
]

/**
 * /amazon confirm's answer (#1135): the checkout's line when Silas reached one, else the add
 * page's link and what the owner presses there; each local-market store's links, or with acting
 * on its cart as read back and what isn't in it (#1136), and that nothing was ordered; and, with
 * acting off, how to let Silas fill the cart. No link is said to add anything by itself.
 */
export function confirmText(sent: Sent): string {
  const head =
    sent.checkout === undefined
      ? `**Amazon:** Confirmed ${plural(sent.units, 'item', 'items')}.`
      : `**Amazon:** ${sent.checkout.line}`
  return [head, ...confirmBody(sent)].join('\n')
}

/**
 * What the owner's Run on a held confirm shows under its "✅ Confirm the cart" (#306): no Silas
 * reads that answer, so its links, the carts read back and how to let Silas fill the cart would
 * otherwise be lost. Plain text: the checkout's line when Silas reached one, then the same lines
 * as /amazon confirm.
 */
export const confirmTold = (sent: Sent): string =>
  [...(sent.checkout === undefined ? [] : [sent.checkout.line]), ...confirmBody(sent)].join('\n')

/** After a press in the body: the Telegram message, if one was sent, says what happened. */
const settled = async <V extends { id: number; line: string }>(
  ctx: PluginContext,
  view: V,
): Promise<V> => {
  await ctx.alerts.resolve(checkoutReady, String(view.id), { text: `**Amazon:** ${view.line}` })
  await emitUpdated(ctx)
  return view
}

// --- Events ---------------------------------------------------------------------------------

const counts = async (ctx: PluginContext) => {
  const [l] = await ctx.db
    .select({
      lines: count(),
      orders: countDistinct(lines.orderId),
      firstAt: min(lines.orderedAt),
      lastAt: max(lines.orderedAt),
      importedAt: max(lines.updatedAt),
    })
    .from(lines)
  const [b] = await ctx.db.select({ units: sum(basketRows.quantity) }).from(basketRows)
  return {
    lines: l?.lines ?? 0,
    orders: l?.orders ?? 0,
    firstAt: l?.firstAt ?? null,
    lastAt: l?.lastAt ?? null,
    importedAt: l?.importedAt ?? null,
    basketUnits: Number(b?.units ?? 0),
  }
}

const emitUpdated = async (ctx: PluginContext) => {
  const c = await counts(ctx)
  ctx.emit(updated, {
    orders: c.orders,
    lines: c.lines,
    basketUnits: c.basketUnits,
    at: ctx.now().toISOString(),
  })
  return c
}

/** After a basket write: its new view, amazon.basketChanged and amazon.updated. */
const basketWritten = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  const view = await basketView(ctx, shop)
  ctx.emit(basketChanged, {
    lines: view.lines.length,
    units: view.units,
    at: ctx.now().toISOString(),
  })
  await emitUpdated(ctx)
  return view
}

const clearBasket = async (ctx: PluginContext, shop: Shop): Promise<Basket> => {
  await ctx.db.delete(basketRows)
  return basketWritten(ctx, shop)
}

// --- Reads for the master and the status ----------------------------------------------------

const hasOrders = async (ctx: PluginContext): Promise<boolean> =>
  (
    await ctx.db
      .select({ one: sql<number>`1` })
      .from(lines)
      .limit(1)
  ).length > 0

/**
 * The portal master's daily line (ADR-0025): what was ordered that day, cancelled lines left out,
 * how many orders came, and how many things the owner buys cost more than they last paid (#1039).
 */
const dailyLine = async (day: string, ctx: PluginContext): Promise<string | null> => {
  const [r] = await ctx.db
    .select({ items: sum(lines.quantity), orders: countDistinct(lines.orderId) })
    .from(lines)
    .where(and(eq(lines.day, day), notCancelled))
  const n = Number(r?.items ?? 0)
  const m = r?.orders ?? 0
  const came = await deliveredOn(ctx, day)
  const rose = await risesOn(ctx, day)
  const parts = [
    ...(m === 0
      ? []
      : [`Ordered ${plural(n, 'item', 'items')} in ${plural(m, 'order', 'orders')}.`]),
    ...(came === 0 ? [] : [`${plural(came, 'order', 'orders')} delivered.`]),
    ...(rose === 0
      ? []
      : [`${plural(rose, 'thing you buy costs', 'things you buy cost')} more today.`]),
  ]
  return parts.length === 0 ? null : parts.join(' ')
}

/** LIKE's own characters, escaped with a backslash. */
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`)

const toOrderLine = (
  r: typeof lines.$inferSelect,
  o: typeof orderRows.$inferSelect | null,
  at: Standing,
): OrderLine => {
  // On the way only while it still is (orders.ts, #1090): the tools never say a stale "shipped",
  // by the order's status or by the word the reader left on its lines.
  const now = o === null ? null : statusNow(o, at)
  const stale = now === 'unknown' && (r.status === 'Ordered' || r.status === 'Shipped')
  return {
    orderId: r.orderId,
    orderedAt: r.orderedAt,
    day: r.day,
    asin: r.asin,
    name: r.name,
    quantity: r.quantity,
    unitPrice: price(r.unitPriceMinor, r.currency),
    status: stale ? null : r.status,
    orderStatus: now,
    expectedDay: o?.expectedDay ?? null,
    deliveredDay: o?.deliveredDay ?? null,
    image: r.image,
  }
}

// --- Shopping (#1019) -----------------------------------------------------------------------

/**
 * The product the owner's words mean among what they bought: an ASIN as it is, else the best
 * match (bestUsual). `full` is false for a match that holds only because a word begins a word of
 * its name ("salt" and salted rice cakes, #1132): never carted as the owner's usual.
 */
const matchWant = (
  shop: Shop,
  raw: string,
): { product: Product; query: string | null; full: boolean } | null => {
  const words = raw.trim()
  const asin = words.toUpperCase()
  const exact = Asin.safeParse(asin).success ? shop.bought.get(asin) : undefined
  if (exact !== undefined) return { product: exact, query: null, full: true }
  const best = words === '' ? null : bestUsual(words, shop.products)
  return best === null ? null : { ...best, query: words }
}

type ShopInput = z.output<typeof shopAction.input>['items']

/**
 * What the owner asked for, shopped: a thing bought before goes into the cart as proposed (your
 * usual); anything else becomes a wish and one search of the store, one at a time. Words that
 * only begin a word of something bought ("salt", #1132) are a thing never bought: a wish.
 */
const shopFor = async (
  ctx: PluginContext,
  items: ShopInput,
  via: 'widget' | 'silas' | 'telegram',
  fetchPicture: FetchPicture,
): Promise<{ carted: BasketLine[]; wishes: Wish[] }> => {
  const shop = await loadShop(ctx)
  const at = ctx.now().toISOString()
  const currency = shop.store === null ? null : currencyOf(shop.store)
  const carted: BasketLine[] = []
  const puts = new Map<string, Parameters<typeof basketPut>[1]>()
  const asked: (typeof wishRows.$inferInsert)[] = []
  for (const item of items) {
    const found = matchWant(shop, item.query)
    if (found?.full === true) {
      const usual = toUsual(shop, found.product)
      const query = found.query ?? item.query.trim()
      carted.push({
        ...usual,
        quantity: item.quantity,
        query,
        price: usual.lastPrice,
        state: 'proposed',
        why: 'usual',
        from: null,
      })
      const prev = puts.get(usual.asin)
      puts.set(usual.asin, {
        asin: usual.asin,
        name: usual.name,
        quantity: Math.min(MAX_QUANTITY, (prev?.quantity ?? 0) + item.quantity),
        query,
        state: 'proposed',
        why: 'usual',
        price: usual.lastPrice,
      })
      continue
    }
    const maxCurrency = currency ?? 'USD'
    asked.push({
      words: item.query.trim(),
      quantity: item.quantity,
      maxMinor:
        item.maxPrice === undefined
          ? null
          : Math.round(item.maxPrice * 10 ** minorDigits(maxCurrency)),
      currency: item.maxPrice === undefined ? null : maxCurrency,
      note: item.note ?? null,
      state: 'looking',
      candidates: '[]',
      askedVia: via,
      createdAt: at,
      updatedAt: at,
    })
  }
  if (puts.size > 0) {
    const writes: BatchItem<'sqlite'>[] = [...puts.values()].map((p) => basketPut(ctx, p))
    await ctx.db.batch(writes as Batch)
  }
  const ids: number[] = []
  for (const row of asked) {
    const [made] = await ctx.db.insert(wishRows).values(row).returning({ id: wishRows.id })
    if (made !== undefined) ids.push(made.id)
  }
  // What is saved is said at once, before any search can take its time or fail.
  if (puts.size > 0) await basketWritten(ctx, shop)
  else await emitUpdated(ctx)
  // One search per new wish, one after another at the browser's pace, at most SEARCHES_PER_ASK
  // of them: the rest wait, looking, for the owner's Refresh. A stop leaves a wish looking.
  for (const id of ids.slice(0, SEARCHES_PER_ASK)) {
    try {
      await searchWish(ctx, id, shop.store, fetchPicture)
    } catch (err) {
      if (ctx.signal.aborted) break
      ctx.log.warn({ wish: id, err: err instanceof Error ? err.name : 'unknown' }, 'search failed')
    }
  }
  if (ids.length > 0) await emitUpdated(ctx)
  ctx.log.info({ carted: puts.size, wishes: ids.length, via }, 'shopped')
  const rows =
    ids.length === 0
      ? []
      : await ctx.db
          .select()
          .from(wishRows)
          .where(inArray(wishRows.id, ids))
          .orderBy(asc(wishRows.id))
  const waiting = await waitingWhy(ctx, shop.store)
  return { carted, wishes: rows.map((r) => toWish(r, waiting, shop.store)) }
}

// --- Held writes in words (#1117): a product by its name and a wish by its words, never an id.

/** A product's name: the basket line's, else the newest order line's; null when unknown. */
const productName = async (ctx: PluginContext, asin: string): Promise<string | null> => {
  const [held] = await ctx.db
    .select({ name: basketRows.name })
    .from(basketRows)
    .where(eq(basketRows.asin, asin))
  if (held !== undefined) return held.name
  const [line] = await ctx.db
    .select({ name: lines.name })
    .from(lines)
    .where(eq(lines.asin, asin))
    .orderBy(desc(lines.orderedAt))
    .limit(1)
  return line?.name ?? null
}

/** What the owner asked for in a wish ("phone stand"); null when there is no such wish. */
const wishWords = async (ctx: PluginContext, id: number): Promise<string | null> => {
  const [row] = await ctx.db
    .select({ words: wishRows.words })
    .from(wishRows)
    .where(eq(wishRows.id, id))
  return row?.words ?? null
}

const basketSetWords = {
  describe: async ({ asin, quantity }: { asin: string; quantity: number }, ctx: PluginContext) => {
    const name = await productName(ctx, asin)
    if (name === null) return null
    return quantity === 0
      ? `Set ${name} to 0 in the basket, which takes it out`
      : `Set ${name} to ${String(quantity)} in the basket`
  },
}

const wishPickWords = {
  describe: async ({ id, asin }: { id: number; asin: string }, ctx: PluginContext) => {
    const picked = await pickedCandidate(ctx, id, asin).catch(() => null)
    return picked === null ? null : `Put ${picked.candidate.name} in the basket for ${picked.words}`
  },
}

const wishDropWords = {
  describe: async ({ id }: { id: number }, ctx: PluginContext) => {
    const words = await wishWords(ctx, id)
    return words === null ? null : `Drop the wish for ${words}`
  },
}

/** The candidate the owner picked goes into the cart as proposed, and its wish is carted. */
const pickWish = async (ctx: PluginContext, id: number, asin: string): Promise<Basket> => {
  const picked = await pickedCandidate(ctx, id, asin)
  const shop = await loadShop(ctx)
  const at = ctx.now().toISOString()
  const c = picked.candidate
  await ctx.db.batch([
    basketPut(ctx, {
      asin: c.asin,
      name: c.name,
      quantity: picked.quantity,
      query: picked.words,
      state: 'proposed',
      why: 'picked',
      price: price(c.priceMinor, c.currency),
    }),
    ctx.db.update(wishRows).set({ state: 'carted', updatedAt: at }).where(eq(wishRows.id, id)),
  ])
  ctx.log.info({ wish: id }, 'wish picked')
  return basketWritten(ctx, shop)
}

// --- /amazon --------------------------------------------------------------------------------

const DAY_MS = 86_400_000

/** "Example Oat Drink 1 L and 2 more": an order's first product and how many others. */
const orderText = (items: readonly { name: string }[]): string => {
  const [head, ...rest] = items
  if (head === undefined) return 'An order'
  return rest.length === 0 ? head.name : `${head.name} and ${String(rest.length)} more`
}

/** What arrives today and tomorrow, one line each, for /amazon's opening. */
const arrivingLines = async (ctx: PluginContext): Promise<string[]> => {
  const today = ctx.dayOf()
  const tomorrow = ctx.dayOf(new Date(ctx.now().getTime() + DAY_MS))
  const open = await listArriving(ctx, false, amazonHost([]))
  const out: string[] = []
  for (const [day, word] of [
    [today, 'Arriving today'],
    [tomorrow, 'Arriving tomorrow'],
  ] as const) {
    const due = open.filter((o) => o.expectedDay === day)
    if (due.length > 0) out.push(`${word}: ${due.map((o) => orderText(o.items)).join('; ')}.`)
  }
  return out
}

const WHY_WORDS: Record<BasketLine['why'], string> = {
  owner: '',
  usual: ' (your usual)',
  picked: ' (picked)',
}

/** "$12.99 · ★4.6": a candidate's price and stars, for Telegram. */
const candidateText = (c: Wish['candidates'][number]): string =>
  [
    c.name,
    c.price === null ? null : moneyText(c.price),
    c.rating === null ? null : `★${String(c.rating)}`,
  ]
    .filter((p): p is string => p !== null)
    .join(' · ')

/** The most candidates /amazon shows a wish with, each with a Pick button. */
const COMMAND_PICKS = 3

/** /amazon: what arrives, the cart and its confirm, and what Silas is shopping for. */
const cartReply = async (ctx: PluginContext, lead: string): Promise<CommandReply> => {
  const shop = await loadShop(ctx)
  const coming = await arrivingLines(ctx)
  const view = await basketView(ctx, shop)
  const open = await openWishes(ctx, shop.store)
  const head = ['**Amazon:**', ...coming, lead].filter((p) => p !== '').join(' ')
  if (shop.rows.length === 0 && view.lines.length === 0 && open.length === 0) {
    return { text: `${head} ${SET_UP_STEP}` }
  }
  const text: string[] = [head]
  const buttons: CommandReply['buttons'] = []
  const waiting = view.lines.filter((l) => l.state !== 'sent')
  const sent = view.lines.filter((l) => l.state === 'sent')
  const linked = view.lines.filter((l) => l.state === 'linked')
  if (waiting.length > 0) {
    const shown = waiting.slice(0, COMMAND_LINES)
    const more = waiting.length - shown.length
    const about = view.estimate === null ? '' : `, about ${moneyText(view.estimate)}`
    text.push(
      `The cart waits for your confirm (${plural(
        waiting.reduce((n, l) => n + l.quantity, 0),
        'item',
        'items',
      )}${about}):`,
      ...shown.map((l) => `${String(l.quantity)}x ${l.name}${WHY_WORDS[l.why]}`),
      ...(more > 0 ? [`and ${plural(more, 'more product', 'more products')}.`] : []),
    )
    buttons.push([{ text: 'Confirm and open', command: '/amazon confirm' }])
  }
  // A sent line is in a cart on Amazon: the carts, never another press (#1134, #1331).
  if (sent.some((l) => l.store === null)) {
    text.push(`Sent: in your Amazon cart. ${mainCartUrl(shop.host)}`)
  }
  for (const g of localLinks(shop.host, sent)) {
    text.push(`In your ${g.store.name} cart: ${g.cartUrl}`)
  }
  // A linked line's links were handed over: they are the owner's to press, until the next confirm.
  const linkedMain = cartUrl(
    shop.host,
    linked.filter((l) => l.store === null),
  )
  if (linkedMain !== null) {
    text.push(`Links sent: Amazon's add page shows them; press Add to cart there. ${linkedMain}`)
  }
  text.push(...localText(localLinks(shop.host, linked)))
  for (const w of open) {
    if (w.state === 'looking') {
      text.push(`Looking for ${w.words}…${w.waiting === null ? '' : ` ${w.waiting}`}`)
    } else if (w.state === 'none') {
      const under = w.maxPrice === null ? '' : ` under ${moneyText(w.maxPrice)}`
      text.push(`Nothing${under} found for ${w.words}.`)
      buttons.push([
        { text: `Drop ${w.words}`.slice(0, 40), command: `/amazon drop ${String(w.id)}` },
      ])
    } else {
      const top = w.candidates.slice(0, COMMAND_PICKS)
      text.push(`For ${w.words}:`, ...top.map((c, i) => `${String(i + 1)}. ${candidateText(c)}`))
      buttons.push(
        top.map((c, i) => ({
          text: `Pick ${String(i + 1)}`,
          command: `/amazon pick ${String(w.id)} ${c.asin}`,
        })),
      )
    }
  }
  if (view.lines.length === 0 && open.length === 0) {
    const top = mostBought(shop.products).slice(0, COMMAND_TOP)
    text.push(
      `The cart is empty.${top.length > 0 ? ' You usually buy:' : ''}`,
      ...top.map((p) => `${p.name} (${plural(p.times, 'order', 'orders')})`),
    )
  }
  if (view.lines.length > 0) buttons.push([{ text: 'Empty the cart', command: '/amazon clear' }])
  return { text: text.join('\n'), ...(buttons.length > 0 ? { buttons } : {}) }
}

/** A cart's name in words: its local-market store's, or "Amazon" for the main one. */
const cartName = (c: AmazonCart): string => c.store?.name ?? 'Amazon'

/**
 * /amazon cart (#1133): each of the owner's carts on Amazon by name, one line per product with
 * its quantity and price, then its subtotal and its link; the note when one wasn't read.
 */
export function cartsText(read: CartsRead): string {
  if (read.carts.length === 0) return `**Amazon:** ${read.note ?? 'No cart was read.'}`
  const text: string[] = ['**Amazon:** Your carts on Amazon now:']
  for (const c of read.carts) {
    if (c.state !== 'items') {
      text.push(`${cartName(c)} cart: ${c.state === 'empty' ? 'empty' : 'not read'}. ${c.link}`)
      continue
    }
    const shown = c.lines.slice(0, COMMAND_LINES)
    const more = c.lines.length - shown.length
    text.push(
      `${cartName(c)} cart:`,
      ...shown.map(
        (l) =>
          `${String(l.quantity)}x ${l.name}${l.price === null ? '' : ` · ${moneyText(l.price)}`}${l.inStock ? '' : ' · out of stock'}`,
      ),
      ...(more > 0 ? [`and ${plural(more, 'more product', 'more products')}.`] : []),
      `${c.subtotal === null ? 'Subtotal not shown' : `Subtotal ${moneyText(c.subtotal)}`}: ${c.link}`,
    )
  }
  if (read.note !== null) text.push(read.note)
  return text.join('\n')
}

/** /amazon, /amazon cart, /amazon shop <things>, /amazon confirm, /amazon pick <id> <asin>, /amazon drop <id>, /amazon clear. */
const commandReply =
  (fetchPicture: FetchPicture, deps: ConfirmDeps) =>
  async (arg: string, ctx: PluginContext): Promise<CommandReply> => {
    const { writeSkeleton } = deps
    const [verb = '', ...rest] = arg.trim().split(/\s+/)
    switch (verb.toLowerCase()) {
      case 'cart':
      case 'carts':
        return { text: cartsText(await readCartsNow(ctx, 'all', { writeSkeleton })) }
      case 'shop': {
        const things = rest
          .join(' ')
          .split(',')
          .map((t) => t.trim().slice(0, 200))
          .filter((t) => t !== '')
          .slice(0, 20)
        if (things.length === 0) {
          return { text: '**Amazon:** Say what to shop for: /amazon shop oat drink, phone stand' }
        }
        const done = await shopFor(
          ctx,
          things.map((query) => ({ query, quantity: 1 })),
          'telegram',
          fetchPicture,
        )
        return cartReply(
          ctx,
          `In the cart: ${String(done.carted.length)}; shopping for ${String(done.wishes.length)}.`,
        )
      }
      case 'confirm': {
        try {
          // The same fill as amazon.basketConfirm's: ctx.after serves a command too (#1332).
          const sent = await confirmBasket(ctx, await loadShop(ctx), 'telegram', deps)
          return { text: confirmText(sent) }
        } catch (err) {
          // No Silas in between: the refusal's one next step follows its words (#1333).
          if (err instanceof ActionError) {
            return { text: [`**Amazon:** ${err.message}`, err.next ?? ''].join('\n').trim() }
          }
          throw err
        }
      }
      case 'pick': {
        const id = Number(rest[0])
        const asin = (rest[1] ?? '').toUpperCase()
        try {
          if (!Number.isInteger(id) || id < 1)
            throw new ActionError('unknown_wish', 'No such wish.', 404)
          await pickWish(ctx, id, asin)
          return await cartReply(ctx, 'Picked: it waits in the cart for your confirm.')
        } catch (err) {
          if (err instanceof ActionError) return { text: `**Amazon:** ${err.message}` }
          throw err
        }
      }
      case 'drop': {
        const id = Number(rest[0])
        if (Number.isInteger(id) && id > 0) {
          await ctx.db
            .update(wishRows)
            .set({ state: 'dropped', updatedAt: ctx.now().toISOString() })
            .where(and(eq(wishRows.id, id), inArray(wishRows.state, [...OPEN_WISHES])))
        }
        return cartReply(ctx, 'Dropped it.')
      }
      case 'clear':
        await clearBasket(ctx, await loadShop(ctx))
        return cartReply(ctx, 'Emptied the cart.')
      default:
        return cartReply(ctx, '')
    }
  }

// --- The retired mail source (ADR-0051) -----------------------------------------------------

/**
 * Deletes the secrets the retired mail source left (ADR-0047): the stored client and the tokens
 * that could read all of the owner's mail. Logs the names it deleted, never a value. With none
 * stored it does nothing, so running it again is harmless.
 */
export const forgetRetiredSecrets = async (ctx: PluginContext): Promise<string[]> => {
  const gone: string[] = []
  for (const name of RETIRED_SECRETS) {
    if (await ctx.secrets.delete(name)) gone.push(`${manifest.id}.${name}`)
  }
  if (gone.length > 0) ctx.log.info({ secrets: gone }, 'retired secrets deleted')
  return gone
}

/**
 * The portal's state (#206): ready once anything was imported or read through the browser;
 * until then it names both ways in, or what Amazon wants from the owner (a sign-in).
 */
const portalStatus = async (ctx: PluginContext): Promise<PortalStatus> => {
  if ((await hasOrders(ctx)) || (await readAtOf(ctx)) !== null) return READY
  const attention = await attentionOf(ctx)
  if (attention !== null) return needsSetup(attention)
  // A browser linked with the store allowed, but drawn reading off: the one step left for orders.
  const shop = await loadShop(ctx)
  const source = await sourceView(ctx, shop.store)
  if (source.linked && source.allowed && !source.drawn) return needsSetup(DRAWN_STEP)
  return needsSetup(SET_UP_STEP)
}

/**
 * What the overview and the body show of the browser link and the store, and how far back the
 * orders go once the walk back began (#1038).
 */
const sourceOf = async (
  ctx: PluginContext,
  shop: Shop,
): Promise<SourceView & { history?: HistoryView }> => {
  const [view, history] = await Promise.all([sourceView(ctx, shop.store), historyView(ctx)])
  return history === null ? view : { ...view, history }
}

export interface AmazonOptions {
  /** How product pictures are fetched from Amazon's picture host; the global fetch by default. */
  fetchPicture?: FetchPicture
  /** Where a changed page's skeleton goes; the home's log folder by default. */
  writeSkeleton?: WriteSkeleton
}

export function amazonPlugin(opts: AmazonOptions = {}) {
  const fetchPicture: FetchPicture = opts.fetchPicture ?? ((url, init) => fetch(url, init))
  const writeSkeleton = opts.writeSkeleton ?? writeSkeletonFile

  /**
   * One read of the orders (order-read.ts), then what the widget and the other portals hear:
   * amazon.updated when anything was written, and amazon.imported when lines were added or a
   * status moved, with the same payload as an import's.
   */
  const orderReadOnce = async (ctx: PluginContext): Promise<OrdersRead> => {
    const shop = await loadShop(ctx)
    const read = await readOrders(ctx, shop, { fetchPicture, writeSkeleton })
    // A sent cart line no order answered in 14 days goes, whether or not the orders were read.
    const cleared = await clearStaleSent(ctx)
    if (read.cartClosed > 0 || cleared > 0) await basketWritten(ctx, await loadShop(ctx))
    else if (read.written > 0) await emitUpdated(ctx)
    if (read.added > 0 || read.moved > 0) {
      const c = await counts(ctx)
      ctx.emit(imported, { added: read.added, orders: c.orders, at: ctx.now().toISOString() })
    }
    return read
  }
  /**
   * One read of the orders at a time (#1031): Refresh during the hourly job, or two Refreshes,
   * share the read that is running, so no order is written and no event sent twice.
   */
  let ordersReading: Promise<OrdersRead> | null = null
  const orderRead = (ctx: PluginContext): Promise<OrdersRead> => {
    ordersReading ??= orderReadOnce(ctx).finally(() => {
      ordersReading = null
    })
    return ordersReading
  }

  /** Refresh: every read, each at the browser's pace. */
  /**
   * The walk back (#1038) after a read of the first page: its orders are history, so one
   * amazon.imported says what it added, and never amazon.ordered or amazon.delivered.
   */
  const walkBack = async (ctx: PluginContext, walk: OrdersRead['walk']) => {
    const walked = await readHistory(ctx, await loadShop(ctx), walk, {
      fetchPicture,
      writeSkeleton,
    })
    if (walked.written > 0) await emitUpdated(ctx)
    if (walked.added > 0 || walked.moved > 0) {
      const c = await counts(ctx)
      ctx.emit(imported, { added: walked.added, orders: c.orders, at: ctx.now().toISOString() })
    }
    return walked
  }

  /**
   * After the walk, the held orders whose status isn't known are asked their own page (#1091),
   * only when the list was read and nothing stopped the walk. They are history: the body hears
   * of a change, and no order event is sent.
   */
  const settleHeld = async (
    ctx: PluginContext,
    walk: OrdersRead['walk'],
    walked: { why: string | null },
  ): Promise<Settled | null> => {
    if (walk === null || walked.why !== null) return null
    const done = await settleOrders(ctx, await loadShop(ctx))
    if (done.settled > 0) await emitUpdated(ctx)
    return done
  }

  const refreshOnce = async (ctx: PluginContext) => {
    let shop = await loadShop(ctx)
    const before = await sourceOf(ctx, shop)
    // Every read runs here, each at the browser's pace: the orders first (ADR-0052), then
    // the wishes still waiting for a search, then today's prices.
    let pages = 0
    let note: string | null = !before.linked
      ? STOP_TEXT['not-linked']
      : before.away
        ? STOP_TEXT.away
        : before.paused
          ? STOP_TEXT.paused
          : null
    // With drawn reading off, orders come from the export: the rest still reads.
    let orderNote: string | null = null
    if (note === null) {
      const read = await orderRead(ctx)
      pages += read.pages
      orderNote = read.why
      // A sign-in or a robot check stops everything: no other page goes to Amazon now.
      if (read.why === STOP_TEXT['sign-in']) note = read.why
      // What the orders added counts for the searches and today's prices.
      if (read.written > 0) shop = await loadShop(ctx)
      // The owner's press goes on with the walk back too (#1084), within one run's budget.
      if (note === null) {
        const walked = await walkBack(ctx, read.walk)
        pages += walked.lists + walked.details
        if (walked.why === STOP_TEXT['sign-in']) note = walked.why
        if (walked.written > 0) shop = await loadShop(ctx)
        const settled = await settleHeld(ctx, read.walk, walked)
        pages += settled?.asked ?? 0
        if (settled?.why === STOP_TEXT['sign-in']) note = settled.why
      }
    }
    if (note === null) {
      // The owner's press: the things still waiting for a search get it (#1019).
      for (const w of await openWishes(ctx, shop.store)) {
        if (w.state !== 'looking') continue
        const done = await searchWish(ctx, w.id, shop.store, fetchPicture)
        if (!done.searched) {
          note = done.why
          break
        }
        pages += 1
      }
    }
    if (note === null) {
      // Today's prices, when today's read hasn't happened yet or the orders just added products
      // (#1020, #1039); the body's Prices list hears of new ones.
      const read = await readPrices(ctx, shop, fetchPicture)
      pages += read.pages
      note = read.why
      if (read.pages > 0) await emitUpdated(ctx)
    }
    note ??= orderNote
    if (pages === 0) note ??= 'Nothing new to read now.'
    ctx.log.info({ pages }, 'refreshed')
    return { pages, source: await sourceOf(ctx, shop), note }
  }
  /** One Refresh at a time: a second caller while it runs gets the same answer (#1031). */
  let refreshing: ReturnType<typeof refreshOnce> | null = null
  const refreshShared = (ctx: PluginContext): ReturnType<typeof refreshOnce> => {
    refreshing ??= refreshOnce(ctx).finally(() => {
      refreshing = null
    })
    return refreshing
  }

  /**
   * The retired secrets are deleted once per start of core, at the portal's first state check:
   * core has no start hook for a portal without a service (ADR-0034), and the hub, the console
   * and `cli doctor` ask every portal's state as soon as they open. A failure is tried again at
   * the next check.
   */
  let forgotten: Promise<unknown> | null = null
  const forgetOnce = (ctx: PluginContext): Promise<unknown> => {
    forgotten ??= forgetRetiredSecrets(ctx).catch((err: unknown) => {
      forgotten = null
      ctx.log.warn({ err: err instanceof Error ? err.name : 'unknown' }, 'retired secrets kept')
    })
    return forgotten
  }

  /**
   * This core start (#1332): a token its fills' rows carry, so a fill still running from another
   * start is known as cut by a core stop. The portal's first state check after a start, or the
   * next confirm, marks it stopped and sends what it put in.
   */
  const start = randomUUID()
  const written = async (ctx: PluginContext) => {
    await basketWritten(ctx, await loadShop(ctx))
  }
  const handOver = (ctx: PluginContext, ask: FillAsk) => {
    ctx.after(
      async (later) => {
        await runFill(later, ask, { writeSkeleton, written, start })
      },
      { timeoutMs: FILL_MS },
    )
  }
  const confirmDeps: ConfirmDeps = { writeSkeleton, start, handOver }
  let staleChecked: Promise<unknown> | null = null
  const staleOnce = (ctx: PluginContext): Promise<unknown> => {
    staleChecked ??= stopStale(ctx, start).catch((err: unknown) => {
      staleChecked = null
      ctx.log.warn(
        { err: err instanceof Error ? err.name : 'unknown' },
        'stopped fills not checked',
      )
    })
    return staleChecked
  }

  return definePlugin({
    manifest,
    knows: { dailyLine },
    glance: amazonGlance(dailyLine),
    status: async (ctx) => {
      await forgetOnce(ctx)
      await staleOnce(ctx)
      return portalStatus(ctx)
    },
    // A message with one of the owner's product words ("broccoli") gets this portal's tools (#140),
    // and so do "shop" and "shopping": hints, which load nothing beside a named portal (#1388).
    terms: async (ctx) => [
      ...productTerms(
        (await loadShop(ctx)).products.map((p) => p.name),
        300,
      ),
      ...HINT_WORDS,
    ],
    actions: [
      implement(overview, async (_input, ctx) => {
        const shop = await loadShop(ctx)
        const c = await counts(ctx)
        return {
          orders: c.orders,
          lines: c.lines,
          firstAt: c.firstAt,
          lastAt: c.lastAt,
          importedAt: c.importedAt,
          top: mostBought(shop.products)
            .slice(0, OVERVIEW_TOP)
            .map((p) => toUsual(shop, p)),
          basket: await basketView(ctx, shop),
          arriving: await arrivingCount(ctx),
          arrivingToday: await arrivingOn(ctx, ctx.dayOf()),
          source: await sourceOf(ctx, shop),
          store: shop.store,
        }
      }),

      implement(orders, async ({ query, since, before, limit }, ctx) => {
        const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
        const where = and(
          ...words.map((w) => sql`${lines.name} LIKE ${`%${escapeLike(w)}%`} ESCAPE '\\'`),
          since === undefined ? undefined : gte(lines.day, since),
          before === undefined ? undefined : lt(lines.day, before),
        )
        const [total] = await ctx.db.select({ n: count() }).from(lines).where(where)
        const rows = await ctx.db
          .select({ line: lines, order: orderRows })
          .from(lines)
          .leftJoin(orderRows, eq(orderRows.orderId, lines.orderId))
          .where(where)
          .orderBy(desc(lines.orderedAt), asc(lines.orderId), asc(lines.asin))
          .limit(limit)
        const at = await standingOf(ctx)
        return {
          lines: rows.map((r) => toOrderLine(r.line, r.order, at)),
          total: total?.n ?? 0,
          // The orders in those days the reader could not read (#1034): a link each.
          unread: await listUnread(ctx, { since, before, limit }, (await loadShop(ctx)).host),
        }
      }),

      implement(arriving, async ({ today }, ctx) => ({
        orders: await listArriving(ctx, today, (await loadShop(ctx)).host),
      })),

      implement(orderAction, async ({ orderId }, ctx) => ({
        order: await orderById(ctx, orderId.trim(), (await loadShop(ctx)).host),
      })),

      implement(orderList, async (input, ctx) =>
        listOrders(ctx, input, (await loadShop(ctx)).host),
      ),

      implement(picture, async ({ id }, ctx) => {
        const blob = await ctx.blobs.get(id)
        if (blob === null || !isImageBlobType(blob.type)) {
          throw new ActionError('not_found', 'That picture is gone.', 404)
        }
        return { type: blob.type, data: Buffer.from(blob.data).toString('base64') }
      }),

      implement(refresh, (_input, ctx) => refreshShared(ctx)),

      implement(usual, async ({ query, limit }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(IMPORT_STEP)
        const words = query.trim()
        const found = words === '' ? [] : rankUsual(words, shop.products, limit)
        return { products: found.map((p) => toUsual(shop, p)) }
      }),

      implement(prices, async ({ limit }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(IMPORT_STEP)
        return priceChanges(ctx, shop, limit)
      }),

      implement(basket, async (_input, ctx) => basketView(ctx, await loadShop(ctx))),

      // The owner's own carts on Amazon, read from their pages (#1133): read only.
      implement(cartAction, async ({ which }, ctx) => readCartsNow(ctx, which, { writeSkeleton })),

      implement(basketAdd, async ({ items }, ctx) => {
        const shop = await loadShop(ctx)
        if (shop.rows.length === 0) throw new NotSetUpError(IMPORT_STEP)
        const matched: BasketLine[] = []
        const unmatched: string[] = []
        const closest: { query: string; name: string; asin: string }[] = []
        const adds = new Map<string, Parameters<typeof basketPut>[1]>()
        for (const want of items) {
          const found = matchWant(shop, want.query)
          if (found === null) {
            unmatched.push(want.query)
            continue
          }
          // Words that only begin a word of it (#1132): not carted; Silas can ask about it.
          if (!found.full) {
            unmatched.push(want.query)
            closest.push({ query: want.query, name: found.product.name, asin: found.product.asin })
            continue
          }
          const { product, query } = found
          const usual = toUsual(shop, product)
          matched.push({
            ...usual,
            quantity: want.quantity,
            query,
            price: usual.lastPrice,
            state: 'added',
            why: 'owner',
            from: null,
          })
          const prev = adds.get(product.asin)
          adds.set(product.asin, {
            asin: product.asin,
            name: product.name,
            quantity: Math.min(MAX_QUANTITY, (prev?.quantity ?? 0) + want.quantity),
            query: query ?? prev?.query ?? null,
            state: 'added',
            why: 'owner',
            price: usual.lastPrice,
          })
        }
        const near = closest.length === 0 ? {} : { closest }
        if (adds.size === 0)
          return { lines: matched, unmatched, ...near, basket: await basketView(ctx, shop) }
        // One upsert per product: a product already in the basket adds to its amount, up to 99,
        // and keeps the words it came from unless these are newer words.
        const writes: BatchItem<'sqlite'>[] = [...adds.values()].map((a) => basketPut(ctx, a))
        await ctx.db.batch(writes as Batch)
        return { lines: matched, unmatched, ...near, basket: await basketWritten(ctx, shop) }
      }),

      implement(
        basketSet,
        async ({ asin, quantity }, ctx) => {
          const shop = await loadShop(ctx)
          const [held] = await ctx.db
            .select({ asin: basketRows.asin })
            .from(basketRows)
            .where(eq(basketRows.asin, asin))
          const product = shop.bought.get(asin)
          if (held === undefined && product === undefined) {
            throw new ActionError(
              'unknown_product',
              `${asin} isn't in the basket or in any order imported so far.`,
              404,
            )
          }
          const at = ctx.now().toISOString()
          if (quantity === 0) {
            await ctx.db.delete(basketRows).where(eq(basketRows.asin, asin))
          } else if (held !== undefined) {
            // A line changed after its confirm waits for the next one.
            await ctx.db
              .update(basketRows)
              .set({
                quantity,
                state: sql`case when ${basketRows.state} = 'sent' then 'added' else ${basketRows.state} end`,
                sentAt: null,
                updatedAt: at,
              })
              .where(eq(basketRows.asin, asin))
          } else if (product !== undefined) {
            await ctx.db
              .insert(basketRows)
              .values({
                asin,
                name: product.name,
                quantity,
                query: null,
                priceMinor: product.lastPriceMinor,
                currency: product.currency,
                createdAt: at,
                updatedAt: at,
              })
              .onConflictDoUpdate({ target: basketRows.asin, set: { quantity, updatedAt: at } })
          }
          return basketWritten(ctx, shop)
        },
        basketSetWords,
      ),

      implement(basketClear, async (_input, ctx) => clearBasket(ctx, await loadShop(ctx))),

      // Answering Silas, the candidates' pictures go to the chat too (#1040); the body has its own.
      implement(shopAction, async ({ items, via }, ctx) => {
        const done = await shopFor(ctx, items, via, fetchPicture)
        return via === 'silas' ? withPhotos(ctx, done) : done
      }),

      implement(product, async ({ asins }, ctx) =>
        readProducts(ctx, (await loadShop(ctx)).store, asins),
      ),

      implement(wishes, async ({ via }, ctx) => {
        const open = { wishes: await openWishes(ctx, (await loadShop(ctx)).store) }
        return via === 'silas' ? withPhotos(ctx, open) : open
      }),

      implement(
        wishPick,
        async ({ id, asin }, ctx) => ({ basket: await pickWish(ctx, id, asin) }),
        wishPickWords,
      ),

      implement(
        wishDrop,
        async ({ id }, ctx) => {
          const at = ctx.now().toISOString()
          await ctx.db
            .update(wishRows)
            .set({ state: 'dropped', updatedAt: at })
            .where(and(eq(wishRows.id, id), inArray(wishRows.state, [...OPEN_WISHES])))
          await emitUpdated(ctx)
          return { wishes: await openWishes(ctx, (await loadShop(ctx)).store) }
        },
        wishDropWords,
      ),

      implement(
        basketConfirm,
        async (input, ctx) =>
          confirmBasket(ctx, await loadShop(ctx), input.via, confirmDeps, {
            checkout: input.checkout,
          }),
        // The owner's Run on a held confirm (#306) shows the links and what's next.
        { told: confirmTold },
      ),
      // The owner's own presses (ADR-0054): none is a tool, none is automatable.
      implement(checkoutBuy, async ({ id }, ctx) => settled(ctx, await buyNow(ctx, id))),
      implement(checkoutEdit, async ({ id }, ctx) => settled(ctx, await editOnAmazon(ctx, id))),
      implement(checkoutCancel, async ({ id }, ctx) => settled(ctx, await cancelCheckout(ctx, id))),
      implement(checkoutUsual, async (input, ctx) =>
        setUsual(ctx, currencyOf((await loadShop(ctx)).host), input),
      ),
      implement(checkoutUsualView, async (_input, ctx) =>
        usualView(ctx, currencyOf((await loadShop(ctx)).host)),
      ),

      implement(importOrders, async ({ csv }, ctx) => {
        let parsed: ParseResult
        try {
          parsed = parseOrderCsv(csv)
        } catch (err) {
          const message = err instanceof Error ? err.message : 'This is not an Amazon orders CSV.'
          throw new ActionError('bad_file', message, 400)
        }
        const at = ctx.now().toISOString()
        const { writes, added, stored, skipped } = await lineWrites(ctx, parsed.lines, 'export')
        // The whole file lands, or none of it: its lines and its orders together.
        const all = [...writes, ...exportOrderWrites(ctx, parsed.lines)]
        if (all.length > 0) await ctx.db.batch(all as Batch)
        const counted = { added, updated: stored - added, skipped: skipped + parsed.skipped }
        ctx.log.info(counted, 'orders imported')
        const c = await emitUpdated(ctx)
        ctx.emit(imported, { added, orders: c.orders, at })
        return { ...counted, orders: c.orders }
      }),
    ],
    events: [updated, imported, basketChanged, priceMoved, ordered, delivered],
    alerts: [checkoutReady, cartFilled],
    jobs: [
      defineJob({
        name: 'amazon.readOrders',
        description:
          "Reads the owner's Amazon orders list once a day, in the morning, through their browser, after the browser drew it, and an order's details page for each new order (at most five a read); then older list pages back through the years the owner chose (at most 8 list and 30 details pages a day), and the own page of up to five held orders whose status it does not know: nothing with the browser closed or drawn reading off for the store. Refresh reads the list at any other time.",
        // Once a day (the owner's word, 2026-11-22): an hourly read was too often. Before the
        // price read, so the day's new products get today's price in the same morning.
        schedule: '40 7 * * *',
        catchUp: true,
        run: async (ctx) => {
          const read = await orderRead(ctx)
          await settleHeld(ctx, read.walk, await walkBack(ctx, read.walk))
        },
      }),
      defineJob({
        name: 'amazon.readPrices',
        description:
          "Reads today's prices of what the owner buys from their Buy Again page, through their browser, once a day after the morning's orders read: at most six pages, going on through the list from where the day before stopped. Nothing with the browser closed or nothing bought yet; Refresh and an import read today's prices once more.",
        // Once a day (the owner's word, 2026-11-22), ten minutes after the orders read. A day with
        // nothing bought known yet stays unread (#1039), so the next morning tries again.
        schedule: '50 7 * * *',
        catchUp: true,
        run: async (ctx) => {
          const read = await readPrices(ctx, await loadShop(ctx), fetchPicture)
          if (read.pages > 0) await emitUpdated(ctx)
        },
      }),
    ],
    commands: [
      defineCommand({
        command: 'amazon',
        description:
          'What arrives, the Amazon cart and its confirm; "/amazon cart" reads your carts on Amazon; "/amazon shop oat drink, phone stand" shops for things.',
        // The confirm runs the checkout's act and the local-market acts, as amazon.basketConfirm.
        timeoutMs: basketConfirm.timeoutMs,
        run: commandReply(fetchPicture, confirmDeps),
      }),
    ],
    migrations: new URL('../migrations/', import.meta.url),
  })
}

export default amazonPlugin()
