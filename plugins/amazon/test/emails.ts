// Synthetic Amazon order emails for the tests (ADR-0046), built the way Amazon's are: a
// click-tracking redirect around each /dp/ link, an image link and a title link per product, the
// quantity and price under it, then a total and suggestions. Invented products and order ids.

/** Amazon's click-tracking redirect around a product page, as it sits in an href. */
export const track = (asin: string, slug = 'Example-Product') =>
  `https://www.amazon.com/gp/r.html?C=FAKE&amp;T=C&amp;U=${encodeURIComponent(
    `https://www.amazon.com/${slug}/dp/${asin}?ref_=pe_0000_000`,
  )}&amp;ref_=pe_0000`

/** One product: the image link (its alt cut short), the title link, the quantity and price. */
export const product = (asin: string, name: string, quantity: number, price: string) =>
  `<tr><td><a href="${track(asin)}"><img alt="${name.slice(0, 20)}…" src="cid:x"></a></td>` +
  `<td><a href="${track(asin)}">${name}</a><br>Quantity: ${String(quantity)}<br>${price}</td></tr>`

/** An order's heading, its id linking to the order's page. */
export const orderRow = (id: string) =>
  `<tr><td>Order # <a href="https://www.amazon.com/gp/r.html?U=${encodeURIComponent(
    `https://www.amazon.com/gp/css/order-details?orderID=${id}`,
  )}">${id}</a></td></tr>`

/** The whole email around some rows. */
export const page = (...rows: string[]) =>
  `<html><head><style>td{color:#111}</style><title>Your order</title></head><body><table>` +
  `<tr><td><a href="https://www.amazon.com/ref=pe_logo"><img alt="Amazon.com" src="cid:l"></a></td></tr>` +
  `<tr><td>Thanks for your order!</td></tr>${rows.join('')}` +
  `<tr><td><a href="https://www.amazon.com/gp/css/your-orders">View or edit order</a></td></tr>` +
  `</table></body></html>`

/** One order's confirmation: its products, the total, then a suggestion that was never ordered. */
export const confirmation = (orderId: string, ...products: string[]) =>
  page(
    orderRow(orderId),
    ...products,
    '<tr><td>Order Total: $14.76</td></tr>',
    '<tr><td>Recommended for you</td></tr>',
    `<tr><td><a href="${track('B0NOTBOUG1')}">Example Gadget Nobody Ordered</a> $19.99</td></tr>`,
  )

/** Gmail's own Authentication-Results header for a sender's domain. */
export const gmailAuth = (domain: string, dmarc: 'pass' | 'fail' = 'pass') =>
  `mx.google.com;\r\n       dkim=pass header.i=@${domain}; spf=pass smtp.mailfrom=bounces.${domain}; dmarc=${dmarc} (p=QUARANTINE) header.from=${domain}`
