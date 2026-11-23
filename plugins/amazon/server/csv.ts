// Reads the "Your Orders" CSV from Amazon's Request-your-data export (Retail.OrderHistory.N.csv).
// Pure: no ctx, no I/O. Columns are matched by name, never by position, since Amazon has changed
// the layout over time. Only what the portal keeps is read: never addresses, payment, tracking or
// gift details. The older "order history report" shape (Title, ASIN/ISBN, Purchase Price Per Unit)
// is read too.

/** One order line as read from the export, before it is stored. */
export interface ParsedLine {
  orderId: string
  /** UTC ISO time the order was placed. */
  orderedAt: string
  asin: string
  name: string
  quantity: number
  /** The price of one in minor units (cents), or null. */
  unitPriceMinor: number | null
  currency: string | null
  status: string | null
  /** The Website column ("Amazon.com"), or null. */
  website: string | null
  /** What the line cost in all (the export's Total Owed: tax and shipping in), or null. */
  totalMinor: number | null
  /**
   * The local-market store an order page's link named (#1131), checked by the page reader; the
   * export never says, so it leaves this out.
   */
  almBrand?: string | null
}

export interface ParseResult {
  /** One per (orderId, asin): duplicates within the file are merged, quantities summed. */
  lines: ParsedLine[]
  /** Rows that could not be read (no order id, ASIN or date). */
  skipped: number
}

/** The byte-order mark Excel and Amazon's export may put first. */
const BOM = String.fromCharCode(0xfeff)

const NOT_ORDERS = 'This is not an Amazon orders CSV: it has no ASIN or Order ID column.'

/**
 * RFC 4180 records: a quoted field may hold commas, doubled quotes and line breaks; CRLF or LF
 * ends a record. Lenient where the RFC is strict (an unclosed quote runs to the end of the text).
 */
const readRecords = (text: string): string[][] => {
  const records: string[][] = []
  let record: string[] = []
  const n = text.length
  const isEnd = (c: string): boolean => c === ',' || c === '\n' || c === '\r'
  let i = 0
  while (i < n) {
    let field = ''
    if (text.charAt(i) === '"') {
      i += 1
      let closed = false
      while (!closed) {
        const q = text.indexOf('"', i)
        if (q < 0) {
          field += text.slice(i)
          i = n
          closed = true
        } else if (text.charAt(q + 1) === '"') {
          field += text.slice(i, q + 1)
          i = q + 2
        } else {
          field += text.slice(i, q)
          i = q + 1
          closed = true
        }
      }
      // Stray text between the closing quote and the separator is kept, as lenient readers do.
      while (i < n && !isEnd(text.charAt(i))) {
        field += text.charAt(i)
        i += 1
      }
    } else {
      let j = i
      while (j < n && !isEnd(text.charAt(j))) j += 1
      field = text.slice(i, j)
      i = j
    }
    record.push(field)
    if (i >= n) break
    const sep = text.charAt(i)
    i += 1
    if (sep === ',') {
      if (i >= n) record.push('')
      continue
    }
    if (sep === '\r' && text.charAt(i) === '\n') i += 1
    records.push(record)
    record = []
  }
  if (record.length > 0) records.push(record)
  return records
}

const headerKey = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** The first of `names` the header has, or -1. */
const column = (header: readonly string[], ...names: string[]): number => {
  for (const name of names) {
    const at = header.indexOf(headerKey(name))
    if (at >= 0) return at
  }
  return -1
}

/** A trimmed cell, or null when it is empty or Amazon's "Not Available" / "Not Applicable". */
const cell = (row: readonly string[], at: number): string | null => {
  if (at < 0) return null
  const v = (row[at] ?? '').trim()
  if (v === '' || /^not (?:available|applicable)$/i.test(v)) return null
  return v
}

/** Ends in Z, an offset or GMT/UTC: the text names its own zone. */
const HAS_ZONE = /(?:z|[+-]\d{2}:?\d{2}|gmt|utc)$/i

/**
 * A date as a UTC ISO time: ISO times as written; a bare date ("08/12/2023", "08/12/23",
 * "2023-08-12") as UTC noon, so it stays on that day for an owner anywhere from UTC-11 to UTC+11;
 * month first unless the first number can't be a month; any other date Date can read, with the
 * clock as written read as UTC, so the result never depends on the machine's zone.
 */
const toIso = (raw: string): string | null => {
  const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/.exec(raw)
  if (slash !== null) {
    let month = Number(slash[1])
    let day = Number(slash[2])
    if (month > 12 && day <= 12) [month, day] = [day, month]
    const yy = slash[3] ?? ''
    const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy)
    const at = new Date(Date.UTC(year, month - 1, day, 12))
    if (at.getUTCMonth() !== month - 1 || at.getUTCDate() !== day) return null
    return at.toISOString()
  }
  const t = Date.parse(raw)
  if (Number.isNaN(t)) return null
  // A bare ISO date parses as UTC midnight: move it to noon, like the slashed form.
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return new Date(t + 12 * 3_600_000).toISOString()
  if (HAS_ZONE.test(raw)) return new Date(t).toISOString()
  const local = new Date(t)
  return new Date(
    Date.UTC(
      local.getFullYear(),
      local.getMonth(),
      local.getDate(),
      local.getHours(),
      local.getMinutes(),
      local.getSeconds(),
      local.getMilliseconds(),
    ),
  ).toISOString()
}

