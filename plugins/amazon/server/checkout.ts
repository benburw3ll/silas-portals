// The checkout (ADR-0054, #1048, #1049): after the owner's confirm, when the owner let Silas click
// and type on their store, one act in their browser opens Amazon's add-to-cart page, presses its
// own add confirm, opens the cart, presses "Proceed to checkout" and reads the review page; the
// extension holds that tab. The portal then checks the review page: the delivery address and the
// card's last four digits against the owner's usual ones (kept encrypted in ctx.secrets), the
// count of things against what the owner confirmed, and the total. The order then waits for the
// owner's own press: Buy now (the extension presses Amazon's Place your order once, for this
// checkout), Edit (the tab comes to the front on Amazon's checkout) or Cancel (the tab closes).
//
// Guards, besides core's and the extension's: Buy now only when the check passed, within the
// owner's ceilings per order and per day, once per checkout, and never from Silas (the action is
// not a tool). The portal never selects another address or card, and its act types nothing. A
// step that can't find its control stops the act with how far it got, and the tab is the
// owner's. Only the last four digits and a fingerprint of the address text are ever kept; no
// event, log line, daily line or memory holds the address or the digits.
import { createHash } from 'node:crypto'
import {
  ActionError,
  defineAlert,
  isBrowserError,
  type ActStep,
  type AlertAnswer,
  type PluginContext,
} from '@silas/sdk'
import { and, desc, eq, inArray, isNotNull } from 'drizzle-orm'
import type { Checkout, UsualCheckout } from '../contract.ts'
import { all, first, parseHtml, text, type Element } from './html.ts'
import { minorDigits, parsePrice } from './pages.ts'
import { STOP_TEXT } from './reading.ts'
import { checkouts } from './schema.ts'

/** How long the extension holds a ready checkout (its own HOLD_MS). */
export const HOLD_MS = 15 * 60_000

/**
 * Amazon's controls and blocks, as the portal expects them. The add page, the cart and the review
 * page have never been looked at on a real store: these are the shapes Amazon's pages are known
 * to use, and a redesign shows as a stop with how far the act got. The parser's subset only:
 * `tag#id.class[attr][attr=v][attr^=v]` joined by spaces (html.ts).
 */
export const SELECTORS = Object.freeze({
  /** The add-to-cart page's own confirm (`/gp/aws/cart/add.html`). */
  add: 'input[name=add]',
  /** The cart's Proceed to checkout. */
  proceed: 'input[name=proceedToRetailCheckout]',
  /** The review page shows its place-order control: the act waits for it. */
  review: 'input[name=placeYourOrder1]',
  /** The control Buy now asks the extension to press, which knows it as a place-order control. */
  place: 'input[name=placeYourOrder1]',
  address: [
    'div#shipaddress',
    'div.displayAddressDiv',
    'ul.displayAddressUL',
    'div#delivery-address',
    'div#deliver-to-address',
  ],
  card: [
    'span.pmts-instrument-number-tail',
    'div.pmts-instrument-display',
    'div#payment-information',
    'div#payment-method',
  ],
  total: ['td.grand-total-price', 'span.grand-total-price', 'div.grand-total-price'],
  summary: ['table#subtotals-marketplace-table', 'div#subtotals', 'div#order-summary'],
})

/**
 * What no click of the portal's may touch, on top of the extension's own list: Amazon's
 * place-order, buy-now and one-click controls, its payment and address pages. The act never
 * presses one; only Buy now asks for the place-order control, through `place`.
 */
export const NEVER: readonly string[] = Object.freeze([
  'input[name=placeYourOrder1]',
  '#submitOrderButtonId',
  '#bottomSubmitOrderButtonId',
  '#placeYourOrder',
  '#buy-now-button',
  '#one-click-button',
  '[id^=turbo-checkout]',
  'a[href*="/cpe/yourpayments"]',
  'a[href*="/a/addresses"]',
])

/** The store's own cart page. */
export const cartPageUrl = (host: string): string => `https://${host}/gp/cart/view.html`

/**
 * The act: Amazon's add-to-cart page, its own add confirm, the cart, Proceed to checkout, then
 * the review page read. Nothing is typed anywhere.
 */
export const cartSteps = (host: string, addUrl: string): ActStep[] => [
  { kind: 'open', url: addUrl },
  { kind: 'wait', selector: SELECTORS.add },
  { kind: 'click', selector: SELECTORS.add },
  { kind: 'open', url: cartPageUrl(host) },
  { kind: 'wait', selector: SELECTORS.proceed },
  { kind: 'click', selector: SELECTORS.proceed },
  { kind: 'wait', selector: SELECTORS.review },
  { kind: 'read' },
]

