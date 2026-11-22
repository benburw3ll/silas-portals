import { describe, expect, it } from 'vitest'
import { parseOrderCsv } from '../server/csv.ts'

// The export's header as Amazon writes it today; every value below is invented.
const HEADER = [
  'Website',
  'Order ID',
  'Order Date',
  'Purchase Order Number',
  'Currency',
  'Unit Price',
  'Unit Price Tax',
  'Shipping Charge',
  'Total Discounts',
  'Total Owed',
  'Shipment Item Subtotal',
  'Shipment Item Subtotal Tax',
  'ASIN',
  'Product Condition',
  'Quantity',
  'Payment Instrument Type',
  'Order Status',
  'Shipment Status',
  'Ship Date',
  'Shipping Option',
  'Shipping Address',
  'Billing Address',
  'Carrier Name & Tracking Number',
  'Product Name',
  'Gift Message',
  'Gift Sender Name',
  'Gift Recipient Contact Details',
  'Item Serial Number',
]

/** One row: the named cells as given (already quoted where a test wants it), the rest "Not Available". */
const row = (cells: Record<string, string>): string =>
  HEADER.map((h) => cells[h] ?? 'Not Available').join(',')

const csv = (...rows: string[]): string => [HEADER.join(','), ...rows].join('\r\n')

const line = (over: Record<string, string> = {}): string =>
  row({
    Website: 'Amazon.com',
    'Order ID': '100-0000001-0000001',
    'Order Date': '2023-08-12T20:23:53Z',
    Currency: 'USD',
    'Unit Price': '3.49',
    ASIN: 'B000000001',
    Quantity: '1',
    'Order Status': 'Closed',
    'Product Name': 'Example Organic Broccoli Crowns, 12 oz',
    ...over,
  })

describe('parseOrderCsv', () => {
  it('reads quoted commas, doubled quotes and line breaks, CRLF and a BOM', () => {
    const text = `${String.fromCharCode(0xfeff)}${csv(
      line({
        'Product Name': '"Example ""Crunchy"" Granola, Honey,\nOats, 12 oz"',
        ASIN: 'b000000002',
        'Shipping Address': '"1 Example Street, Sample Town"',
      }),
    )}\r\n`
    expect(parseOrderCsv(text)).toEqual({
      lines: [
        {
          orderId: '100-0000001-0000001',
          orderedAt: '2023-08-12T20:23:53.000Z',
          asin: 'B000000002',
          name: 'Example "Crunchy" Granola, Honey,\nOats, 12 oz',
          quantity: 1,
          unitPriceMinor: 349,
          currency: 'USD',
          status: 'Closed',
          website: 'Amazon.com',
          totalMinor: null,
        },
      ],
      skipped: 0,
    })
  })

  it('reads money and dates in the shapes Amazon uses, and Not Available as null', () => {
    const { lines } = parseOrderCsv(
      csv(
        line({ ASIN: 'B000000001', 'Unit Price': '$12.99' }),
        line({ ASIN: 'B000000002', 'Unit Price': '"1,299.00"' }),
        line({ ASIN: 'B000000003', 'Unit Price': 'Not Available', Currency: 'Not Applicable' }),
        line({ ASIN: 'B000000004', 'Unit Price': '', 'Order Date': '08/12/2023' }),
      ),
    )
    expect(lines.map((l) => [l.unitPriceMinor, l.currency])).toEqual([
      [1299, 'USD'],
      [129900, 'USD'],
      [null, null],
      [null, 'USD'],
    ])
    expect(lines[3]?.orderedAt).toBe('2023-08-12T12:00:00.000Z')
  })

  it('merges one item shipped in several rows, and counts the rows it cannot read', () => {
    const result = parseOrderCsv(
      csv(
        line({ Quantity: '2' }),
        line({ Quantity: '3' }),
        line({ 'Order ID': '100-0000002-0000002', Quantity: '0' }),
        line({ ASIN: 'NOT-AN-ASIN' }),
        line({ 'Product Name': '  ' }),
        line({ 'Order Date': 'someday' }),
        line({ 'Order ID': 'Not Available' }),
        '',
      ),
    )
    expect(result.lines.map((l) => [l.orderId, l.quantity])).toEqual([
      ['100-0000001-0000001', 5],
      ['100-0000002-0000002', 1],
    ])
    expect(result.skipped).toBe(4)
  })

  it('reads the older order history report by its column names', () => {
    const text = [
      'Order Date,Order ID,Title,Category,ASIN/ISBN,Purchase Price Per Unit,Quantity',
      '01/15/19,100-0000003-0000003,Example Paper Towels,Home,B000000005,$8.50,2',
    ].join('\n')
    expect(parseOrderCsv(text).lines).toEqual([
      {
        orderId: '100-0000003-0000003',
        orderedAt: '2019-01-15T12:00:00.000Z',
        asin: 'B000000005',
        name: 'Example Paper Towels',
        quantity: 2,
        unitPriceMinor: 850,
        currency: null,
        status: null,
        website: null,
        totalMinor: null,
      },
    ])
  })

  it('says so when the text is not an orders CSV', () => {
    const message = 'This is not an Amazon orders CSV: it has no ASIN or Order ID column.'
    expect(() => parseOrderCsv('Date,Weight\n2023-08-12,70.1\n')).toThrow(message)
    expect(() => parseOrderCsv('')).toThrow(message)
  })
})
