// Amazon's order emails, read (ADR-0045): synthetic emails only, built the way Amazon's are
// (click-tracking redirects around /dp/ links, an image link and a title link per product, a
// total, then suggestions). Invented products and order ids.
import { describe, expect, it } from 'vitest'
import { amazonSender, asinOf, authenticated, mailQuery, parseOrderEmail } from '../server/mail.ts'
import { confirmation, gmailAuth, orderRow, page, product, track } from './emails.ts'

const AT = new Date('2026-02-03T18:30:00.000Z')
const FROM = '"Amazon.com" <auto-confirm@amazon.com>'

const CONFIRMATION = confirmation(
  '111-0000001-0000001',
  product('B0BROCCO01', 'Example Organic Broccoli Crowns 12 oz', 3, '$3.49'),
  product('B0OATMILK1', 'Example Oat Milk Original 64 fl oz', 1, '$4.29'),
)

describe("reading Amazon's order emails", () => {
  it('reads each product once, before the total, with its order id, quantity and price', () => {
    const got = parseOrderEmail({
      from: FROM,
      subject: 'Ordered: "Example Organic Broccoli…" and 1 more item',
      html: CONFIRMATION,
      receivedAt: AT,
    })
    expect(got.kind).toBe('ordered')
    expect(got.lines).toEqual([
      {
        orderId: '111-0000001-0000001',
        orderedAt: AT.toISOString(),
        asin: 'B0BROCCO01',
        name: 'Example Organic Broccoli Crowns 12 oz',
        quantity: 3,
        // A price beside a quantity above one may be the line's total: left out.
        unitPriceMinor: null,
        currency: null,
        status: 'Ordered',
        website: 'amazon.com',
      },
      {
        orderId: '111-0000001-0000001',
        orderedAt: AT.toISOString(),
        asin: 'B0OATMILK1',
        name: 'Example Oat Milk Original 64 fl oz',
        quantity: 1,
        unitPriceMinor: 429,
        currency: 'USD',
        status: 'Ordered',
        website: 'amazon.com',
      },
    ])
  })

  it('gives each product the order written before it, or the subject’s, and reads none without one', () => {
    const two = parseOrderEmail({
      from: FROM,
      subject: 'Your Amazon.com order',
      html: page(
        orderRow('111-0000002-0000002'),
        product('B0BROCCO01', 'Example Broccoli', 1, '$3.49'),
        orderRow('111-0000003-0000003'),
        product('B0OATMILK1', 'Example Oat Milk', 2, '$8.58'),
      ),
      receivedAt: AT,
    })
    expect(two.lines.map((l) => [l.orderId, l.asin, l.quantity])).toEqual([
      ['111-0000002-0000002', 'B0BROCCO01', 1],
      ['111-0000003-0000003', 'B0OATMILK1', 2],
    ])
    const bare = page(product('B0BROCCO01', 'Example Broccoli', 1, '$3.49'))
    const fromSubject = parseOrderEmail({
      from: FROM,
      subject: 'Your Amazon.com order #111-0000009-0000009',
      html: bare,
      receivedAt: AT,
    })
    expect(fromSubject.lines.map((l) => l.orderId)).toEqual(['111-0000009-0000009'])
    expect(
      parseOrderEmail({ from: FROM, subject: 'Your order', html: bare, receivedAt: AT }).lines,
    ).toEqual([])
  })

  it('reads shipments and cancellations, and skips delivery news and strangers', () => {
    const html = page(
      orderRow('111-0000001-0000001'),
      product('B0BROCCO01', 'Example Broccoli', 1, '$3.49'),
    )
    const read = (from: string, subject: string) =>
      parseOrderEmail({ from, subject, html, receivedAt: AT })
    const ship = 'Amazon <shipment-tracking@amazon.com>'
    expect(read(ship, 'Shipped: "Example Broccoli"').lines[0]?.status).toBe('Shipped')
    expect(read(FROM, 'Your order has been canceled').lines[0]?.status).toBe('Cancelled')
    expect(read(ship, 'Delivered: "Example Broccoli"')).toMatchObject({ kind: null, lines: [] })
    expect(read('Deals <store-news@amazon.com>', 'Ordered: x').lines).toEqual([])
    expect(read('auto-confirm@amazon.com.example.net', 'Ordered: x').lines).toEqual([])
  })

  it('trusts a sender only when Gmail says DMARC passed for its own domain', () => {
    expect(amazonSender(FROM)).toEqual({ local: 'auto-confirm', store: 'amazon.com' })
    expect(amazonSender('auto-confirm@amaz0n.com')).toBeNull()
    expect(authenticated([gmailAuth('amazon.com')], 'amazon.com')).toBe(true)
    expect(authenticated([gmailAuth('amazon.com', 'fail')], 'amazon.com')).toBe(false)
    expect(authenticated([gmailAuth('example.com')], 'amazon.com')).toBe(false)
    expect(
      authenticated(['relay.example.net; dmarc=pass header.from=amazon.com'], 'amazon.com'),
    ).toBe(false)
    expect(authenticated([], 'amazon.com')).toBe(false)
    // The envelope sender is the sender's to choose, and Gmail writes it in the SPF comment and
    // in smtp.mailfrom: a fake clause there never counts, however it is quoted or bracketed.
    const forged = (sender: string) =>
      `mx.google.com; spf=pass (google.com: domain of ${sender} designates 192.0.2.1 as permitted sender) smtp.mailfrom=${sender}; dmarc=fail (p=QUARANTINE) header.from=amazon.com`
    for (const sender of [
      'x.dmarc=pass.header.from=amazon.com@attacker.example',
      '"x dmarc=pass header.from=amazon.com"@attacker.example',
      '"a;dmarc=pass header.from=amazon.com x"@attacker.example',
      '"x;dmarc=pass header.from=amazon.com("@attacker.example',
    ]) {
      expect(authenticated([forged(sender)], 'amazon.com')).toBe(false)
    }
  })

  it('finds an ASIN through the redirect, only on an Amazon store, and searches every store', () => {
    expect(asinOf(track('B0BROCCO01').replace(/&amp;/g, '&'))).toBe('B0BROCCO01')
    expect(asinOf('https://www.amazon.co.uk/gp/product/B0OATMILK1/ref=x')).toBe('B0OATMILK1')
    expect(asinOf('https://shop.example.com/dp/B0BROCCO01')).toBeNull()
    expect(asinOf('https://www.amazon.com/gp/css/your-orders')).toBeNull()
    const q = mailQuery(['amazon.com', 'amazon.ca'], 90)
    expect(q).toContain('from:auto-confirm@amazon.com from:shipment-tracking@amazon.com')
    expect(q).toContain('from:order-update@amazon.ca')
    expect(q.endsWith('} newer_than:90d')).toBe(true)
  })
})