/** How far the act got, in the owner's words, by how many steps ran. */
export function reachedText(ran: number): string {
  if (ran <= 2) return "Amazon's add page didn't show its button: the cart is not filled."
  if (ran <= 5) return 'The cart is filled; the cart page did not show Proceed to checkout.'
  return 'The cart is filled; checkout did not open.'
}

// --- Reading the review page ----------------------------------------------------------------

/** What the review page showed, as the check needs it. Never kept whole. */
export interface Seen {
  /** The address's text, for its fingerprint and label only: never kept. */
  address: string | null
  /** Its lines, for the label. */
  addressLines: string[]
  /** The card's last four digits, never more. */
  lastFour: string | null
  total: { minor: number; currency: string } | null
  count: number | null
  /** The texts Buy now asks the extension to see still: the total's, and the card's. */
  expect: { selector: string; text: string }[]
}

/** Words that come before a card's last four digits, in the store languages. */
const ENDING =
  /(?:ending\s+(?:in|with)|endet\s+(?:mit|auf)|se\s+termine\s+par|terminant\s+par|terminada\s+en|que\s+termina\s+en|termina\s+(?:con|in|em)|eindigend\s+op|eindigt\s+op|kończąca\s+się\s+na|slutar\s+på|ile\s+biten|末尾)\D{0,6}(\d{4})(?!\d)/iu

/**
 * A card's last four digits from its text, or null: after "ending in" (and its words in the store
 * languages), after a mask ("•••• 1234"), or the last four of a longer card number, which is
 * never kept or passed on whole.
 */
export function lastFourOf(raw: string): string | null {
  const t = raw.replace(/\s+/g, ' ')
  const ending = ENDING.exec(t)
  if (ending?.[1] !== undefined) return ending[1]
  const masked = /(?:[•*xX·]{2,}|\.{3,})[ -]?(\d{4})(?!\d)/u.exec(t)
  if (masked?.[1] !== undefined) return masked[1]
  const long = /(?:\d[ -]?){12,19}/.exec(t)
  if (long !== null) return long[0].replace(/\D/g, '').slice(-4)
  return null
}

/** An address's text made comparable: lower case, letters and digits, one space. */
export const normalAddress = (raw: string): string =>
  raw
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** The fingerprint the usual address is kept as: never the address itself. */
export const addressFingerprint = (raw: string): string =>
  createHash('sha256').update(normalAddress(raw)).digest('hex')

/** A short label for an address: its first line with a number in it (the street), else its first. */
export function addressLabel(lines: readonly string[]): string {
  const kept = lines.map((l) => l.trim()).filter((l) => l !== '')
  const line = kept.find((l) => /\d/.test(l)) ?? kept[0] ?? 'Your address'
  return line.length <= 40 ? line : `${line.slice(0, 39).trimEnd()}…`
}

const firstOf = (doc: Parameters<typeof first>[0], selectors: readonly string[]) => {
  for (const s of selectors) {
    const el = first(doc, s)
    if (el !== null) return { el, selector: s }
  }
  return null
}

/** An element's lines: its list items, rows or spans, else its whole text. */
function linesOf(el: Element): string[] {
  for (const s of ['li', 'div', 'span']) {
    const parts = all(el, s)
      .map((e) => text(e, 200))
      .filter((t) => t !== '')
    if (parts.length >= 2) return [...new Set(parts)]
  }
  return [text(el, 400)]
}

/** The count of things the order summary says ("Items (3):"), in the store languages. */
const COUNT =
  /(?:items?|artikel|articles?|artículos?|articoli|artikelen|produkt\w*|artiklar|ürün|商品)\s*\(?\s*(\d{1,3})\s*\)?/iu

/** Reads Amazon's review page: the address, the card's last four, the total and the count. */
export function parseCheckout(html: string, currency: string): Seen {
  const doc = parseHtml(html)
  const address = firstOf(doc, SELECTORS.address)
  const card = firstOf(doc, SELECTORS.card)
  const total = firstOf(doc, SELECTORS.total)
  const summary = firstOf(doc, SELECTORS.summary)
  const cardText = card === null ? '' : text(card.el, 200)
  const totalText = total === null ? '' : text(total.el, 10_000)
  const minor = totalText === '' ? null : parsePrice(totalText, currency)
  const counted = summary === null ? null : COUNT.exec(text(summary.el, 2000))
  const expect: Seen['expect'] = []
  // What the extension checks again at the press, each in full and short: the total; the card's
  // tail alone (never a block with a name or a billing address), only with four digits in a row at
  // most; and the delivery address, so one changed in the held tab since the check stops the press.
  if (total !== null && totalText !== '' && totalText.length <= 200) {
    expect.push({ selector: total.selector, text: totalText })
  }
  const tail = card?.selector === 'span.pmts-instrument-number-tail' ? text(card.el, 10_000) : ''
  if (tail !== '' && tail.length <= 40 && !/\d{5}/.test(tail.replace(/[\s-]/g, ''))) {
    expect.push({ selector: 'span.pmts-instrument-number-tail', text: tail })
  }
  const addressFull = address === null ? '' : text(address.el, 10_000)
  if (address !== null && addressFull !== '' && addressFull.length <= 200) {
    expect.push({ selector: address.selector, text: addressFull })
  }
  const addressText = address === null ? '' : text(address.el, 400)
  return {
    address: addressText === '' ? null : addressText,
    addressLines: address === null ? [] : linesOf(address.el),
    lastFour: cardText === '' ? null : lastFourOf(cardText),
    total: minor === null ? null : { minor, currency },
    count: counted?.[1] === undefined ? null : Number(counted[1]),
    expect,
  }
}

