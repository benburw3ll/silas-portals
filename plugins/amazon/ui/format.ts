// How the Amazon widget writes money, days and counts, and how it cuts a big orders CSV into
// pieces core takes one call at a time. No React here, so the tests can call these directly.

/** Money as the contract has it: minor units and a currency code, or null. */
export interface Money {
  minor: number
  currency: string
}

/** "$3.49" from { minor: 349, currency: 'USD' }; "--" with no price. */
export function money(price: Money | null): string {
  if (price === null) return '--'
  try {
    const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: price.currency })
    // A currency's own minor digits: 2 for USD, 0 for JPY.
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2
    return format.format(price.minor / 10 ** digits)
  } catch {
    return `${(price.minor / 100).toFixed(2)} ${price.currency}`
  }
}

/** A time stamp as a date in the owner's time zone, or the machine's when it isn't known yet. */
export function dateText(
  iso: string,
  timeZone: string | undefined,
  options: Intl.DateTimeFormatOptions,
): string {
  const at = new Date(iso)
  try {
    return at.toLocaleDateString('en-US', {
      ...options,
      ...(timeZone === undefined ? {} : { timeZone }),
    })
  } catch {
    // A time zone the browser doesn't know: the machine's own, rather than no widget.
    return at.toLocaleDateString('en-US', options)
  }
}

/** "Nov 3, 2026". */
export const dayOf = (iso: string, timeZone: string | undefined) =>
  dateText(iso, timeZone, { month: 'short', day: 'numeric', year: 'numeric' })

/** "Nov 2026". */
export const monthOf = (iso: string, timeZone: string | undefined) =>
  dateText(iso, timeZone, { month: 'short', year: 'numeric' })

/** "1 order", "5 orders". */
export const counted = (n: number, one: string, many: string) =>
  `${String(n)} ${n === 1 ? one : many}`

/** Today's date (YYYY-MM-DD) in the owner's time zone, or the machine's when it isn't known. */
export function todayIn(timeZone: string | undefined, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-CA', timeZone === undefined ? {} : { timeZone }).format(now)
  } catch {
    return new Intl.DateTimeFormat('en-CA').format(now)
  }
}

const DAY_MS = 86_400_000
const noon = (day: string) => new Date(`${day}T12:00:00.000Z`)
const daysBetween = (from: string, to: string) =>
  Math.round((noon(to).getTime() - noon(from).getTime()) / DAY_MS)

/** An order's status in plain words, for a row with no day. */
export const STATUS_WORDS: Record<string, string> = {
  ordered: 'Ordered',
  shipped: 'Shipped',
  'out-for-delivery': 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  returned: 'Returned',
  unknown: 'On the way',
}

/**
 * An order's chip: its status in plain words and its tone. An order whose status isn't known is
 * "On the way" only while the day Amazon named is still to come; else nothing is claimed of it.
 */
export function statusChip(
  order: { status: string; expectedDay: string | null },
  today: string,
): { text: string; tone: 'good' | 'info' | 'neutral' } {
  if (order.status === 'unknown' && (order.expectedDay === null || order.expectedDay < today)) {
    return { text: 'Status unknown', tone: 'neutral' }
  }
  const tone =
    order.status === 'delivered' || order.status === 'out-for-delivery'
      ? 'good'
      : order.status === 'cancelled' || order.status === 'returned'
        ? 'neutral'
        : 'info'
  return { text: STATUS_WORDS[order.status] ?? order.status, tone }
}

/** How a row says when an order comes, and its colour rule: green, amber or plain. */
export interface When {
  text: string
  tone: 'good' | 'warn' | null
  done: boolean
}

/**
 * "Today", "Tomorrow", a weekday, a date, or Amazon's status when there is no day. Out for
 * delivery is green; a day that has passed is amber; a delivered order carries a tick.
 */
