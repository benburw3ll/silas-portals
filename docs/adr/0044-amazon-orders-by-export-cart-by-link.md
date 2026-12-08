# 0044. Amazon: orders from the export, the cart by a link

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted; point 1 amended by [0051](0051-amazon-orders-from-the-owners-browser.md), point 2 by [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md) (the owner's Buy now places an order)
- Date: 2026-11-20
- Deciders: Benny (owner), drafted by Claude

## Context

The owner wants an Amazon portal that sees every Amazon order and fills the Amazon cart from what they usually buy ("I need 5 broccoli" goes to the broccoli they buy most), with a confirm before anything happens.

Amazon offers no API for a shopper's own order history or cart. What exists:

- Amazon's "Request your data" export (Privacy Central, "Your Orders"): a ZIP with `Retail.OrderHistory.N.csv`, one row per shipped item, with the order id, date, ASIN, product name, quantity and price, among columns the portal has no use for (addresses, payment, tracking). It takes days to arrive and is a snapshot.
- Amazon's add-to-cart form, `https://<store>/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`, which opens Amazon's own page where the shopper confirms the items go into their cart.
- Reading the signed-in order pages, or driving the site with the owner's session: against Amazon's terms, breaks without notice, and would need the owner's credentials or cookies in core.

## Decision

1. **Orders come only from the export.** The owner imports the CSV in the portal's widget (`amazon.import`, not a tool). The parser reads columns by name and keeps only the order id, date, ASIN, name, quantity, price of one and status; it never reads addresses, payment, tracking or gift columns. A re-import updates by (order id, ASIN) and never doubles.
2. **The cart is a link.** The portal keeps a basket of its own; `amazon.basketAdd` matches the owner's words to the product they ordered most and returns Amazon's add-to-cart link for the whole basket. The owner opens it and confirms on Amazon's page. The portal never signs in to Amazon, never holds an Amazon credential or cookie, and never buys.
3. **Matching is deterministic.** No AI call in the portal: Silas turns the words into `{ query, quantity }`, and `server/match.ts` matches words, plurals, prefixes and small typos, ranked by how many orders held the product.
4. **The basket's writes are `ask`** in the portal master: Silas says what it will add and waits for the owner's OK, and Amazon's page is the second confirm.
5. **Only Amazon's own hosts** go into a link (an allow-list in `server/cart.ts`).

## Consequences

- The order history is as fresh as the owner's last export; new orders need a new export. A later, automatic source (order-confirmation emails through a mail connection) can feed the same table.
- The add-to-cart form is documented by Amazon's older Product Advertising API pages, and its future is unknown. If Amazon drops it, each product's own page (`/dp/<ASIN>`) stays as the fallback, and the basket still says what to buy.
- Amazon Fresh and Whole Foods products may not go into the standard cart through the form.
- The tables hold what the owner bought and paid: class `finance`.

## Alternatives considered

- **Scraping the signed-in order pages or a headless browser with the owner's session:** against Amazon's terms, fragile, and puts a credential in core.
- **The app placing the order:** never; buying is the owner's alone.
- **An AI call to match words to products:** costs against the caps for what a word match does well, and Silas already reads the owner's words.