// --- The owner's usual ones -----------------------------------------------------------------

const USUAL_CARD = 'usual-card'
const USUAL_ADDRESS = 'usual-address'
/** What the current checkout's check saw, for "These are my usual ones" and Buy now. */
const SEEN = 'checkout-seen'

interface UsualAddress {
  label: string
  fingerprint: string
}

interface SeenKept {
  id: number
  lastFour: string | null
  fingerprint: string | null
  label: string | null
  expect: { selector: string; text: string }[]
}

const parsed = <T>(raw: string | null, ok: (v: unknown) => v is T): T | null => {
  if (raw === null) return null
  try {
    const v: unknown = JSON.parse(raw)
    return ok(v) ? v : null
  } catch {
    return null
  }
}

const isUsualAddress = (v: unknown): v is UsualAddress =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as UsualAddress).label === 'string' &&
  typeof (v as UsualAddress).fingerprint === 'string'

const isSeen = (v: unknown): v is SeenKept =>
  typeof v === 'object' && v !== null && typeof (v as SeenKept).id === 'number'

/** The owner's usual card (last four) and address (label and fingerprint), as kept. */
export async function usualOf(
  ctx: PluginContext,
): Promise<{ card: string | null; address: UsualAddress | null }> {
  const card = await ctx.secrets.get(USUAL_CARD)
  const address = parsed(await ctx.secrets.get(USUAL_ADDRESS), isUsualAddress)
  return { card: card !== null && /^\d{4}$/.test(card) ? card : null, address }
}

export const usualView = async (ctx: PluginContext, currency = 'USD'): Promise<UsualCheckout> => {
  const u = await usualOf(ctx)
  const wants = await ctx.wants()
  const c = await ceilingsOf(ctx, currency)
  const scale = 10 ** minorDigits(currency)
  return {
    card: u.card,
    address: u.address?.label ?? null,
    ceilings: {
      order: c.order / scale,
      day: c.day / scale,
      currency,
      own: typeof wants.buyCeiling === 'number' || typeof wants.buyDayCeiling === 'number',
    },
  }
}

const seenOf = async (ctx: PluginContext, id: number): Promise<SeenKept | null> => {
  const seen = parsed(await ctx.secrets.get(SEEN), isSeen)
  return seen?.id === id ? seen : null
}

/** "These are my usual ones", a change of the last four or the label, or forget. */
export async function setUsual(
  ctx: PluginContext,
  currency: string,
  input: {
    learn?: number | undefined
    card?: string | undefined
    label?: string | undefined
    forget?: boolean | undefined
  },
): Promise<UsualCheckout> {
  if (input.forget === true) {
    await ctx.secrets.delete(USUAL_CARD)
    await ctx.secrets.delete(USUAL_ADDRESS)
    return usualView(ctx, currency)
  }
  if (input.learn !== undefined) {
    const seen = await seenOf(ctx, input.learn)
    const lastFour = seen?.lastFour ?? null
    const fingerprint = seen?.fingerprint ?? null
    if (seen === null || lastFour === null || fingerprint === null) {
      throw new ActionError(
        'nothing_to_learn',
        "That checkout's address and card weren't read: check them on Amazon.",
        409,
      )
    }
    await ctx.secrets.set(USUAL_CARD, lastFour)
    await ctx.secrets.set(
      USUAL_ADDRESS,
      JSON.stringify({ label: seen.label ?? 'Your address', fingerprint }),
    )
  }
  if (input.card !== undefined) await ctx.secrets.set(USUAL_CARD, input.card)
  if (input.label !== undefined) {
    const u = await usualOf(ctx)
    if (u.address === null) {
      throw new ActionError('no_usual_address', 'No usual address is kept yet.', 409)
    }
    await ctx.secrets.set(USUAL_ADDRESS, JSON.stringify({ ...u.address, label: input.label }))
  }
  ctx.log.info({ learned: input.learn !== undefined }, 'usual checkout changed')
  return usualView(ctx, currency)
}

// --- The check ----------------------------------------------------------------------------