/** How many minor digits a currency has: 2 for USD, 0 for JPY, 3 for KWD; 2 when unknown. */
const minorDigits = (currency: string | null): number => {
  if (currency === null) return 2
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    )
  } catch {
    return 2
  }
}

/**
 * Money in the currency's minor units: "$12.99" USD -> 1299, "1,299.00" -> 129900, "1,500" JPY
 * -> 1500. Null when there is no number.
 */
export const toMinor = (raw: string | null, currency: string | null): number | null => {
  const hundredths = toHundredths(raw)
  if (hundredths === null) return null
  const digits = minorDigits(currency)
  return digits === 2 ? hundredths : Math.round(hundredths * 10 ** (digits - 2))
}

/**
 * Money as hundredths of the unit: "$12.99" -> 1299, "1,299.00" -> 129900, "12,99" and
 * "1.234,56" (a comma decimal mark) too. Null when there is no number.
 */
const toHundredths = (raw: string | null): number | null => {
  if (raw === null) return null
  let s = raw.replace(/[^\d.,]/g, '')
  if (!/\d/.test(s)) return null
  // A comma followed by one or two digits at the end is the decimal mark.
  s = /,\d{1,2}$/.test(s) ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  const m = /^(\d*)(?:\.(\d*))?$/.exec(s)
  if (m === null) return null
  const whole = Number(m[1] === undefined || m[1] === '' ? '0' : m[1])
  const frac = (m[2] ?? '').padEnd(3, '0')
  const roundUp = Number(frac.charAt(2)) >= 5 ? 1 : 0
  return whole * 100 + Number(frac.slice(0, 2)) + roundUp
}

const toQuantity = (raw: string | null): number => {
  const q = Number(raw ?? '')
  return Number.isInteger(q) && q >= 1 ? q : 1
}

/** Throws an Error whose message says what is wrong when the text is not an orders CSV. */
export const parseOrderCsv = (text: string): ParseResult => {
  const records = readRecords(text.startsWith(BOM) ? text.slice(1) : text).filter((r) =>
    r.some((f) => f.trim() !== ''),
  )
  const header = (records[0] ?? []).map(headerKey)
  const col = {
    orderId: column(header, 'Order ID', 'Website Order ID'),
    asin: column(header, 'ASIN', 'ASIN/ISBN'),
    date: column(header, 'Order Date'),
    name: column(header, 'Product Name', 'Title'),
    quantity: column(header, 'Quantity'),
    price: column(header, 'Unit Price', 'Purchase Price Per Unit'),
    currency: column(header, 'Currency'),
    status: column(header, 'Order Status'),
    website: column(header, 'Website'),
    total: column(header, 'Total Owed'),
  }
  if (col.orderId < 0 || col.asin < 0) throw new Error(NOT_ORDERS)

  const merged = new Map<string, ParsedLine>()
  let skipped = 0
  for (const row of records.slice(1)) {
    const orderId = cell(row, col.orderId)
    const asin = cell(row, col.asin)?.toUpperCase() ?? null
    const date = cell(row, col.date)
    const orderedAt = date === null ? null : toIso(date)
    const name = cell(row, col.name)
    if (
      orderId === null ||
      asin === null ||
      !/^[A-Z0-9]{10}$/.test(asin) ||
      orderedAt === null ||
      name === null
    ) {
      skipped += 1
      continue
    }
    const quantity = toQuantity(cell(row, col.quantity))
    const currency = cell(row, col.currency)?.toUpperCase() ?? null
    const unitPriceMinor = toMinor(cell(row, col.price), currency)
    const status = cell(row, col.status)
    const website = cell(row, col.website)
    const totalMinor = toMinor(cell(row, col.total), currency)
    // Amazon writes one row per shipment item: the same item in one order is one line.
    const key = `${orderId}\u0000${asin}`
    const seen = merged.get(key)
    if (seen === undefined) {
      merged.set(key, {
        orderId,
        orderedAt,
        asin,
        name,
        quantity,
        unitPriceMinor,
        currency,
        status,
        website,
        totalMinor,
      })
    } else {
      seen.quantity += quantity
      seen.unitPriceMinor ??= unitPriceMinor
      seen.currency ??= currency
      seen.status ??= status
      seen.website ??= website
      if (totalMinor !== null) seen.totalMinor = (seen.totalMinor ?? 0) + totalMinor
    }
  }
  return { lines: [...merged.values()], skipped }
}
