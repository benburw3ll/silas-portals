// A hunt's answer (#1171): one fact a line, worked out by code from the stored offers, never by
// the model, whose summary keeps one sentence of why. The message and the body's hunt card show
// the same lines, in the contract's order. A line with nothing to say is left out: no line says
// "unknown" but the total's "fees unknown". The owner's own later find that beat a hunt is the
// body's line, from `beatenBy`, never one of these. Pure: no ctx, no clock (the caller formats
// the time), no AI.
import type { AnswerLine, Hunt, Offer, OfferKind, UnitPrice } from '../contract.ts'
import { cartText } from './cart.ts'
import { formatMoney, unitPrice, winnerOf } from './money.ts'
import { NEW_HERE_HINT } from './stack.ts'
import { timingText } from './timing.ts'

/** Said in the checked line when the owner's own Amazon page could not be read (#1163). */
export const AMAZON_UNREAD =
  "your Amazon price wasn't read (the Amazon portal is off, signed out or has no browser linked)"

/** The longest "why" a message carries: one sentence. */
const MAX_WHY = 240

/** What the answer is built from: what a saved hunt holds. */
export type AnswerFacts = Pick<
  Hunt,
  'offers' | 'baseline' | 'summary' | 'timing' | 'cart' | 'checks'
>

const KIND_WORDS: Partial<Record<OfferKind, string>> = {
  bulk: 'a bigger pack',
  generic: 'a store brand',
  similar: 'a similar product',
}

const PER_WORDS: Readonly<Record<UnitPrice['per'], string>> = {
  '100g': 'per 100 g',
  '100ml': 'per 100 ml',
  each: 'each',
}

/** "Best: Store B, $28.99 for 5 lb ($1.28 per 100 g)": the store exactly as the offer has it. */
function winnerText(w: Offer): string {
  const unit = unitPrice(w.price, w.size)
  return [
    `Best: ${w.store}, ${formatMoney(w.price)}`,
    w.size === null ? '' : ` for ${w.size}`,
    KIND_WORDS[w.kind] === undefined ? '' : `, ${KIND_WORDS[w.kind] ?? ''}`,
    unit === null ? '' : ` (${formatMoney(unit)} ${PER_WORDS[unit.per]})`,
  ].join('')
}

/** Its real total, or its price with "fees unknown" (#1165). */
function totalLine(w: Offer, cart: AnswerFacts['cart']): AnswerLine {
  if (!w.landedKnown) {
    return {
      kind: 'total',
      text: `${formatMoney(w.landed)} before delivery and fees: fees unknown`,
      tone: 'warn',
    }
  }
  const delivery =
    w.shipping === null || w.shipping.minor === 0
      ? 'delivery free'
      : `${formatMoney(w.shipping)} delivery included`
  // How far under a free-delivery minimum, when the cart line has nothing to fill it with.
  const short =
    w.shortOfFree === null || cart !== null
      ? ''
      : `, ${formatMoney(w.shortOfFree)} under the free-delivery minimum`
  return {
    kind: 'total',
    text: `Total ${formatMoney(w.landed)}, ${delivery}${short}`,
    tone: 'plain',
  }
}

/** Its discounts in one line, with what comes back later and the next order (#1187). */
function stackLine(w: Offer): AnswerLine | null {
  const applied = w.discounts.filter((d) => d.applies).map((d) => d.label)
  const parts: string[] = []
  if (applied.length > 0) parts.push(`With ${applied.join(' + ')}`)
  else if (w.discounts.length === 0 && w.coupon !== null) parts.push(`Coupon: ${w.coupon}`)
  if (w.after !== null) parts.push(`${formatMoney(w.after)} after money back`)
  if (w.repeat !== null) parts.push(`${formatMoney(w.repeat)} on the next order`)
  const near = w.discounts.find((d) => !d.applies && (d.needs !== null || d.why === NEW_HERE_HINT))
  if (near !== undefined && near.why !== null) parts.push(`${near.label} (${near.why})`)
  if (parts.length === 0) return null
  return { kind: 'stack', text: parts.join(', '), tone: applied.length > 0 ? 'good' : 'plain' }
}