export type Mark = 'usual' | 'differs' | 'unknown' | 'unlearned'
export type CountMark = 'matches' | 'differs' | 'unknown'

export interface Check {
  card: Mark
  address: Mark
  count: CountMark
}

/** The check's marks, from what the page showed and what is kept. */
export function checkOf(
  seen: { lastFour: string | null; fingerprint: string | null; count: number | null },
  usual: { card: string | null; address: UsualAddress | null },
  units: number,
): Check {
  const mark = (got: string | null, kept: string | null | undefined): Mark =>
    got === null
      ? 'unknown'
      : kept === null || kept === undefined
        ? 'unlearned'
        : got === kept
          ? 'usual'
          : 'differs'
  return {
    card: mark(seen.lastFour, usual.card),
    address: mark(seen.fingerprint, usual.address?.fingerprint),
    count: seen.count === null ? 'unknown' : seen.count === units ? 'matches' : 'differs',
  }
}

export const passed = (c: Check): boolean =>
  c.card === 'usual' && c.address === 'usual' && c.count === 'matches'

/** A price in the store's own way ("$12.34", "1.234 ¥"). */
export function moneyText(p: { minor: number; currency: string }): string {
  const digits = minorDigits(p.currency)
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: p.currency }).format(
      p.minor / 10 ** digits,
    )
  } catch {
    return `${(p.minor / 10 ** digits).toFixed(digits)} ${p.currency}`
  }
}

const items = (n: number) => `${String(n)} ${n === 1 ? 'item' : 'items'}`

/** The check in the owner's words, one line each. The digits only ever the last four. */
export function checkLines(
  c: Check,
  seen: { lastFour: string | null; label: string | null; count: number | null },
  usual: { card: string | null; address: UsualAddress | null },
  money: {
    total: { minor: number; currency: string } | null
    estimate: { minor: number; currency: string } | null
    units: number
  },
): string[] {
  const out: string[] = []
  if (c.card === 'usual' && c.address === 'usual') {
    out.push(`Address and card as usual (the card ends in ${seen.lastFour ?? ''}).`)
  } else if (c.card === 'unlearned' || c.address === 'unlearned') {
    out.push(
      `First checkout: the card ending in ${seen.lastFour ?? '(not read)'}, delivering to the address on Amazon’s checkout (Edit shows it). If these are your usual ones, press These are my usual ones.`,
    )
  } else {
    if (c.card === 'differs') {
      out.push(`The card ends in ${seen.lastFour ?? ''}, not your usual ${usual.card ?? ''}.`)
    } else if (c.card === 'unknown') {
      out.push("Silas couldn't read the card on Amazon's page: check it there.")
    } else {
      out.push(`The card is your usual one (ends in ${seen.lastFour ?? ''}).`)
    }
    if (c.address === 'differs') {
      out.push('The address is not your usual one.')
    } else if (c.address === 'unknown') {
      out.push("Silas couldn't read the address on Amazon's page: check it there.")
    } else {
      out.push('The address is your usual one.')
    }
  }
  if (c.count === 'matches') out.push(`It holds ${items(money.units)}, as you confirmed.`)
  else if (c.count === 'differs') {
    out.push(
      `It holds ${items(seen.count ?? 0)}, but you confirmed ${items(money.units)}: something else was in your Amazon cart.`,
    )
  } else out.push("Silas couldn't read how many items the checkout holds.")
  if (money.total === null) out.push("Silas couldn't read the total.")
  else if (money.estimate?.currency !== money.total.currency) {
    out.push(`Total ${moneyText(money.total)}.`)
  } else if (money.estimate.minor === money.total.minor) {
    out.push(`Total ${moneyText(money.total)}, as you confirmed.`)
  } else {
    out.push(
      `Total ${moneyText(money.total)}; the cart you confirmed came to about ${moneyText(money.estimate)} before tax and delivery.`,
    )
  }
  return out
}

// --- The ceilings ---------------------------------------------------------------------------

/**
 * About 150 and 300 US dollars per order and per day, in each store's currency, when the owner
 * set no ceiling of their own (ADR-0054): the Buy now press is refused above them.
 */
export const CEILINGS: Readonly<Record<string, readonly [number, number]>> = Object.freeze({
  USD: [150, 300],
  CAD: [200, 400],
  GBP: [120, 240],
  EUR: [140, 280],
  AUD: [230, 460],
  JPY: [22_000, 44_000],
  INR: [12_000, 24_000],
  MXN: [2_600, 5_200],
  SEK: [1_600, 3_200],
  PLN: [600, 1_200],
  SGD: [200, 400],
  AED: [550, 1_100],
  SAR: [560, 1_120],
  BRL: [800, 1_600],
  TRY: [5_000, 10_000],
})

