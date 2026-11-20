// Reads Amazon's order emails (ADR-0045): the order confirmation, the shipment and the
// cancellation, as Gmail hands them over. Pure: no ctx, no I/O. It yields the export's
// ParsedLine shape, so the email lines land in the same table under the same key (order id and
// ASIN). Amazon doesn't document these emails and changes their design, so the reading is
// deliberately narrow: a product counts only when an Amazon link names its ASIN, an order id is
// in the email, and the product sits before the email's total or its recommendations. Anything
// less yields no line, never a guessed one. The export stays the full record.
import { storeHost } from './cart.ts'
import { toMinor, type ParsedLine } from './csv.ts'

/** What an email says about its products: a new order, a shipment, or a cancellation. */
export type MailKind = 'ordered' | 'shipped' | 'cancelled'

/** The status an email's lines get, in the export's own words. */
export const KIND_STATUS: Record<MailKind, string> = {
  ordered: 'Ordered',
  shipped: 'Shipped',
  cancelled: 'Cancelled',
}

/** Amazon's senders whose emails are read: order confirmations, shipments and order updates. */
export const SENDERS = ['auto-confirm', 'shipment-tracking', 'order-update'] as const

/** The Gmail search for them on every Amazon store, within the last `days` days. */
export const mailQuery = (stores: readonly string[], days: number): string =>
  `{${stores.flatMap((s) => SENDERS.map((l) => `from:${l}@${s}`)).join(' ')}} newer_than:${String(days)}d`

/** The sender's address, when it is one of Amazon's order senders on an Amazon store. */
export const amazonSender = (from: string): { local: string; store: string } | null => {
  const address = (/<([^<>\s]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase()
  const at = address.lastIndexOf('@')
  if (at < 1) return null
  const local = address.slice(0, at)
  const domain = address.slice(at + 1)
  if (!(SENDERS as readonly string[]).includes(local) || storeHost(domain) === null) return null
  return { local, store: domain }
}

/**
 * An Authentication-Results value's clauses, split at ";", with its comments and quoted strings
 * dropped: those hold what the sender chose (the envelope sender, in the SPF comment and in
 * smtp.mailfrom), so text there must never read as a clause. Unbalanced quotes or parentheses
 * give no clauses at all.
 */
export const resultClauses = (value: string): string[] => {
  const clauses: string[] = []
  let clause = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < value.length; i += 1) {
    const c = value.charAt(i)
    if (quoted || depth > 0) {
      if (c === '\\') i += 1
      else if (quoted && c === '"') quoted = false
      else if (!quoted && c === '(') depth += 1
      else if (!quoted && c === ')') depth -= 1
      continue
    }
    if (c === '"') quoted = true
    else if (c === '(') depth = 1
    else if (c === ')') return []
    else if (c === ';') {
      clauses.push(clause)
      clause = ''
    } else clause += c
  }
  if (quoted || depth > 0) return []
  clauses.push(clause)
  return clauses.map((c) => c.replace(/\s+/g, ' ').trim()).filter((c) => c !== '')
}

/**
 * Whether Gmail itself vouched for the sender: the topmost Authentication-Results header is
 * Gmail's own (it adds it on receipt, above anything the sender wrote), and its one DMARC clause
 * says DMARC passed for the From domain. A spoofed "auto-confirm@amazon.com" fails this, so it
 * can't plant products in the owner's usual list.
 */
export const authenticated = (headers: readonly string[], store: string): boolean => {
  const top = headers[0]
  if (top === undefined) return false
  const clauses = resultClauses(top.toLowerCase())
  if (clauses[0] !== 'mx.google.com') return false
  const dmarc = clauses.filter((c) => c.startsWith('dmarc='))
  const words = dmarc.length === 1 ? (dmarc[0]?.split(' ') ?? []) : []
  return words[0] === 'dmarc=pass' && words.includes(`header.from=${store}`)
}

/** The kind of email, from its sender and subject; null for one the portal doesn't read. */
export const mailKind = (local: string, subject: string): MailKind | null => {
  const s = subject.trim()
  if (/\bcancell?ed\b|\bcancellation\b/i.test(s)) return 'cancelled'
  if (/^(?:delivered|arriving|out for delivery|delivery attempt)/i.test(s)) return null
  if (/\bshipped\b/i.test(s)) return 'shipped'
  if (local === 'auto-confirm' && /^ordered\b|\border\b/i.test(s)) return 'ordered'
  return null
}

// --- The HTML -----------------------------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  ndash: '–',
  mdash: '—',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  trade: '™',
  reg: '®',
  copy: '©',
  times: '×',
  euro: '€',
  pound: '£',
  yen: '¥',
}

const decodeEntities = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, e: string) => {
    if (e.startsWith('#')) {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1))
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    }
    return NAMED[e.toLowerCase()] ?? whole
  })