/**
 * Against what the owner pays, per like unit and per year, "before fees" when its fees are not
 * known; null without a price to compare.
 */
function compareLine(w: Offer, baseline: AnswerFacts['baseline']): AnswerLine | null {
  const base = baseline.price
  if (base === null || w.savingsPct === null || w.savings === null) return null
  const pct = Math.round(w.savingsPct)
  if (pct === 0) return null
  const pack = baseline.size === null ? 'a pack' : `for your ${baseline.size}`
  const less = pct > 0
  const fees = w.landedKnown ? '' : ' before fees'
  const per = `${formatMoney({ ...w.savings, minor: Math.abs(w.savings.minor) })} ${less ? 'less' : 'more'} ${pack}`
  const year =
    w.yearly === null || w.yearly.minor === 0
      ? ''
      : `, about ${formatMoney({ ...w.yearly, minor: Math.abs(w.yearly.minor) })} a year`
  return {
    kind: 'compare',
    text: `${String(Math.abs(pct))}% ${less ? 'less' : 'more'}${fees} than the ${formatMoney(base)} you pay: ${per}${year}`,
    tone: less ? 'good' : 'warn',
  }
}

/**
 * What the hunt checked: the winner's price on its own page (only when it was), the coupons, the
 * owner's Amazon page.
 */
function checkedLine(
  h: AnswerFacts,
  w: Offer | null,
  timeText: (iso: string) => string,
): AnswerLine | null {
  const at = w?.checkedAt ?? null
  const parts = [
    at === null ? null : `prices checked ${timeText(at)}`,
    h.checks.coupons ? 'coupons searched' : null,
    h.checks.amazon === 'read' ? 'your Amazon price read' : null,
    h.checks.amazon === 'unread' ? AMAZON_UNREAD : null,
  ].filter((p) => p !== null)
  if (parts.length === 0) return null
  const text = parts.join(', ')
  return {
    kind: 'checked',
    text: `${text.charAt(0).toUpperCase()}${text.slice(1)}`,
    tone: h.checks.amazon === 'unread' ? 'warn' : 'plain',
  }
}

/** The summary's first sentence: the one thing the model wrote that the answer keeps. */
function whyLine(summary: string | null): AnswerLine | null {
  const s = (summary ?? '').trim()
  if (s === '') return null
  const first = (/^.*?[.!?](?=\s|$)/s.exec(s)?.[0] ?? s).replace(/\s+/g, ' ').trim()
  const text = first.length <= MAX_WHY ? first : `${first.slice(0, MAX_WHY - 1).trimEnd()}…`
  return { kind: 'why', text, tone: 'plain' }
}

/**
 * The hunt's answer, line by line: the winner, its total, its stack, against what the owner pays,
 * buy now or wait, the cart math, what was checked, and why. `timeText` formats a time in the
 * owner's time zone.
 */
export function answerLines(h: AnswerFacts, timeText: (iso: string) => string): AnswerLine[] {
  const w = winnerOf(h.offers, h.baseline)
  const lines: (AnswerLine | null)[] = []
  if (w === null) {
    const base = h.baseline.price
    const where = h.baseline.store === null ? '' : ` at ${h.baseline.store}`
    lines.push({
      kind: 'winner',
      text:
        base === null || h.offers.length === 0
          ? 'Nothing cheaper turned up'
          : `Nothing beat the ${formatMoney(base)} you pay${where}`,
      tone: 'plain',
    })
  } else {
    lines.push(
      {
        kind: 'winner',
        text: winnerText(w),
        tone: w.savingsPct !== null && w.savingsPct > 0 ? 'good' : 'plain',
      },
      totalLine(w, h.cart),
      stackLine(w),
      compareLine(w, h.baseline),
    )
  }
  if (h.timing !== null) {
    const tone =
      h.timing.verdict === 'buy_now' ? 'good' : h.timing.verdict === 'wait' ? 'warn' : 'plain'
    lines.push({ kind: 'timing', text: timingText(h.timing), tone })
  }
  if (h.cart !== null) lines.push({ kind: 'cart', text: cartText(h.cart), tone: 'plain' })
  lines.push(checkedLine(h, w, timeText), whyLine(h.summary))
  return lines.filter((l) => l !== null)
}