/** The owner's ceilings per order and per day, in minor units of the currency. */
export async function ceilingsOf(
  ctx: PluginContext,
  currency: string,
): Promise<{ order: number; day: number }> {
  const wants = await ctx.wants()
  const [order, day] = CEILINGS[currency] ?? CEILINGS.USD ?? [150, 300]
  const pick = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback
  const scale = 10 ** minorDigits(currency)
  return {
    order: Math.round(pick(wants.buyCeiling, order) * scale),
    day: Math.round(pick(wants.buyDayCeiling, day) * scale),
  }
}

/** What Buy now already placed today, in minor units of the currency. */
async function placedToday(ctx: PluginContext, currency: string): Promise<number> {
  const today = ctx.dayOf()
  const rows = await ctx.db
    .select({ total: checkouts.totalMinor, currency: checkouts.currency, at: checkouts.settledAt })
    .from(checkouts)
    .where(and(inArray(checkouts.state, ['placed', 'unsure']), isNotNull(checkouts.settledAt)))
  return rows
    .filter((r) => r.currency === currency && r.at !== null && ctx.dayOf(new Date(r.at)) === today)
    .reduce((n, r) => n + (r.total ?? 0), 0)
}

// --- The checkout itself --------------------------------------------------------------------

type Row = typeof checkouts.$inferSelect

const isExpired = (ctx: PluginContext, row: Row): boolean =>
  row.state === 'ready' && ctx.now().getTime() - Date.parse(row.createdAt) > HOLD_MS

/** The checkout as the body and Silas see it. */
async function viewOf(ctx: PluginContext, row: Row): Promise<Checkout> {
  // A press under way shows as ready, with Buy now off until it answers.
  const since = row.settledAt === null ? 0 : Date.parse(row.settledAt)
  const stale = row.state === 'placing' && ctx.now().getTime() - since > HOLD_MS
  const placing = row.state === 'placing' && !stale
  const state = isExpired(ctx, row)
    ? 'expired'
    : stale
      ? 'unsure'
      : placing
        ? 'ready'
        : (row.state as Checkout['state'])
  const usual = await usualOf(ctx)
  const seen = await seenOf(ctx, row.id)
  const check: Check = {
    card: (row.cardCheck ?? 'unknown') as Mark,
    address: (row.addressCheck ?? 'unknown') as Mark,
    count: (row.countCheck ?? 'unknown') as CountMark,
  }
  const total =
    row.totalMinor === null || row.currency === null
      ? null
      : { minor: row.totalMinor, currency: row.currency }
  const estimate =
    row.estimateMinor === null || row.currency === null
      ? null
      : { minor: row.estimateMinor, currency: row.currency }
  const reached = row.state === 'stopped'
  const checks = reached
    ? []
    : checkLines(
        check,
        { lastFour: seen?.lastFour ?? null, label: seen?.label ?? null, count: row.count },
        usual,
        { total, estimate, units: row.units },
      )
  const ok = passed(check) && total !== null
  let whyNot: string | null = null
  if (placing) whyNot = 'Placing it now…'
  else if (state === 'ready') {
    if (!ok) whyNot = 'The check did not pass: press Edit to look at it on Amazon.'
    else {
      const ceiling = await ceilingsOf(ctx, total.currency)
      const day = await placedToday(ctx, total.currency)
      if (total.minor > ceiling.order) {
        whyNot = `${moneyText(total)} is over your ceiling of ${moneyText({ minor: ceiling.order, currency: total.currency })} an order: press Edit to buy it on Amazon, or raise the ceiling in Connection.`
      } else if (day + total.minor > ceiling.day) {
        whyNot = `With today's orders it is over your ceiling of ${moneyText({ minor: ceiling.day, currency: total.currency })} a day: press Edit to buy it on Amazon.`
      }
    }
  }
  const line = lineOf(row, state)
  return {
    id: row.id,
    state,
    line,
    checks,
    passed: ok,
    canBuy: state === 'ready' && ok && whyNot === null,
    whyNot,
    learn:
      state === 'ready' &&
      (check.card === 'unlearned' || check.address === 'unlearned') &&
      seen !== null,
    total,
    units: row.units,
    count: row.count,
    cartUrl: cartPageUrl(row.host),
    expiresAt:
      state === 'ready' ? new Date(Date.parse(row.createdAt) + HOLD_MS).toISOString() : null,
    at: row.createdAt,
  }
}

