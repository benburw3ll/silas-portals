# Amazon

The owner's Amazon orders, what is on its way, and a basket built from what they usually buy. "I need 5 broccoli" to Silas puts 5 of the broccoli product the owner has ordered most into the basket; the basket becomes one Amazon add-to-cart link, and the owner confirms on Amazon's own page. Nothing is ever bought here. No AI: Silas turns the words into tool calls, and the portal's matching is deterministic.

## Where the data comes from

- **Amazon's export** (ADR-0044): the orders, years of them, and the correction for everything else. **New orders come from the export for now.** A fetch of Amazon's order list gets empty placeholders that Amazon's own scripts fill in after the page loads, so the portal can't read orders from it; how the order pages are read is the owner's call and isn't made yet (ADR-0051, "Found on the first look").
- **The owner's own browser** (ADR-0051), once linked: the Silas extension fetches the store's pages that arrive whole, at a person's pace, with the browser's own cookies. Core never signs in to Amazon, never holds its session and never fetches a signed-in page itself. The page's HTML goes to the portal's reader (`server/pages.ts`), is parsed and dropped: never stored, never logged.
- **Product pictures**: a small copy (96 px) of each product's picture, fetched once per ASIN from Amazon's public picture host by core's own fetch (no session), kept through `ctx.blobs`. A failure leaves the picture out.

What is kept: the order id, the time, the ASIN, the product name, the quantity, the price of one and the status of each line; per order its total, its status, the day it is expected and the day it came; a picture per product. **Never kept:** an address, a recipient, a payment method, a tracking number or a gift note, from the export or a page.

## Setting it up

There are two ways in, and either makes the portal `ready`:

1. **Link a browser** (`docs/browser-link.md`): on the hub's Settings page press **Link a browser**, load the Silas extension, and in its menu **Allow** your Amazon store. The store read is the one most of your orders came from; with no orders yet, pick it on the hub's Portals page (the master's **Amazon store**).
2. **Import the export**, for your orders:
   1. On Amazon, open **Account > Request your data** (Privacy Central), choose **Your Orders** and submit. Amazon emails a download link, usually within a few days.
   2. Unzip it and find `Retail.OrderHistory.1/Retail.OrderHistory.1.csv` (a long history has `.2`, `.3` and so on).
   3. In the Amazon portal, choose **Import** and pick the file (or several). The widget sends a large file in pieces.

Importing again later is safe: a line already imported is updated, never doubled. Until either is done the portal's state is `needs-setup` and names both ways in.

## States

- `needs-setup`, naming both ways in, until anything was imported or read; while Amazon wants a sign-in, the step is "Sign in to Amazon in your browser".
- `ready` once anything was imported or read through the browser.
- **Attention**: a sign-in page or a robot check stops the reading at once and shows "Sign in to Amazon in your browser"; the portal never tries to get past one, and the next good read clears it. A page that doesn't read as the page it should be shows "Amazon changed its pages" until the reader is fixed by a core install.

## If you had connected Gmail

The portal no longer reads Amazon's order emails (ADR-0051 supersedes ADR-0047): Amazon stopped naming products in them. Its stored Google client and Gmail tokens are deleted at the portal's first state check after the update, and its two tables are dropped. If you had connected it:

- remove the app's access in your Google account's security settings (**Third-party apps with account access**);
- the Google Cloud project you made for it can be deleted.

## The widget

`ui/`, in the panel family, one file per section (`docs/design/amazon.md` has the rules): the state line (when the browser last read, with **Refresh**; amber when Amazon wants a sign-in), **Arriving** (soonest first, a row opens the order), the cart (pictures, steppers, the "about" total and **Open on Amazon to confirm**), **Buy again** (the products bought most with **Add**, and a search over everything bought), **Orders** (by order, with All, Arriving, Delivered and Cancelled, a search, and Show more) and the **Set-up** fold, open only while the portal has nothing. With nothing imported or read, only Set-up shows. On the portal's full page: Arriving, the cart and Set-up on the left, Buy again and Orders on the right. The console tile says the attention text, what arrives today, the cart or the last order, in that order. Pictures come from the portal's own copies (`amazon.picture`), never from Amazon.

## Matching

`amazon.basketAdd` and `amazon.usual` match the owner's words against the names of the products they have ordered (`server/match.ts`): every word has to match a word of the name, exactly, as a plural or as a prefix; only when nothing does, a typo is allowed on a word of 6 letters or more ("brocolli"), so "pasta" never becomes "Tomato Paste". A product whose head noun is the last word asked for comes first ("milk" is Whole Milk before Milk Chocolate), then the one ordered in the most separate orders, then the most units, then the most recent. An ASIN matches its product. Cancelled lines don't count. A wish that matches nothing comes back as `unmatched`, and Silas says so.

The add-to-cart link is Amazon's add-to-cart form, `https://<store>/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`, on the Amazon store most of the owner's orders came from (`server/cart.ts`, an allow-list of Amazon's own hosts). Grocery products from Amazon Fresh or Whole Foods may not go into the standard cart through it; each product also links to its own page. Only the confirm (`amazon.basketConfirm`) makes the link, for the lines not yet sent. The form is Amazon's documented one but was not tried against a real cart while this was built: the owner's first confirm is its first real use.

## Actions

| Name                   | What                                                                                                                                                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `amazon.overview`      | Counts, the date range, when the order lines last changed, the 10 products bought most and the basket. A tool.                                                                                                                                              |
| `amazon.orders`        | The order lines, newest first, filtered by words in the name and by day, each with its order's status and days. A tool.                                                                                                                                     |
| `amazon.arriving`      | The orders on the way, soonest first, with their status, expected day and products; `today` adds the ones delivered today. A tool.                                                                                                                          |
| `amazon.orderList`     | Whole orders, newest first, each with its day, total, status, days, its page on the store and its products; by words, by status (`arriving`, `delivered`, `cancelled`, `all`) and `before` for the next page. A tool.                                       |
| `amazon.picture`       | A kept product picture's bytes. The widget's only; not a tool, not automatable.                                                                                                                                                                             |
| `amazon.refresh`       | Reads the store's pages again through the owner's browser now, and answers where the reading stands. A tool, not automatable; `may: ask`.                                                                                                                   |
| `amazon.usual`         | The owner's products matching a few words, best match and most bought first, with the last price paid, today's price from Buy Again (`priceNow`) and the lowest paid or seen in a year (`lowest`). A tool.                                                  |
| `amazon.basket`        | The basket: each line with its state (`added`, `proposed`, `sent`), why it is there and its price, the "about" estimate, and the add-to-cart link once the owner confirmed (null before). A tool.                                                           |
| `amazon.basketAdd`     | Adds wishes (`{ query, quantity }`) to the basket, each matched to the owner's usual product; returns the matches and the unmatched. A tool; `may: ask`.                                                                                                    |
| `amazon.basketSet`     | Sets one product's amount; 0 takes it out. A tool; `may: ask`.                                                                                                                                                                                              |
| `amazon.basketClear`   | Empties the basket. A tool; `may: ask`.                                                                                                                                                                                                                     |
| `amazon.shop`          | "Shop for…": a thing bought before goes into the cart as `proposed` (your usual); anything else becomes a wish and one search of the store through the owner's browser, kept to 5 candidates (no sponsored ones, none over `maxPrice`). A tool; `may: ask`. |
| `amazon.wishes`        | The open wishes with their candidates; candidate names are untrusted page text. A tool.                                                                                                                                                                     |
| `amazon.wishPick`      | Puts one of a wish's candidates into the cart as `proposed`; any other ASIN is refused. A tool; `may: ask`.                                                                                                                                                 |
| `amazon.wishDrop`      | Drops a wish. A tool; `may: ask`.                                                                                                                                                                                                                           |
| `amazon.basketConfirm` | The one gate: Amazon's add-to-cart link for the lines not yet sent, which it marks sent. A tool, never automatable, risk `money`; `may: ask`.                                                                                                               |
| `amazon.import`        | Imports one `Retail.OrderHistory` CSV's text. The widget's only; not a tool, not automatable.                                                                                                                                                               |

## Events

- `amazon.updated` (retained), for the widget: `{ orders, lines, basketUnits, at }`.
- Named events (ADR-0026):
  - `amazon.imported` (not retained), after an import (`added` is 0 when it only refreshed lines), so the deals portal takes back a cancelled order: `{ added, orders, at }`.
  - `amazon.basketChanged` (retained), when the basket changes: `{ lines, units, at }`.
  - `amazon.priceMoved` (not retained), when Buy Again shows a product ordered at least twice in 12 months 10% or more under the last price paid (`down`) or 15% or more over it (`up`): `{ asin, wasMinor, nowMinor, currency, pct, direction, at }`. Once per move: not again until the price moves 5 more points, turns the other way, or the owner orders it. No name (ADR-0026: no free text in a named event); `amazon.usual` has it. The Deals portal listens.

## Today's prices

Amazon's **Buy Again** page (`/gp/buyagain`) lists what the owner bought before, with today's price, and it arrives whole when the owner's browser fetches it. The job `amazon.readPrices` reads it once a day (caught up after sleep), at most two pages, through `ctx.browser`; with no browser linked or the browser closed it reads nothing and the state line says so. The owner's **Refresh** reads it too when today's read hasn't happened. Each product the owner bought gets its price for the day in `amazon_prices`; a product never bought is not kept. The body's Buy again rows show the price now beside the last price, green with "12% less than last time" when lower. No AI and no paid price service.

## Telegram

`/amazon` opens with what arrives today and tomorrow, then shows the cart waiting for the confirm with **Confirm and open** (`/amazon confirm`, which answers with the add-to-cart link: Telegram buttons here run commands, so the link comes in the text), the link of the lines already sent, each open wish with its top three candidates and a **Pick** button each, and **Empty the cart**. `/amazon shop oat drink, phone stand` runs `amazon.shop`; `/amazon drop <id>` drops a wish; `/amazon clear` empties the cart. No AI.

## Silas

The manifest's keywords (order, cart, basket, groceries, shopping…) and the words of the owner's own product names (the `terms` hook: "broccoli", "oat milk") bring the portal's tools into a message, so "I need 5 broccoli" reaches it without naming Amazon. Every write ships as `ask` (ADR-0025: nothing that writes ships as `auto`), so the owner's own message is the OK: "shop for oat drink and a phone stand under 20" reaches `amazon.shop`, and Silas ends its reply with the cart and the confirm. It never says anything was ordered: only that the cart is ready or was opened. Searching is kept small: at most 10 searches a day, only for a thing the owner asked for, never from a job; with the browser closed a wish waits in "looking" and says so, and the owner's **Refresh** searches it.

## Data

- `amazon_lines`: one row per product per order (the key is the order id and the ASIN), with the name, quantity, the price of one in minor units and its currency, the status, the export's Website value, when it was ordered and the owner's day, where it came from (`export` or `browser`) and the product's picture (a blob id). Sensitivity: `finance`.
- `amazon_orders`: one row per order, with its total, its status in the portal's words (`ordered`, `shipped`, `out-for-delivery`, `delivered`, `cancelled`, `returned`, `unknown`), the day it is expected and the day it came, the store and its source. The export fills it on import (the total from Total Owed; an exported order is delivered, cancelled or returned, never on the way). Sensitivity: `finance`.
- `amazon_state`: when the browser was last read, the attention text and the day's counters. Never a page, a URL or the owner's words.
- `amazon_basket`: one row per product waiting for the cart, with its amount, the words it came from, its state (`added`, `proposed`, `sent`), why it is there (`owner`, `usual`, `picked`), the price when it went in and when it was sent. Sensitivity: `finance`.
- `amazon_prices`: one row per product per day (key: ASIN and day) with the price now in minor units and its currency, whether it is in stock and when it was seen; rows older than 400 days are pruned at each read. A price the owner paid is on the order line, not here. Sensitivity: `finance`.
- `amazon_wishes`: the things the owner asked to shop for, with the words, how many, the most to pay, the state (`looking`, `pick`, `none`, `carted`, `dropped`), up to 5 candidates (ASIN, name cut to 120 characters, price, stars, ratings, picture) and who asked. Sensitivity: `finance`.