/** A fragment's words: tags out, entities decoded, white space collapsed. */
const textOf = (html: string): string =>
  decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim()

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag)
  return m === null ? null : decodeEntities(m[1] ?? m[2] ?? m[3] ?? '')
}

/**
 * The ASIN a link names, through Amazon's click-tracking redirects (gp/r.html?…&U=<the real
 * link>): the link is URL-decoded up to three times, and only an Amazon store's product path
 * counts (/dp/, /gp/product/, /gp/aw/d/).
 */
export const asinOf = (href: string): string | null => {
  let url = href
  for (let i = 0; i < 4; i += 1) {
    const m =
      /\bamazon\.[a-z.]{2,10}\/(?:[^\s"'?#]*?\/)?(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?![A-Za-z0-9])/.exec(
        url,
      )
    if (m?.[1] !== undefined) return m[1]
    let next: string
    try {
      next = decodeURIComponent(url)
    } catch {
      return null
    }
    if (next === url) return null
    url = next
  }
  return null
}

/** Amazon's order ids: 3 digits (or D and 2 digits for digital orders), 7, and 7. */
const ORDER_ID = /\b(?:\d{3}|D\d{2})-\d{7}-\d{7}\b/g

const orderIds = (s: string): string[] => [...s.matchAll(ORDER_ID)].map((m) => m[0])

/** Where the ordered products end: the total, once a product has been seen. */
const TOTAL = /\b(?:order total|grand total|total before tax|total for this order)\b/i
/** Where Amazon's suggestions start: nothing after one of these was ordered. */
const SUGGESTIONS =
  /\b(?:recommended for you|recommendations for you|customers (?:who|also) (?:bought|viewed)|related to (?:items|your)|inspired by your|you might (?:also )?like|top picks for you|deals (?:related|for you|inspired)|more items to consider|continue shopping)\b/i
/** A link's words that aren't a product name. */
const GENERIC =
  /^(?:buy it again|view (?:item|order|or (?:edit|manage) order|your orders?)|track (?:your )?package|write a (?:product )?review|return or replace items?|leave seller feedback|shop now|see details|manage (?:order|delivery))$/i

type Event =
  | { kind: 'text'; text: string }
  | { kind: 'link'; asin: string | null; ids: string[]; text: string; alts: string[] }

/** The HTML as words and links, in reading order; heads, styles and scripts left out. */
const events = (html: string): Event[] => {
  const clean = html
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(head|style|script|title)\b[\s\S]*?<\/\1\s*>/gi, ' ')
  const out: Event[] = []
  const link = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi
  let last = 0
  for (const m of clean.matchAll(link)) {
    const before = textOf(clean.slice(last, m.index))
    if (before !== '') out.push({ kind: 'text', text: before })
    const href = attr(m[1] ?? '', 'href') ?? ''
    const inner = m[2] ?? ''
    let decoded = href
    try {
      decoded = decodeURIComponent(decodeURIComponent(href))
    } catch {
      // A malformed escape: the href as it is.
    }
    const text = textOf(inner)
    out.push({
      kind: 'link',
      asin: asinOf(href),
      ids: orderIds(`${decoded} ${text}`),
      text,
      alts: [...inner.matchAll(/<img\b[^>]*>/gi)]
        .map((img) => (attr(img[0], 'alt') ?? '').replace(/\s+/g, ' ').trim())
        .filter((a) => a !== ''),
    })
    last = m.index + m[0].length
  }
  const after = textOf(clean.slice(last))
  if (after !== '') out.push({ kind: 'text', text: after })
  return out
}

const DOLLARS = (prefix: string) => new RegExp(`(?:${prefix})?\\$\\s?(\\d[\\d,]*(?:\\.\\d{1,2})?)`)
const EUROS = /€\s?(\d[\d.]*(?:,\d{1,2})?)|(\d[\d.]*(?:,\d{1,2})?)\s?€/

/**
 * The currency each Amazon store charges in, and how its prices are written. A store not listed
 * gets no price from an email; its export still has one.
 */
const MONEY: Record<string, { currency: string; symbol: RegExp }> = {
  'amazon.com': { currency: 'USD', symbol: DOLLARS('US') },
  'amazon.ca': { currency: 'CAD', symbol: DOLLARS('CDN|C') },
  'amazon.com.au': { currency: 'AUD', symbol: DOLLARS('AU|A') },
  'amazon.co.uk': { currency: 'GBP', symbol: /£\s?(\d[\d,]*(?:\.\d{1,2})?)/ },
  'amazon.de': { currency: 'EUR', symbol: EUROS },
  'amazon.fr': { currency: 'EUR', symbol: EUROS },
  'amazon.it': { currency: 'EUR', symbol: EUROS },
  'amazon.es': { currency: 'EUR', symbol: EUROS },
  'amazon.nl': { currency: 'EUR', symbol: EUROS },
  'amazon.co.jp': { currency: 'JPY', symbol: /[¥￥]\s?(\d[\d,]*)/ },
  'amazon.in': { currency: 'INR', symbol: /₹\s?(\d[\d,]*(?:\.\d{1,2})?)/ },
}