function lineOf(row: Row, state: Checkout['state']): string {
  switch (state) {
    case 'ready':
      return 'Your order is ready at Amazon’s checkout: Buy now, Edit or Cancel.'
    case 'stopped': {
      const why =
        row.stop === 'needs-sign-in'
          ? 'Amazon wants you to sign in or prove you’re a person.'
          : row.stop === null || row.stop === 'control-not-found'
            ? ''
            : ((STOP_TEXT as Partial<Record<string, string>>)[row.stop] ?? '')
      return [reachedText(row.ran), why, 'The tab is in front of you in the browser.']
        .filter((w) => w !== '')
        .join(' ')
    }
    case 'placed':
      return row.orderId === null
        ? 'Ordered: Amazon’s page is in front of you in the browser.'
        : `Ordered: Amazon order ${row.orderId}.`
    case 'edited':
      return 'At checkout in your browser: finish it on Amazon, or leave it.'
    case 'cancelled':
      return 'Not placed. What Silas added stays in your Amazon cart.'
    case 'expired':
      return 'The checkout waited 15 minutes and was let go: open your Amazon cart to finish it.'
    case 'unsure':
      return 'It may have been placed: check Your Orders on Amazon before buying again.'
  }
}

/** The checkout the body shows: the newest one while it hasn't settled for good, or null. */
export async function currentCheckout(ctx: PluginContext): Promise<Checkout | null> {
  const [row] = await ctx.db.select().from(checkouts).orderBy(desc(checkouts.id)).limit(1)
  if (row === undefined) return null
  // A placed or cancelled one shows for the rest of its day; Edit's until an order answers it.
  const settled = row.settledAt === null ? null : Date.parse(row.settledAt)
  if (
    (row.state === 'placed' || row.state === 'cancelled' || row.state === 'unsure') &&
    settled !== null &&
    ctx.now().getTime() - settled > 12 * 3_600_000
  ) {
    return null
  }
  return viewOf(ctx, row)
}

const rowOf = async (ctx: PluginContext, id: number): Promise<Row> => {
  const [row] = await ctx.db.select().from(checkouts).where(eq(checkouts.id, id))
  if (row === undefined) throw new ActionError('unknown_checkout', 'No such checkout.', 404)
  return row
}

const settle = async (ctx: PluginContext, id: number, set: Partial<Row>) => {
  await ctx.db
    .update(checkouts)
    .set({ ...set, ticket: null, settledAt: ctx.now().toISOString() })
    .where(eq(checkouts.id, id))
  if ((await seenOf(ctx, id)) !== null) await ctx.secrets.delete(SEEN)
}

/** How many steps of cartSteps() ran once the add page's own add went: the cart then holds them. */
export const REACHED_CART = 3

/**
 * Fills the cart and takes it to checkout for the lines the owner just confirmed, or null when
 * the owner hasn't let Silas click and type on the store (the confirm's link is then theirs).
 * Never throws for what the browser said: a stop is a checkout that says how far it got.
 * `reached`: the act pressed the add page's own add, so the main cart holds the lines (#1331).
 */
export async function startCheckout(
  ctx: PluginContext,
  opts: {
    host: string
    /** The add page for the lines; null when a fill put them in the main cart already (#1332). */
    addUrl: string | null
    units: number
    estimate: { minor: number; currency: string } | null
    currency: string
  },
): Promise<{ view: Checkout; reached: boolean } | null> {
  const link = await ctx.browser.state().catch(() => null)
  if (link?.acting.includes(opts.host) !== true) {
    // The owner's switch is off for the store: the confirm's links are theirs (#1135).
    ctx.log.info({ why: 'acting-off' }, 'checkout not started')
    return null
  }
  // With the lines in the cart already, the act starts at the cart: its steps count as the add
  // page's had run, so how far it got reads the same.
  const steps =
    opts.addUrl === null
      ? cartSteps(opts.host, cartPageUrl(opts.host)).slice(REACHED_CART)
      : cartSteps(opts.host, opts.addUrl)
  const skipped = opts.addUrl === null ? REACHED_CART : 0
  let result: Awaited<ReturnType<typeof ctx.browser.act>>
  try {
    const acted = await ctx.browser.act(steps, {
      never: NEVER,
      end: 'hold',
      onStop: 'hand-over',
    })
    result = { ...acted, ran: acted.ran + skipped }
  } catch (err) {
    // Refused before anything opened (paused, off, an old extension): the link is the owner's.
    if (isBrowserError(err)) {
      ctx.log.info({ code: err.code }, 'checkout not started')
      return null
    }
    throw err
  }
  const at = ctx.now().toISOString()
  const base = {
    host: opts.host,
    ran: result.ran,
    units: opts.units,
    estimateMinor: opts.estimate?.minor ?? null,
    currency: opts.estimate?.currency ?? opts.currency,
    createdAt: at,
  }
  if (result.stop !== null || result.ticket === null || result.page === null) {
    const [row] = await ctx.db
      .insert(checkouts)
      .values({
        ...base,
        state: 'stopped',
        stop: result.stop ?? 'control-not-found',
        settledAt: at,
      })
      .returning()
    ctx.log.info({ ran: result.ran, stop: result.stop }, 'checkout stopped')
    if (row === undefined) return null
    // A held tab with nothing to check is the owner's now.
    if (result.ticket !== null)
      await ctx.browser.release(result.ticket, 'hand-over').catch(() => false)
    return { view: await viewOf(ctx, row), reached: result.ran >= REACHED_CART }
  }
  const seen = parseCheckout(result.page.html, opts.currency)
  const usual = await usualOf(ctx)
  const fingerprint = seen.address === null ? null : addressFingerprint(seen.address)
  const check = checkOf(
    { lastFour: seen.lastFour, fingerprint, count: seen.count },
    usual,
    opts.units,
  )
  const [row] = await ctx.db
    .insert(checkouts)
    .values({
      ...base,
      state: 'ready',
      ticket: result.ticket,
      currency: seen.total?.currency ?? base.currency,
      totalMinor: seen.total?.minor ?? null,
      count: seen.count,
      cardCheck: check.card,
      addressCheck: check.address,
      countCheck: check.count,
    })
    .returning()
  if (row === undefined) return null
  const kept: SeenKept = {
    id: row.id,
    lastFour: seen.lastFour,
    fingerprint,
    label: seen.address === null ? null : addressLabel(seen.addressLines),
    expect: seen.expect,
  }
  await ctx.secrets.set(SEEN, JSON.stringify(kept))
  // Marks only: never the address, the digits or the page.
  ctx.log.info({ card: check.card, address: check.address, count: check.count }, 'checkout ready')
  return { view: await viewOf(ctx, row), reached: true }
}