export function whenOf(order: { status: string; expectedDay: string | null }, today: string): When {
  if (order.status === 'delivered') return { text: 'Delivered', tone: null, done: true }
  const tone = order.status === 'out-for-delivery' ? 'good' : null
  if (order.expectedDay === null) {
    return { text: STATUS_WORDS[order.status] ?? 'On the way', tone, done: false }
  }
  const days = daysBetween(today, order.expectedDay)
  const day = noon(order.expectedDay)
  if (days < 0) {
    const on = day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
    return { text: `Expected ${on}`, tone: 'warn', done: false }
  }
  if (days === 0) return { text: 'Today', tone, done: false }
  if (days === 1) return { text: 'Tomorrow', tone, done: false }
  if (days < 7) {
    return {
      text: day.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }),
      tone,
      done: false,
    }
  }
  const on = day.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return { text: on, tone, done: false }
}

/** "09:40": a time of day in the owner's time zone. */
export function clockOf(iso: string, timeZone: string | undefined): string {
  const opts: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hour12: false }
  try {
    return new Date(iso).toLocaleTimeString('en-GB', { ...opts, ...(timeZone ? { timeZone } : {}) })
  } catch {
    return new Date(iso).toLocaleTimeString('en-GB', opts)
  }
}

/** "about $12.40" for the lines with a price, in the first priced line's currency; null for none. */
export function estimateOf(
  lines: readonly { quantity: number; price: Money | null }[],
): Money | null {
  const priced = lines.filter((l) => l.price !== null)
  const currency = priced[0]?.price?.currency
  if (currency === undefined) return null
  const minor = priced
    .filter((l) => l.price?.currency === currency)
    .reduce((n, l) => n + (l.price?.minor ?? 0) * l.quantity, 0)
  return { minor, currency }
}

/** A file over this many bytes goes to core in pieces: one call per piece. */
export const PIECE_BYTES = 4 * 1024 * 1024

const QUOTE = 0x22
const NEWLINE = 0x0a
const RETURN = 0x0d
const COMMA = 0x2c

/** The field at `index` of one CSV row, unquoted; '' when the row is shorter. */
const field = (row: string, index: number): string => {
  let at = 0
  let quoted = false
  let value = ''
  for (let i = 0; i < row.length; i++) {
    const c = row.charCodeAt(i)
    if (c === QUOTE) quoted = !quoted
    else if (c === COMMA && !quoted) {
      if (at === index) return value
      at += 1
      value = ''
    } else if (at === index && c !== NEWLINE && c !== RETURN) value += row.charAt(i)
  }
  return at === index ? value : ''
}

/**
 * Cuts a CSV into pieces of at most about `maxChars` characters, each starting with the header
 * row, so each piece is a CSV of its own. It cuts only at a line end outside quotes, since a
 * quoted field may hold line breaks; a doubled quote inside a field flips the state twice, so it
 * needs no special case. Every row of one order goes in the same piece (by the Order ID column),
 * so the server can merge an order's shipment rows: split across two pieces, the second would
 * overwrite the first's quantity. An order longer than the limit goes alone. Text under the limit
 * comes back whole.
 */
export function splitCsv(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const rows: string[] = []
  let start = 0
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    if (c === QUOTE) quoted = !quoted
    else if (c === NEWLINE && !quoted) {
      rows.push(text.slice(start, i + 1))
      start = i + 1
    }
  }
  if (start < text.length) rows.push(text.slice(start))
  const [header = '', ...body] = rows
  const names = header
    .replace(/^\uFEFF/, '')
    .trim()
    .split(',')
    .map((h) => h.replace(/"/g, '').trim())
  const idAt = names.findIndex((h) => h === 'Order ID' || h === 'Website Order ID')
  // Rows grouped by order, in the order each order first appears.
  const orders = new Map<string, string>()
  body.forEach((row, i) => {
    const key = idAt < 0 ? String(i) : field(row, idAt) || String(i)
    orders.set(key, (orders.get(key) ?? '') + row)
  })
  const pieces: string[] = []
  let current = ''
  for (const group of orders.values()) {
    if (current !== '' && header.length + current.length + group.length > maxChars) {
      pieces.push(header + current)
      current = ''
    }
    current += group
  }
  if (current !== '' || pieces.length === 0) pieces.push(header + current)
  return pieces
}