/** The first price in `text` before any total, in the store's currency; null when there is none. */
const priceIn = (text: string, store: string): { minor: number; currency: string } | null => {
  const money = MONEY[store]
  if (money === undefined) return null
  const m = money.symbol.exec(text.split(TOTAL)[0] ?? '')
  const raw = m?.[1] ?? m?.[2]
  if (raw === undefined) return null
  const minor = toMinor(raw, money.currency)
  return minor === null ? null : { minor, currency: money.currency }
}

const longest = (xs: readonly string[]): string =>
  xs.reduce((best, x) => (x.length > best.length ? x : best), '')

const QUANTITY = /\b(?:quantity|qty)\s*[:.]?\s*(\d{1,3})\b/i

/** One product in the email: its links and the words up to the next product. */
interface Block {
  asin: string
  orderId: string | null
  names: string[]
  alts: string[]
  words: string[]
}

export interface OrderEmail {
  /** The From header. */
  from: string
  subject: string
  /** The HTML body, or null when the email has none. */
  html: string | null
  /** When Gmail got it. */
  receivedAt: Date
}

export interface ParsedEmail {
  kind: MailKind | null
  /** The Amazon store it came from ("amazon.com"), or null when the sender isn't Amazon's. */
  store: string | null
  lines: ParsedLine[]
}

/**
 * The order lines an Amazon email names. The sender must already be checked (`authenticated`):
 * this reads only what the email says. Each product goes to the order id written nearest before
 * it, or the email's first order id; a product's quantity is its "Quantity: N" (1 when the email
 * doesn't say), its name the longest words linking to it, and its price, for a quantity of one,
 * the first price after it in the store's currency.
 */
export const parseOrderEmail = (email: OrderEmail): ParsedEmail => {
  const sender = amazonSender(email.from)
  if (sender === null) return { kind: null, store: null, lines: [] }
  const kind = mailKind(sender.local, email.subject)
  if (kind === null || email.html === null) return { kind, store: sender.store, lines: [] }

  const fallback = orderIds(email.subject)[0] ?? null
  const blocks: Block[] = []
  // Typed this way so TypeScript doesn't narrow it to null for the whole loop.
  let current = null as Block | null
  let lastId: string | null = null
  for (const ev of events(email.html)) {
    if (ev.kind === 'text') {
      // Once a product has been seen, the total or a row of suggestions ends the products.
      if (current !== null && (TOTAL.test(ev.text) || SUGGESTIONS.test(ev.text))) {
        current.words.push(ev.text)
        break
      }
      lastId = orderIds(ev.text).at(-1) ?? lastId
      current?.words.push(ev.text)
      continue
    }
    if (ev.asin === null) {
      lastId = ev.ids.at(-1) ?? lastId
      if (ev.text !== '' && !GENERIC.test(ev.text)) current?.words.push(ev.text)
      continue
    }
    if (current === null || current.asin !== ev.asin) {
      current = { asin: ev.asin, orderId: lastId, names: [], alts: [], words: [] }
      blocks.push(current)
    }
    if (ev.text !== '' && !GENERIC.test(ev.text)) current.names.push(ev.text)
    current.alts.push(...ev.alts)
  }

  const firstId = fallback ?? orderIds(email.html)[0] ?? null
  const status = KIND_STATUS[kind]
  const merged = new Map<string, ParsedLine>()
  for (const b of blocks) {
    const orderId = b.orderId ?? firstId
    if (orderId === null) continue
    const words = b.words.join(' ')
    const quantity = Number(QUANTITY.exec(words)?.[1] ?? '1')
    // A price beside a quantity above one may be the line's total, not one's: left out.
    const price = quantity === 1 ? priceIn(words, sender.store) : null
    const name = (longest(b.names) || longest(b.alts)).replace(/^["“']+|["”']+$/g, '').trim()
    const key = `${orderId}\u0000${b.asin}`
    const seen = merged.get(key)
    if (seen !== undefined) {
      if (seen.name === '' && name !== '') seen.name = name
      continue
    }
    merged.set(key, {
      orderId,
      orderedAt: email.receivedAt.toISOString(),
      asin: b.asin,
      name,
      quantity: Number.isInteger(quantity) && quantity >= 1 ? quantity : 1,
      unitPriceMinor: price?.minor ?? null,
      currency: price?.currency ?? null,
      status,
      website: sender.store,
    })
  }
  return { kind, store: sender.store, lines: [...merged.values()] }
}
