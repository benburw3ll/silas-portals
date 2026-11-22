# Amazon

The owner's Amazon orders, and a basket built from what they usually buy. "I need 5 broccoli" to Silas puts 5 of the broccoli product the owner has ordered most into the basket; the basket becomes one Amazon add-to-cart link, and the owner confirms on Amazon's own page. Nothing is ever bought here, and the portal never signs in to Amazon or reads its pages (ADR-0044). The orders come from Amazon's export and, once the owner connects Gmail, from Amazon's order emails (ADR-0047). No AI: Silas turns the words into tool calls, and the portal's matching and email reading are deterministic.

## Setting it up

Amazon has no API for a shopper's own orders, so the orders come from Amazon's own export:

1. On Amazon, open **Account > Request your data** (Privacy Central), choose **Your Orders** and submit. Amazon emails a download link, usually within a few days.
2. Unzip it and find `Retail.OrderHistory.1/Retail.OrderHistory.1.csv` (a long history has `.2`, `.3` and so on).
3. In the Amazon portal, choose **Import** and pick the file (or several). The widget sends a large file in pieces.

Importing again later is safe: a line already imported is updated, never doubled. Until the first import (or the first order email, below) the portal's state is `needs-setup` with that step, and Silas gets none of its tools.

Only the order id, the date, the ASIN, the product name, the quantity, the price of one and the order status are kept. The export's addresses, payment method, tracking numbers and gift columns are never read.

### New orders from Gmail (optional)

The export is a snapshot. To keep the orders fresh without a new one, the portal can read Amazon's order emails in the owner's Gmail, read-only (ADR-0047). It needs the owner's own Google OAuth client, once:

1. In the Google Cloud console, make a project, and under **APIs & Services > Library** turn on the **Gmail API**.
2. Open **Google Auth Platform** (the console's old **OAuth consent screen**) and choose **Get started**: any app name, your own address for the support and contact emails, audience **External**. Then, under **Audience**, choose **Publish app**: while it stays in Testing, Google ends the sign-in after 7 days. Leave **Data Access** empty; its scopes are only for Google's verification, which an app for your own account doesn't need.
3. Under **Clients**, choose **Create client** of type **Desktop app**, and download its JSON from the dialog that shows the secret: Google shows the secret only then.
4. Store it: `Get-Content <the downloaded file> | cli secrets set amazon.gmail-client` (the whole JSON as Google gives it, or just `{ "client_id": "…", "client_secret": "…" }`). Core reads it on the next call; no restart. The file can go once it's stored: the encrypted backups keep the secret.
5. In the Amazon portal, press **Connect Gmail**, within 10 minutes sign in on Google's page, and allow read access to Gmail (tick its box if Google shows one). Google shows a "hasn't verified this app" screen; choose **Advanced**, then go on to the app. The portal reads the last 90 days of Amazon's order emails at once (150 at a time; a longer backlog finishes on the next hourly checks), then checks every hour.

The first check is the real test of the email reader: the Gmail card says how many order lines it added, and core's log line `Gmail checked` has `emails`, `left`, `lines`, `added`, `moved`, `refused` and `unread`. Emails read but no lines means Amazon's email layout no longer matches `server/mail.ts`.

What it reads: only emails from Amazon's order senders (`auto-confirm@`, `shipment-tracking@` and `order-update@` on Amazon's stores), and only when Gmail itself says the email really came from Amazon (DMARC passed), so a spoofed email adds nothing. From each it takes the order id, the ASIN of each product Amazon links to, its name, its quantity and, for a quantity of one, its price; the time Gmail got it is the order time. An order confirmation gives lines as Ordered, a shipment moves them to Shipped, a cancellation to Cancelled. An email never overwrites what the export imported, and a product the portal already knows keeps its stored name; a later export corrects anything an email got wrong. The email's other words, the address and the payment are never kept.

**Disconnect** forgets the sign-in; also remove the app's access in the Google account's security settings. If Google refuses the stored sign-in, the portal's state is `failing` with "press Connect Gmail again".

## The widget

`ui/`, in the panel family: the counts and the date range, the basket with its amounts and **Open on Amazon to confirm**, the products bought most with **Add**, a search over what the owner has bought, the recent orders, **Import** and the Gmail card (**Connect Gmail**, or when it last checked with **Check now** and **Disconnect**). On the portal's full page the basket and the usual products sit beside the orders.

## Matching

