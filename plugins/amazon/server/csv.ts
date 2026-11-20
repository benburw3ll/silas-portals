// Reads the "Your Orders" CSV from Amazon's Request-your-data export (Retail.OrderHistory.N.csv).
// Pure: no ctx, no I/O. Columns are matched by name, never by position, since Amazon has changed
// the layout over time. Only what the portal keeps is read: never addresses, payment or tracking.
// STUB from the lead: the lib lane replaces the body; the signatures stay.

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
}

export interface ParseResult {
  /** One per (orderId, asin): duplicates within the file are merged, quantities summed. */
  lines: ParsedLine[]
  /** Rows that could not be read (no order id, ASIN or date). */
  skipped: number
}

/** Throws an Error whose message says what is wrong when the text is not an orders CSV. */
export const parseOrderCsv = (text: string): ParseResult => {
  const [head = '', ...rows] = text.replace(/^﻿/, '').split(/\r?\n/)
  const cols = head.split(',').map((c) => c.trim())
  const at = (name: string) => cols.indexOf(name)
  if (at('ASIN') < 0 || at('Order ID') < 0) throw new Error('This is not an Amazon orders CSV.')
  const lines: ParsedLine[] = []
  let skipped = 0
  for (const row of rows) {
    if (row.trim() === '') continue
    const f = row.split(',')
    const asin = f[at('ASIN')] ?? ''
    const orderId = f[at('Order ID')] ?? ''
    const date = new Date(f[at('Order Date')] ?? '')
    if (asin === '' || orderId === '' || Number.isNaN(date.getTime())) {
      skipped += 1
      continue
    }
    lines.push({
      orderId,
      orderedAt: date.toISOString(),
      asin,
      name: f[at('Product Name')] ?? asin,
      quantity: Number(f[at('Quantity')] ?? '1') || 1,
      unitPriceMinor: null,
      currency: null,
      status: null,
      website: null,
    })
  }
  return { lines, skipped }
}