/** Why a ready checkout can't take the owner's press now, or null. */
const ready = (ctx: PluginContext, row: Row) => {
  if (row.state !== 'ready' || row.ticket === null) {
    throw new ActionError('not_ready', 'That checkout is not waiting for you any more.', 409)
  }
  if (isExpired(ctx, row)) {
    throw new ActionError(
      'expired',
      'That checkout waited 15 minutes and was let go: open your Amazon cart to finish it.',
      409,
    )
  }
  return row.ticket
}

/** The owner's Buy now: the extension presses Amazon's Place your order once, for this checkout. */
export async function buyNow(ctx: PluginContext, id: number): Promise<Checkout> {
  const row = await rowOf(ctx, id)
  const ticket = ready(ctx, row)
  const view = await viewOf(ctx, row)
  if (!view.canBuy) {
    throw new ActionError('not_buyable', view.whyNot ?? 'This checkout cannot be bought here.', 409)
  }
  const seen = await seenOf(ctx, id)
  // Without the texts the check saw, the extension couldn't tell the page changed: no press.
  if (seen?.expect.some((e) => SELECTORS.total.includes(e.selector)) !== true) {
    throw new ActionError(
      'not_buyable',
      'Silas no longer has what it checked on this checkout: press Edit to buy it on Amazon.',
      409,
    )
  }
  // Once per checkout: only one press claims the ready row, whatever comes back.
  const claimed = await ctx.db
    .update(checkouts)
    .set({ state: 'placing', settledAt: ctx.now().toISOString() })
    .where(and(eq(checkouts.id, id), eq(checkouts.state, 'ready')))
    .returning({ id: checkouts.id })
  if (claimed.length === 0) {
    throw new ActionError('not_ready', 'That checkout is not waiting for you any more.', 409)
  }
  try {
    const placed = await ctx.browser.place(ticket, {
      control: SELECTORS.place,
      expect: seen.expect,
    })
    const words = placed.page === null ? '' : text(first(parseHtml(placed.page.html), 'body'), 4000)
    const orderId = /\b(?:\d{3}|D\d{2})-\d{7}-\d{7}\b/.exec(words)?.[0] ?? null
    await settle(ctx, id, { state: 'placed', orderId })
    ctx.log.info({ order: orderId !== null }, 'checkout placed on the owner’s press')
  } catch (err) {
    const code = isBrowserError(err) ? err.code : null
    if (code !== null && NOTHING_PRESSED.includes(code)) {
      // Refused before the press: the checkout is still held for the owner's Edit or Cancel.
      await ctx.db
        .update(checkouts)
        .set({ state: 'ready', settledAt: null })
        .where(eq(checkouts.id, id))
    } else if (code === 'not-held') {
      await settle(ctx, id, { state: 'expired' })
    } else if (code === 'control-not-found' || code === 'not-a-place-control') {
      // The extension looked and pressed nothing; the tab is the owner's now.
      await ctx.browser.release(ticket, 'hand-over').catch(() => false)
      await settle(ctx, id, { state: 'edited' })
    } else {
      // The press may have gone out with no answer back: it may be placed. Never pressed again,
      // and it counts toward the day's ceiling.
      await settle(ctx, id, { state: 'unsure' })
    }
    ctx.log.info({ code: code ?? 'aborted' }, 'buy now did not finish')
    if (code === null && !(err instanceof Error && err.name === 'AbortError')) throw err
    const why =
      code === 'changed'
        ? "Amazon's checkout changed since Silas checked it: nothing was bought. Press Edit to look at it."
        : code === null || !NOTHING_PRESSED.includes(code)
          ? UNSURE
          : ((STOP_TEXT as Partial<Record<string, string>>)[code] ?? UNSURE)
    throw new ActionError('not_placed', code === 'not-held' ? NOT_HELD : why, 409)
  }
  return viewOf(ctx, await rowOf(ctx, id))
}

