# Amazon

The owner's Amazon orders, what is on its way, and a basket built from what they usually buy. "I need 5 broccoli" to Silas puts 5 of the broccoli product the owner has ordered most into the basket; the basket becomes one Amazon add-to-cart link, and the owner confirms on Amazon's own page. Nothing is ever bought here. No AI: Silas turns the words into tool calls, and the portal's matching is deterministic.

## Where the data comes from

- **Amazon's own orders pages** (ADR-0052), through the owner's browser: once an hour (the job `amazon.readOrders`, caught up after sleep) and on **Refresh**, the store's orders list is read **once**, after the browser drew it, and an order's details page is fetched only for an order the portal holds no lines of yet, at most five a read. A fetch of the list gets empty placeholders that Amazon's own scripts fill in, so the list is read in a background tab of the extension's own, and only once the owner turned on **Read pages after the browser draws them** for the store's site in the extension's menu; it ships off. Without it, Buy Again, search and prices still read, and orders come from the export.
- **Amazon's export** (ADR-0044): the orders, years of them, and the correction for everything else: only the export overwrites a line a page wrote.
- **The owner's own browser** (ADR-0051), once linked: the Silas extension fetches the store's pages that arrive whole, at a person's pace, with the browser's own cookies. Core never signs in to Amazon, never holds its session and never fetches a signed-in page itself. The page's HTML goes to the portal's reader (`server/pages.ts`), is parsed and dropped: never stored, never logged.
- **Product pictures**: a small copy (96 px) of each product's picture, fetched once per ASIN from Amazon's public picture host by core's own fetch (no session), kept through `ctx.blobs`. A failure leaves the picture out.

What is kept: the order id, the time, the ASIN, the product name, the quantity, the price of one and the status of each line; per order its total, its status, the day it is expected and the day it came; a picture per product. **Never kept:** an address, a recipient, a payment method, a tracking number or a gift note, from the export or a page.

## Reading the orders

`server/order-read.ts`, with the readers in `server/pages.ts` (`parseOrderList()`, `parseOrderDetails()`) and their selectors in its one table:

- The list's cards come in three layouts (a list with a title link; a grid of pictures, the name only in the picture's alt text, a quantity badge only above 1, and some with the ASIN only in the link's `ingressAsin`; a carousel), and an order sent in two shipments has two. Grocery cards (Fresh, Whole Foods, a same-day service) are grid cards with a brand box; a badge that is not a whole count (a weight) reads as one. A product with no ASIN is skipped while the card has others. A card the reader still doesn't know (no order id of the known shape, a status it can't read, no product it can name) is never half-read: when its id and day are known it is kept in `amazon_unread`, and comes back from `amazon.orders` (`unread`) and in Orders as a row marked not read, with its link on the store, until a later read reads it; the read's note says how many. The log gives one reason word per order left out (`no-id`, `no-items`, `status`, `item-asin`, `details-other`, …), never an id or page text (#1034). Status words are read in English: a store in another language reads as not understood.
- The details page comes in two layouts: the one with named blocks (`data-component`), and a second (`ufpo-*` classes, grocery orders among them) whose rows give the name, link, quantity, a weight (sold by weight: one line, the price paid) and a status (a thing that did not come is left out; a substitute is the thing that came). Whether its price column is per line or per item is settled by which adds up to the subtotal; when neither does, no price of one is kept.
- The details page's address is built from the order id, checked against its shape (`123-1234567-1234567`, or `D01-…`), on the store's own host: never an address taken from a page.
- A new order is written whole (the list's status and days, the details page's products, quantities and prices of one) through the same `lineWrites()` as the export. An order the portal holds takes the list's status and days; its lines keep their name and price.
- A sign-in page, a robot check or a refusal of the browser link stops the read with its words, and nothing more goes to Amazon in that press; the portal never retries around one.
- **A changed page:** an orders page that gives no order while it has cards, or a read whose details pages were all unreadable, sets "Amazon changed its pages". That, a single card the reader doesn't know, or a details page it can't read (that order alone waits; the others are read) writes the page's skeleton to `<home>\logs\amazon-orders.skeleton.txt` (or `amazon-order-details.skeleton.txt`): one line per element, its tag and class names (a class name with a digit masked), no text and no attribute value, at most 200 KB.
- **News:** `amazon.ordered` once for an order first seen (not one already cancelled) that was placed since the reader began reading (the first read's older orders are history), or that holds a product the cart sent; `amazon.delivered` once when such an order shows as delivered.

In `pnpm dev`, `SILAS_BROWSER_PAGES=<repo>/plugins/amazon/fixtures/pages` serves the hand-written fixtures (`pages.json` maps the orders list's fetched and drawn shapes, four details pages, Buy Again and search), so **Refresh** fills Arriving with two orders on their way; `pnpm dev:chat` takes `SILAS_BROWSER=fake` as well, then `:job amazon.readOrders` and `:action amazon.arriving {}`. Pick the store first (`pnpm dev:chat masters set amazon want.store=amazon.com`). The pictures' addresses are invented, so they stay blank.

## Setting it up

There are two ways in, and either makes the portal `ready`:

1. **Connect your browser**, in the body's **Set-up** (ADR-0053, `docs/browser-link.md`), four steps, one at a time, the status line saying which ("Step 2 of 4: connect your browser"):
   1. **Your store**: the select is saved as the master's **Amazon store** want. It starts at the store you saved, else the one store you allowed in the extension, else a guess from the browser's language, else "Choose your store". The store read is the one most of your orders came from; with no orders yet, this one.
   2. **Connect with the extension** saves the store, links this home (once), copies the extension's folder to the clipboard, opens core's guide page in your browser and asks the extension to show its page for your store as soon as it is loaded. The four clicks that load it are yours (the browser lets no program add an extension): the Set-up lists them as the guide does, with the folder and the extensions page's address to copy, **Open the guide again**, and **Use Edge instead** / **Use Chrome instead** when both are installed.
   3. **Allow your store**: the extension's own page for the store opens by itself; press **Allow** there (**Open it again** if you closed it).
   4. **The first read** starts by itself, once; after a stop it says why, with **Read again**. A sign-in or a robot check gets **Open Amazon**.

   For your orders, also turn on **Read pages after the browser draws them** for the store on the extension's page: the body says so while it is off, with **Open the extension's page**.

2. **Import the export**, for your orders:
   1. On Amazon, open **Account > Request your data** (Privacy Central), choose **Your Orders** and submit. Amazon emails a download link, usually within a few days.
   2. Unzip it and find `Retail.OrderHistory.1/Retail.OrderHistory.1.csv` (a long history has `.2`, `.3` and so on).
   3. In the Amazon portal's Set-up, under **Orders from before**, choose **Import orders** and pick the file (or several). The widget sends a large file in pieces.

Importing again later is safe: a line already imported is updated, never doubled. Until either is done the portal's state is `needs-setup` and names both ways in.

## States

- `needs-setup`, naming the body's Set-up and the export, until anything was imported or read; while Amazon wants a sign-in, the step is "Sign in to Amazon in your browser"; with the browser linked and the store allowed but drawn reading off, the step is that switch (or the export).
- `ready` once anything was imported or read through the browser.
- **Attention**: a sign-in page or a robot check stops the reading at once and shows "Sign in to Amazon in your browser"; the portal never tries to get past one, and the next good read clears it. A page that doesn't read as the page it should be shows "Amazon changed its pages" until the reader is fixed by a core install.

## If you had connected Gmail

The portal no longer reads Amazon's order emails (ADR-0051 supersedes ADR-0047): Amazon stopped naming products in them. Its stored Google client and Gmail tokens are deleted at the portal's first state check after the update, and its two tables are dropped. If you had connected it:

- remove the app's access in your Google account's security settings (**Third-party apps with account access**);
- the Google Cloud project you made for it can be deleted.

## The widget

`ui/`, in the panel family, one file per section (`docs/design/amazon.md` has the rules): the state line (when the browser last read, with **Refresh**; amber when Amazon wants a sign-in, with **Open Amazon**), **Arriving** (soonest first, a row opens the order), the cart (pictures, steppers, the "about" total and **Open on Amazon to confirm**), **Buy again** (the products bought most with **Add**, and a search over everything bought), **Orders** (by order, with All, Arriving, Delivered and Cancelled, a search, and Show more) and the **Set-up** fold (its four steps, then the export under "Orders from before"), open only while the portal has nothing. With nothing imported or read, only Set-up shows. On the portal's full page: Arriving, the cart and Set-up on the left, Buy again and Orders on the right. Every product row (a candidate, Buy again, a cart line, an order's line) opens its page on Amazon from its picture and name; the link is `productUrl()`'s, never a page's (#1036). The console tile and the rail's line (the portal's own `line` view, #1037) say the attention text, today's line, what arrives today or is on the way, the cart or the last order, in that order. Pictures come from the portal's own copies (`amazon.picture`), never from Amazon.

## Matching

`amazon.basketAdd` and `amazon.usual` match the owner's words against the names of the products they have ordered (`server/match.ts`): every word has to match a word of the name, exactly, as a plural or as a prefix; only when nothing does, a typo is allowed on a word of 6 letters or more ("brocolli"), so "pasta" never becomes "Tomato Paste". A product whose head noun is the last word asked for comes first ("milk" is Whole Milk before Milk Chocolate), then the one ordered in the most separate orders, then the most units, then the most recent. An ASIN matches its product. Cancelled lines don't count. A wish that matches nothing comes back as `unmatched`, and Silas says so.

The add-to-cart link is Amazon's add-to-cart form, `https://<store>/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`, on the Amazon store most of the owner's orders came from (`server/cart.ts`, an allow-list of Amazon's own hosts). Grocery products from Amazon Fresh or Whole Foods may not go into the standard cart through it; each product also links to its own page. Only the confirm (`amazon.basketConfirm`) makes the link, for the lines not yet sent. A sent line leaves the cart once an order placed on or after the day it was sent, and first seen after it, holds its product (the order reader sees it; the line's words go onto that order, and the wish it was picked for becomes `ordered`), and a sent line no order answers is cleared after 14 days. The form is Amazon's documented one but was not tried against a real cart while this was built: the owner's first confirm is its first real use.

## Actions

| Name                   | What                                                                                                                                                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `amazon.overview`      | Counts, the date range, when the order lines last changed, the 10 products bought most and the basket. A tool.                                                                                                                                              |
| `amazon.orders`        | The order lines, newest first, filtered by words in the name and by day, each with its order's status and days. A tool.                                                                                                                                     |
| `amazon.arriving`      | The orders on the way, soonest first, with their status, expected day and products; `today` adds the ones delivered today. A tool.                                                                                                                          |
| `amazon.order`         | One order by its id, with its products and, for a product the cart sent, the owner's words for it (`asked`): what To-do reads after `amazon.ordered`. A tool.                                                                                               |
| `amazon.orderList`     | Whole orders, newest first, each with its day, total, status, days, its page on the store and its products; by words, by status (`arriving`, `delivered`, `cancelled`, `all`) and `before` for the next page. A tool.                                       |
| `amazon.picture`       | A kept product picture's bytes. The widget's only; not a tool, not automatable.                                                                                                                                                                             |
| `amazon.refresh`       | Reads the store's pages again through the owner's browser now (the orders, the wishes waiting for a search, today's prices), and answers where the reading stands. A tool, not automatable; `may: ask`.                                                     |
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
  - `amazon.ordered` (not retained), once when the reader first sees an order placed since it began reading, or one that holds a product the cart sent: `{ orderId, items, units, at }`. To-do listens and reads the words through `amazon.order`.
  - `amazon.delivered` (not retained), once when such an order shows as delivered: `{ orderId, items, units, at }`.
  - `amazon.priceMoved` (not retained), when Buy Again shows a product ordered at least twice in 12 months 10% or more under the last price paid (`down`) or 15% or more over it (`up`): `{ asin, wasMinor, nowMinor, currency, pct, direction, at }`. Once per move: not again until the price moves 5 more points, turns the other way, or the owner orders it. No name (ADR-0026: no free text in a named event); `amazon.usual` has it. The Deals portal listens.

## Today's prices

Amazon's **Buy Again** page (`/gp/buyagain`) lists what the owner bought before, with today's price, and it arrives whole when the owner's browser fetches it. The job `amazon.readPrices` is checked hourly (caught up after sleep) and reads it through `ctx.browser` at most six pages a day, going on from the page the day before stopped at and round to the first after the last, so every product on a long list gets a price within the week (#1039). With no bought product known it reads nothing and leaves the day open; once a read or an import adds products, today's prices are read once more, within the day's six pages. With no browser linked or the browser closed it reads nothing and the state line says so. The owner's **Refresh** reads it too, on the same terms. Each product the owner bought gets its price for the day in `amazon_prices`; a product never bought is not kept. The body's Buy again rows show the price now beside the last price, green with "12% less than last time" when lower, and its **Prices** list (`amazon.prices`, a tool for Silas too) shows what costs other than last paid, rises first: "paid $9.99 on Mar 1, today $11.99, +20%". The daily line adds "n things you buy cost more today"; a rise worth `amazon.priceMoved` starts the nudge `amazon.priceRose`, which ships off. No AI and no paid price service.

## Telegram

`/amazon` opens with what arrives today and tomorrow, then shows the cart waiting for the confirm with **Confirm and open** (`/amazon confirm`, which answers with the add-to-cart link: Telegram buttons here run commands, so the link comes in the text), the link of the lines already sent, each open wish with its top three candidates and a **Pick** button each, and **Empty the cart**. `/amazon shop oat drink, phone stand` runs `amazon.shop`; `/amazon drop <id>` drops a wish; `/amazon clear` empties the cart. No AI.

## Silas

The manifest's keywords (order, cart, basket, groceries, shopping…) and the words of the owner's own product names (the `terms` hook: "broccoli", "oat milk") bring the portal's tools into a message, so "I need 5 broccoli" reaches it without naming Amazon. Every write ships as `ask` (ADR-0025: nothing that writes ships as `auto`), so the owner's own message is the OK: "shop for oat drink and a phone stand under 20" reaches `amazon.shop`, and Silas ends its reply with the cart and the confirm. It never says anything was ordered: only that the cart is ready or was opened. Searching is kept small: at most 10 searches a day, only for a thing the owner asked for, never from a job; with the browser closed a wish waits in "looking" and says so, and the owner's **Refresh** searches it.

## Data

- `amazon_lines`: one row per product per order (the key is the order id and the ASIN), with the name, quantity, the price of one in minor units and its currency, the status, the export's Website value, when it was ordered and the owner's day, where it came from (`export` or `browser`), the product's picture (a blob id) and, when the cart sent it and this order then held it, the owner's words for it (`asked`). Sensitivity: `finance`.
- `amazon_unread`: one row per order the reader saw but could not read (#1034): its id, day and store; it leaves when a later read reads the order.
- `amazon_orders`: one row per order, with its total, its status in the portal's words (`ordered`, `shipped`, `out-for-delivery`, `delivered`, `cancelled`, `returned`, `unknown`), the day it is expected and the day it came, the store and its source. The export fills it on import (the total from Total Owed; an exported order is delivered, cancelled or returned, never on the way). Sensitivity: `finance`.
- `amazon_state`: when the browser was last read, when the orders list was last read (`ordersAt`, #1031), the attention text, the day the order reader began reading and the day's counters. Never a page, a URL or the owner's words.
- `amazon_basket`: one row per product waiting for the cart, with its amount, the words it came from, its state (`added`, `proposed`, `sent`), why it is there (`owner`, `usual`, `picked`), the price when it went in and when it was sent. Sensitivity: `finance`.
- `amazon_prices`: one row per product per day (key: ASIN and day) with the price now in minor units and its currency, whether it is in stock and when it was seen; rows older than 400 days are pruned at each read. A price the owner paid is on the order line, not here. Sensitivity: `finance`.
- `amazon_wishes`: the things the owner asked to shop for, with the words, how many, the most to pay, the state (`looking`, `pick`, `none`, `carted`, `dropped`, `ordered`), up to 5 candidates (ASIN, name cut to 120 characters, price, stars, ratings, picture) and who asked. Sensitivity: `finance`.
