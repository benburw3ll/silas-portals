# Amazon

The owner's Amazon orders, and a basket built from what they usually buy. "I need 5 broccoli" to Silas puts 5 of the broccoli product the owner has ordered most into the basket; the basket becomes one Amazon add-to-cart link, and the owner confirms on Amazon's own page. Nothing is ever bought here, and the portal never signs in to Amazon or reads its pages (ADR-0044). The orders come from Amazon's export. No AI: Silas turns the words into tool calls, and the portal's matching is deterministic.

## Setting it up

Amazon has no API for a shopper's own orders, so the orders come from Amazon's own export:

1. On Amazon, open **Account > Request your data** (Privacy Central), choose **Your Orders** and submit. Amazon emails a download link, usually within a few days.
2. Unzip it and find `Retail.OrderHistory.1/Retail.OrderHistory.1.csv` (a long history has `.2`, `.3` and so on).
3. In the Amazon portal, choose **Import** and pick the file (or several). The widget sends a large file in pieces.

Importing again later is safe: a line already imported is updated, never doubled. Until the first import the portal's state is `needs-setup` with that step, and Silas gets none of its tools.

Only the order id, the date, the ASIN, the product name, the quantity, the price of one and the order status are kept. The export's addresses, payment method, tracking numbers and gift columns are never read.

### If you had connected Gmail

The portal no longer reads Amazon's order emails (ADR-0051 supersedes ADR-0047): Amazon stopped naming products in them. Its stored Google client and Gmail tokens are deleted at the portal's first state check after the update, and its two tables are dropped. If you had connected it:

- remove the app's access in your Google account's security settings (**Third-party apps with account access**);
- the Google Cloud project you made for it can be deleted.

## The widget

`ui/`, in the panel family: the counts and the date range, the basket with its amounts and **Open on Amazon to confirm**, the products bought most with **Add**, a search over what the owner has bought, the recent orders and **Import**. On the portal's full page the basket and the usual products sit beside the orders.

## Matching

`amazon.basketAdd` and `amazon.usual` match the owner's words against the names of the products they have ordered (`server/match.ts`): every word has to match a word of the name, exactly, as a plural or as a prefix; only when nothing does, a typo is allowed on a word of 6 letters or more ("brocolli"), so "pasta" never becomes "Tomato Paste". A product whose head noun is the last word asked for comes first ("milk" is Whole Milk before Milk Chocolate), then the one ordered in the most separate orders, then the most units, then the most recent. An ASIN matches its product. Cancelled lines don't count. A wish that matches nothing comes back as `unmatched`, and Silas says so.

The add-to-cart link is Amazon's add-to-cart form, `https://<store>/gp/aws/cart/add.html?ASIN.1=…&Quantity.1=…`, on the Amazon store most of the owner's orders came from (`server/cart.ts`, an allow-list of Amazon's own hosts). Grocery products from Amazon Fresh or Whole Foods may not go into the standard cart through it; each product also links to its own page.

## Actions

| Name                 | What                                                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `amazon.overview`    | Counts, the date range, when the order lines last changed, the 10 products bought most and the basket. A tool.                                                     |
| `amazon.orders`      | The order lines, newest first, filtered by words in the name and by day. A tool.                                                                                   |
| `amazon.usual`       | The owner's products matching a few words, best match and most bought first. A tool.                                                                               |
| `amazon.basket`      | The basket and its add-to-cart link. A tool.                                                                                                                       |
| `amazon.basketAdd`   | Adds wishes (`{ query, quantity }`) to the basket, each matched to the owner's usual product; returns the matches, the unmatched and the link. A tool; `may: ask`. |
| `amazon.basketSet`   | Sets one product's amount; 0 takes it out. A tool; `may: ask`.                                                                                                     |
| `amazon.basketClear` | Empties the basket. A tool; `may: ask`.                                                                                                                            |
| `amazon.import`      | Imports one `Retail.OrderHistory` CSV's text. The widget's only; not a tool, not automatable.                                                                      |

## Events

- `amazon.updated` (retained), for the widget: `{ orders, lines, basketUnits, at }`.
- Named events (ADR-0026):
  - `amazon.imported` (not retained), after an import (`added` is 0 when it only refreshed lines), so the deals portal takes back a cancelled order: `{ added, orders, at }`.
  - `amazon.basketChanged` (retained), when the basket changes: `{ lines, units, at }`.

## Telegram

`/amazon` shows the basket and its link, with **Empty the basket**; with an empty basket it shows the products bought most. `/amazon clear` empties it.

## Silas

The manifest's keywords (order, cart, basket, groceries, shopping…) and the words of the owner's own product names (the `terms` hook: "broccoli", "oat milk") bring the portal's tools into a message, so "I need 5 broccoli" reaches it without naming Amazon. The basket's writes are `ask`: Silas says what it will add and waits for the owner's OK.

## Data

- `amazon_lines`: one row per product per order (the key is the order id and the ASIN), with the name, quantity, the price of one in minor units and its currency, the status, the export's Website value, when it was ordered and the owner's day. Sensitivity: `finance`.
- `amazon_basket`: one row per product waiting for the cart, with its amount and the words it came from. Sensitivity: `finance`.
