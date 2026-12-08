# 0051. Amazon: orders from the owner's own browser; the Gmail connection goes

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted in part: reading the order pages waits on the owner (see Found on the first look); point 2 amended by [0052](0052-the-browser-link-may-read-a-drawn-page.md) and [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md)
- Date: 2026-11-22
- Deciders: Benny (owner: redo the Amazon portal without the mailbox, from Amazon's own order pages in the owner's own browser); drafted by Claude from the issues #1014 to #1020
- Supersedes: [0047](0047-amazon-orders-from-gmail.md). Amends [0044](0044-amazon-orders-by-export-cart-by-link.md) (its point 1 and the line "never reads its pages").

## Context

The Amazon portal has two sources of orders and neither gives a fresh one.

- **The export** (ADR-0044) takes days to arrive and is a snapshot.
- **The order emails** (ADR-0047) stopped naming products on 2026-07-08: Amazon now writes a category label such as "1 Essentials item" where the product name, quantity and price were. `parseOrderEmail()` needs a product link with an ASIN, a name and an order id, so the first check on a real mailbox read its order emails and found no order lines. ADR-0047's own consequence, "a redesign shows as checks that add nothing", is what happened. The change was reported publicly ([9to5Mac, 2026-07-20](https://9to5mac.com/2026/07/20/amazon-just-broke-one-of-apple-wallets-best-recent-features/)), and a project that read these emails dropped Amazon; Amazon's reply there says the change cannot be reverted and has no setting ([evanpurkhiser/email-to-lunchmoney#7](https://github.com/evanpurkhiser/email-to-lunchmoney/issues/7)).

What was looked at on 2026-11-22:

- **Readers in the user's own signed-in browser,** with an extension that never sees the password: [`philipmulcahy/azad`](https://github.com/philipmulcahy/azad) (since 2016, still kept up) and [`jparavisini/amazon-exporter-for-ynab`](https://github.com/jparavisini/amazon-exporter-for-ynab), which fetches the order pages in the extension's service worker with the browser's own cookies and parses the HTML.
- **Readers that sign in for the user outside their browser:** [`alexdlaird/amazon-orders`](https://github.com/alexdlaird/amazon-orders) (the password and one-time codes in the tool), [`eshaffer321/amazon-monarch-sync`](https://github.com/eshaffer321/amazon-monarch-sync) and [`marcusquinn/amazon-order-history-csv-download-mcp`](https://github.com/marcusquinn/amazon-order-history-csv-download-mcp) (a second, automated browser with a saved session), [`rigwild/mcp-server-amazon`](https://github.com/rigwild/mcp-server-amazon) (the session's cookies copied into the tool).
- **Amazon's own APIs:** none for a shopper's orders or cart. The Amazon Business API needs Amazon's approval and a business account. The Creators API (the Product Advertising API's successor) gives product data to affiliates with qualifying sales, not orders. The Alexa list API closed to outside apps in 2024. Keepa sells price history from about 49 euros a month.
- **The courts:** in August 2026 the Ninth Circuit lifted the order that kept another company's shopping agent off Amazon, holding that a user who directs a tool on their own account is the one accessing it. The case goes on, and Amazon's Conditions of Use still don't provide for tools that read its pages.

What core has today: a portal declares capabilities in its manifest (`callbackPorts`, ADR-0016), reaches them through `ctx` (`loopback`, `secrets`, `blobs`), and talks to other portals only through core (ADR-0026). Core binds a free loopback port and writes it to `core.json`; tokens carry scopes (ADR-0005).

## Decision

1. **Orders come from Amazon's own order pages, fetched by the owner's own signed-in browser** through a Silas browser extension the owner loads and links. The export stays, for the years of history and as the correction. The Gmail connection goes: this record supersedes ADR-0047.
2. **The extension only fetches.** It gets a page core asks for: GET only, https only, only on hosts a portal's manifest declares and the owner allowed in the browser's own permission prompt. It never clicks, fills a form, posts, adds to a cart or buys, and it has no access to cookies, passwords, tabs or page scripts. No Amazon credential or cookie ever reaches core.
3. **No listening port for it.** The extension reaches core through the browser's native messaging: a host program registered for the current user only when the owner links a browser, bound to this extension's id, holding a token that can do nothing but answer core's page asks.
4. **The portal parses, not the extension.** The page's HTML goes to the portal's server, is parsed there and dropped: never stored, never logged. A page redesign is then fixed by a core install, and the extension stays small and rarely changes. What is kept stays as narrow as ADR-0044: order id, time, ASIN, name, quantity, price of one, status, plus the order's total, its expected and delivered day and a small product picture. Never an address, a recipient, a payment method or a tracking number.
5. **A person's pace.** One page every few seconds at most, a small hourly and daily ceiling per host, and one hourly check that reads a single list page unless something changed. A sign-in page, a robot check or an error stops the reading and shows "Sign in to Amazon in your browser"; the portal never tries to get past one.
6. **ADR-0044's points 2 to 5 stand:** the cart is a link the owner opens, the app never buys, matching is deterministic, the basket's writes are `ask`. Its point 1 is amended: the export is no longer the only source. Its line "never reads its pages" becomes: core never fetches an Amazon page itself and never holds an Amazon session; the owner's browser does, when the owner linked it.

The screens, tables and contract names are the later issues of this outcome (#1015 to #1020); this record decides none of them.

## Found on the first look (2026-11-22)

A first look at the real pages, taking only their structure (tags and class names, no text and no values), as a fetch with the browser's own cookies gets them, found:

- **The orders list arrives without its orders.** Each order card on the list page is an empty placeholder that Amazon's own scripts fill in after the page loads. The order's id, day, total, products and status are not in the fetched page, and the links to an order's details sit inside those placeholders, so they aren't there either.
- **The Buy Again page and search results arrive whole.** Their products are in the fetched page, so a fetch can read them.
- **So a fetch reads Buy Again and search, but not the orders.** Reading the orders would need the extension to read an order page after the browser has drawn it: still the owner's own browser, still read-only, with no click. Point 2 rules that out as written (no page scripts, no tabs).
- **That is an open question for the owner.** Until it is answered, fresh orders come only from the export. What waits: the order reader (the list and details parsers, the hourly read and its events, the rest of #1017) and the closing of a sent cart line when its order shows up (#1019). What is built on fetch alone: the browser link (#1015, fetch-only, as point 2 says), the body (#1018, whose Arriving section stays empty until orders are read), shopping from search results (#1019) and today's prices from Buy Again (#1020).

## Consequences

- **The terms, said plainly.** Amazon's Conditions of Use don't provide for tools that read its pages, and the account at risk is the owner's. The pace, read-only fetching, the owner's own link and Disconnect are what keep that small.
- **Reading works only while the browser runs.** With the browser closed the portal shows what it last read, and says so.
- **Amazon will change its pages.** Fixtures pin the shapes, and the portal says when pages read as order pages but give nothing, so the parser can be fixed by a core install.
- **Chromium browsers on the hub machine first** (Chrome and Edge). Another browser, or a browser on another machine, is later work.
- **The Gmail grant ends.** The portal deletes its stored Gmail client and tokens once at start; an owner who had connected it removes the app's access in the Google account and may delete the Google Cloud project.
- **A second person** links their own browser to their own home (Built for one, rule 1); nothing is linked, registered or allowed until the owner does it (rules 3 and 6).
- **Revisit** if Amazon offers a shopper's order API, if its terms or the courts close the door on tools a user directs on their own account, or if the extension's permissions model changes.

## Alternatives considered

- **Staying on Gmail:** the emails no longer name the product, its quantity or its price, Amazon says the change can't be reverted, and the grant reads all of the owner's mail for nothing.
- **A headless browser or HTTP client signed in by core:** puts the password, one-time codes or a copied session in core, which this record and ADR-0044 forbid; a second automated browser is also what Amazon's robot checks are built to catch.
- **A signed-in web view inside the shell:** core's process would hold an Amazon session and its cookies, the same line crossed by another door.
- **A fixed loopback port with a pairing code for the extension:** any local page could knock on it, and a code typed once is a long-lived secret on a port everyone knows. Native messaging needs no port and is bound to the extension's id by the browser.
- **The Amazon Business API:** needs Amazon's approval and a business account; it is not a shopper's own account.
- **The Creators API:** product data for affiliates with qualifying sales, not the owner's orders.
- **A paid price API (Keepa):** a monthly fee for prices, and still no orders.
- **The export alone:** days old and a snapshot: "what is arriving" can never come from it.