/** What the press-time refusals are: the extension or core pressed nothing, and the hold stays. */
const NOTHING_PRESSED: readonly string[] = [
  'changed',
  'place-limit',
  'paused',
  'needs-sign-in',
  'too-many',
  'act-not-granted',
  'host-not-allowed',
  'left-host',
  'not-pressed',
  'bad-step',
  'extension-too-old',
  'not-linked',
]

const UNSURE =
  'Silas heard nothing back after Buy now, so it may have been placed: check Your Orders on Amazon before you buy it again.'
const NOT_HELD =
  'That checkout waited 15 minutes and was let go: open your Amazon cart to finish it.'

/** Edit: the checkout's tab comes to the front on Amazon, for the owner. */
export async function editOnAmazon(ctx: PluginContext, id: number): Promise<Checkout> {
  const row = await rowOf(ctx, id)
  if (row.state !== 'ready' || row.ticket === null || isExpired(ctx, row)) {
    // Nothing held: the store's cart page is an ordinary link the body opens.
    if (row.state === 'ready') await settle(ctx, id, { state: 'expired' })
    return viewOf(ctx, await rowOf(ctx, id))
  }
  const held = await ctx.browser.release(row.ticket, 'hand-over').catch(() => false)
  await settle(ctx, id, { state: held ? 'edited' : 'expired' })
  return viewOf(ctx, await rowOf(ctx, id))
}

/** Cancel: the checkout's tab closes, nothing is placed. A press left hanging stays unsure. */
export async function cancelCheckout(ctx: PluginContext, id: number): Promise<Checkout> {
  const row = await rowOf(ctx, id)
  if (row.state === 'placing') {
    await settle(ctx, id, { state: 'unsure' })
    return viewOf(ctx, await rowOf(ctx, id))
  }
  if (row.state === 'ready' && row.ticket !== null) {
    await ctx.browser.release(row.ticket, 'close').catch(() => false)
  }
  if (row.state === 'ready') await settle(ctx, id, { state: 'cancelled' })
  return viewOf(ctx, await rowOf(ctx, id))
}

/**
 * The portal's one Telegram message for a checkout (ADR-0054 point 9): sent only as the answer
 * to the owner's confirm from Telegram or Silas, with the same three buttons as the body.
 */
export const checkoutReady = defineAlert({
  name: 'amazon.checkoutReady',
  title: 'Your Amazon order is ready',
  description:
    'Sent only as the answer to your confirm from Telegram or Silas: the checkout check, with Buy now, Edit and Cancel.',
  buttonTimeoutMs: 90_000,
  onButton: async (press, ctx): Promise<AlertAnswer> => {
    const id = Number(press.key)
    try {
      if (press.button === 'buy') {
        const done = await buyNow(ctx, id)
        return { text: `**Amazon:** ${done.line}`, resolve: true }
      }
      if (press.button === 'edit') {
        const done = await editOnAmazon(ctx, id)
        return {
          text: `**Amazon:** ${done.state === 'edited' ? done.line : `${done.line} ${done.cartUrl}`}`,
          resolve: true,
        }
      }
      const done = await cancelCheckout(ctx, id)
      return { text: `**Amazon:** ${done.line}`, resolve: true }
    } catch (err) {
      if (err instanceof ActionError) return { text: `**Amazon:** ${err.message}` }
      throw err
    }
  },
})

/** The Telegram message's words and buttons: Buy now only when the body would offer it. */
export function readyMessage(view: Checkout) {
  const lines = [`**Amazon:** ${view.line}`, ...view.checks.map((l) => `- ${l}`)]
  if (view.state === 'ready' && view.whyNot !== null) lines.push(view.whyNot)
  if (view.learn) lines.push('To learn your usual address and card, open the Amazon portal.')
  const buttons =
    view.state !== 'ready'
      ? []
      : [
          [
            ...(view.canBuy ? [{ text: 'Buy now', id: 'buy' }] : []),
            { text: 'Edit', id: 'edit' },
            { text: 'Cancel', id: 'cancel' },
          ],
        ]
  return { text: lines.join('\n'), ...(buttons.length > 0 ? { buttons } : {}) }
}
