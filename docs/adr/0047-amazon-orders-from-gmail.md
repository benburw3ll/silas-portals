# 0047. Amazon: new orders from the order emails, through read-only Gmail

- Status: Superseded by [0051](0051-amazon-orders-from-the-owners-browser.md)
- Date: 2026-11-20
- Deciders: Benny (owner), drafted by Claude

## Context

ADR-0044 gets the Amazon portal's orders from Amazon's "Request your data" export. The export arrives days after it is asked for and is a snapshot, so the order history goes stale until the owner asks again, and "I need 5 broccoli" can't find last week's new product. ADR-0044 named the way out: Amazon's order emails, through a mail connection.

What exists today:

- Core has no mail connection. No portal reads mail, and nothing in `ctx` sends or reads it.
- Core has the parts a sign-in needs: `ctx.secrets` (encrypted, with `rotate` for tokens) and `ctx.loopback` (a one-time OAuth callback on a port the manifest declares), used by WHOOP (ADR-0016).
- Amazon sends an email for every order (`auto-confirm@<store>`), shipment (`shipment-tracking@<store>`) and many order changes (`order-update@<store>`). They carry the order id, and each product links to its page through Amazon's click-tracking redirect, whose target holds the ASIN (`/dp/<ASIN>`). Amazon doesn't document these emails and has changed their design; there is no published schema.
- The owner's mail is Gmail. Gmail lets a client read mail over its REST API with the `gmail.readonly` scope, or over IMAP with an app password.

The hard lines from ADR-0044 stay: no Amazon sign-in, credential or cookie, no Amazon page read, no buying.

## Decision

1. **The connection is Gmail's REST API with `gmail.readonly`, through the owner's own Google OAuth client.** The owner makes a Google Cloud project with the Gmail API on and a "Desktop app" OAuth client, and stores its JSON with `cli secrets set amazon.gmail-client`. **Connect Gmail** in the portal's widget signs in through `ctx.loopback` on port 8768 (`http://127.0.0.1:8768/`, which a desktop client takes without registering), with PKCE and `access_type=offline`. The tokens are the portal's secret `amazon.gmail-tokens`, refreshed through `ctx.secrets.rotate`. **Disconnect** forgets them. It is per home and switched off until the owner connects (Built for one, rules 3 and 6).
2. **The portal only searches for Amazon's order senders** on Amazon's own stores (the allow-list in `server/cart.ts`), over the last 90 days, hourly (the job `amazon.readMail`) and on **Check now**. It reads each message once: `amazon_mail_seen` keeps the message id, when it arrived and how many lines it gave, never the subject, sender or words, and forgets rows past the window.
3. **Only an email Gmail vouches for is read.** The topmost `Authentication-Results` header must be Gmail's own and say DMARC passed for the From domain. A spoofed "auto-confirm@amazon.com" gives no lines, so a stranger can't plant a product in the owner's usual list or basket.
4. **The parser is narrow, and yields the export's shape.** `server/mail.ts` turns an email into `ParsedLine`s (order id, time, ASIN, name, quantity, price of one, status) under the same key, order id and ASIN. A product counts only when an Amazon link names its ASIN, an order id is in the email (the one written nearest before it, else the subject's), and it sits before the email's total or its suggestions. The quantity is its "Quantity: N", else 1; a price is kept only for a quantity of one, in the store's own currency. An email it can't read gives no line, never a guessed one. No AI.
5. **An email never overwrites; the export does.** An email line is new or it changes only the status, up from Ordered to Shipped, or to Cancelled. A product already stored keeps its stored name (an email's may be cut short), and an order already stored keeps its time. The export still overwrites every field of a line it names, so a later export corrects anything an email got wrong.
6. **The contract only grows.** New actions `amazon.mail`, `amazon.mailConnect`, `amazon.mailCheck` and `amazon.mailDisconnect`, all the widget's (not tools, not automatable). `amazon.overview`, `amazon.orders`, `amazon.usual` and the events keep their names and shapes; `amazon.imported` is also sent after a Gmail check that added lines, or that moved a stored line to Shipped or Cancelled (#963, with `added` 0), with the same payload.
7. **The state says when Google refuses.** When Google answers `invalid_grant` (a revoked grant, or a client still in Testing), the portal is `failing` with "press Connect Gmail again" until the owner does or disconnects; its tools stay offered, since the stored orders still work.

## Consequences

- The order history stays fresh within the hour of an order, with no new export. The export stays the full record: it reaches back years, has every price, and corrects the email lines.
- The owner sets up a Google Cloud project once. While its OAuth consent screen is in **Testing**, Google ends the grant after 7 days; publishing it ("In production", unverified, for the owner's own account) keeps it, after a one-time "Google hasn't verified this app" screen. The README has the steps.
- `gmail.readonly` lets the stored token read all of the owner's mail; Gmail has no narrower scope that reads bodies. The token is encrypted in core's store like every secret, the code only ever searches for Amazon's senders, and Disconnect plus revoking the grant in the Google account ends it.
- The parser follows emails Amazon may redesign. Tests pin the synthetic shapes; a redesign shows as checks that add nothing, and the job logs how many emails it read and how many lines they gave. Revisit the markers in `server/mail.ts` then.
- Only Gmail. A second person on another mail service gets the export, or an IMAP source added later (it would feed the same `lineWrites`).
- Amazon Fresh and Whole Foods orders read the same way only if their emails link products by ASIN.

## Alternatives considered

- **IMAP with a Google app password:** no Google Cloud project, but it needs an IMAP client and a MIME parser (two new dependencies, or both written by hand), the app password reaches all mail with no scope at all, and app passwords need 2-Step Verification and are being phased out for many accounts.
- **A mail-forwarding rule to a mailbox core runs:** core would have to receive mail from the internet; it is loopback only.
- **An AI call to read each email:** costs against the caps for what a few markers do, and could invent products.
- **Scraping Amazon's signed-in order pages:** ADR-0044 already ruled it out.
- **Filing it for later:** the connection reuses WHOOP's sign-in, the parser is pure and the source stays inside the portal; small enough to build now.