`amazon.basketAdd` and `amazon.usual` match the owner's words against the names of the products they have ordered (`server/match.ts`): every word has to match a word of the name, exactly, as a plural or as a prefix; only when nothing does, a typo is allowed on a word of 6 letters or more ("brocolli"), so "pasta" never becomes "Tomato Paste". A product whose head noun is the last word asked for comes first ("milk" is Whole Milk before Milk Chocolate), then the one ordered in the most separate orders, then the most units, then the most recent. An ASIN matches its product. Cancelled lines don't count. A wish that matches nothing comes back as `unmatched`, and Silas says so.

The add-to-cart link is Amazon's add-to-cart form, `https://<store>/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`, on the Amazon store most of the owner's orders came from (`server/cart.ts`, an allow-list of Amazon's own hosts). Grocery products from Amazon Fresh or Whole Foods may not go into the standard cart through it; each product also links to its own page.

## Actions

| Name                    | What                                                                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `amazon.overview`       | Counts, the date range, when the order lines last changed (an import or a Gmail check), the 10 products bought most and the basket. A tool.                        |
| `amazon.orders`         | The order lines, newest first, filtered by words in the name and by day. A tool.                                                                                   |
| `amazon.usual`          | The owner's products matching a few words, best match and most bought first. A tool.                                                                               |
| `amazon.basket`         | The basket and its add-to-cart link. A tool.                                                                                                                       |
| `amazon.basketAdd`      | Adds wishes (`{ query, quantity }`) to the basket, each matched to the owner's usual product; returns the matches, the unmatched and the link. A tool; `may: ask`. |
| `amazon.basketSet`      | Sets one product's amount; 0 takes it out. A tool; `may: ask`.                                                                                                     |
| `amazon.basketClear`    | Empties the basket. A tool; `may: ask`.                                                                                                                            |
| `amazon.import`         | Imports one `Retail.OrderHistory` CSV's text. The widget's only; not a tool, not automatable.                                                                      |
| `amazon.mail`           | The Gmail connection: signed in or not, the step before it can be, when it last checked and what it added. The widget's only.                                      |
| `amazon.mailConnect`    | Signs in to Gmail, read-only, in the browser (port 8768), then checks the mail. The widget's only; not automatable.                                                |
| `amazon.mailCheck`      | Checks Gmail now instead of waiting for the hourly job. The widget's only; not automatable.                                                                        |
| `amazon.mailDisconnect` | Forgets the Gmail sign-in; the orders already added stay. The widget's only; not automatable.                                                                      |

## Jobs

- `amazon.readMail`, hourly at :23 (caught up after sleep): when Gmail is connected, reads the Amazon emails of the last 90 days not read yet (at most 150 a check) and adds their lines. Gmail now and then refuses one fetch (a 403, 429 or 5xx); that email is tried again after 2 and 8 seconds, and if Gmail still refuses, the check stops there, keeps what it read before it, says so on the Gmail card and in the log (`Gmail check stopped early`), and the next check goes on from that email.

## Events

- `amazon.updated` (retained), for the widget: `{ orders, lines, basketUnits, at }`.
- Named events (ADR-0026):
  - `amazon.imported` (not retained), after an import, or a Gmail check that added lines or moved one to Shipped or Cancelled (`added` is then 0), so the deals portal takes back a cancelled order within the hour: `{ added, orders, at }`.
  - `amazon.basketChanged` (retained), when the basket changes: `{ lines, units, at }`.

## Telegram

`/amazon` shows the basket and its link, with **Empty the basket**; with an empty basket it shows the products bought most. `/amazon clear` empties it.

## Silas

The manifest's keywords (order, cart, basket, groceries, shopping…) and the words of the owner's own product names (the `terms` hook: "broccoli", "oat milk") bring the portal's tools into a message, so "I need 5 broccoli" reaches it without naming Amazon. The basket's writes are `ask`: Silas says what it will add and waits for the owner's OK.

## Data

- `amazon_lines`: one row per product per order (the key is the order id and the ASIN), with the name, quantity, the price of one in minor units and its currency, the status, the export's Website value (an email's store), when it was ordered and the owner's day. Sensitivity: `finance`.
- `amazon_basket`: one row per product waiting for the cart, with its amount and the words it came from. Sensitivity: `finance`.
- `amazon_mail_seen`: one row per Gmail message read: its id, when it arrived, how many lines it gave. No subject, sender or words. Pruned past the 90-day window.
- `amazon_mail_check`: the last Gmail check, one row: when, what it added, and what went wrong.

## Secrets

- `amazon.gmail-client`: the owner's Google OAuth desktop client (`cli secrets set amazon.gmail-client`).
- `amazon.gmail-tokens`: the Gmail tokens, written by **Connect Gmail** and rotated on refresh; **Disconnect** deletes them.
