# Deals

Finds what the owner buys for less: the same product at another store, a coupon or cashback, a bigger pack with a lower unit price, or a generic version that holds up. It learns what they buy again and again (from receipts, Amazon once linked, and what they say), and for the items they watch it hunts again by itself and sends a message when it finds one cheaper. Nothing is ever bought here: a deal is a link the owner opens.

## How a hunt runs

A hunt calls Claude with web search, so it never runs inside a Silas tool (#138): `deals.find`, the widget, `/cheaper` and a photo only queue one, and the results arrive by message.

1. **Queued.** A row in `deals_hunts` with what was asked, how hard to look (`quick` or `deep`), whether generic versions count, and the baseline: what the owner pays now, where and for which pack size, when known. Asking for the same words while a hunt for them is still open answers that hunt instead of queuing another.
2. **The budget gate.** Every minute `deals.runHunts` takes the oldest queued hunt (else the oldest ones waiting) and checks that its most expensive run (`huntCeilingUsd` in `server/budget.ts`) fits in what the home's AI caps leave today. The portal's own sweep keeps half of what is left for the owner's asks. A hunt that doesn't fit is `waiting`, with the reason; the owner hears of it once, for a hunt they asked for, and it runs by itself when there is room (after midnight, when the daily caps reset).
3. **Running.** `runHunt` (`server/hunt.ts`) runs the plan of its depth (`server/plan.ts`): a few short calls with web search, one per angle (other stores, coupons, bigger packs, generics), then one call with no web tools that turns the findings into offers. Stores and offers the owner marked wrong are passed in, so it skips them, and so is the shopping profile (below). `server/money.ts` works out each offer's landed price (price plus shipping, less a coupon this order can use: never one under its minimum, in the price already, or for a first order at a store the profile doesn't say the owner never ordered from), its unit price and its savings against the baseline, and ranks them.
4. **Done.** The offers are saved best first, the item it was for is marked hunted, `deals.huntDone` goes out, and the results go to the owner: `deals.found` for a hunt they asked for, `deals.cheaper` for a sweep hunt that beat the owner's threshold.
5. **Failing.** A cap reached mid-hunt puts it back to `waiting`. Any other failure queues it again once; the second failure leaves it `failed` with a plain reason, and the owner hears of it. A hunt left `running` for 15 minutes (core restarted mid-hunt) counts as a failed try.

## Actions

| Action              | What it does                                                                                                                                                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `deals.overview`    | Counts of items and watched ones, hunts waiting, the latest 5 hunts and today's AI budget for hunts.                                                                                                                                                                                                                                       |
| `deals.find`        | Queues a hunt (`query`, optional `paid`, `currency`, `store`, `size`, `depth`, `generics`, `watch`). `paid` is in the currency's main unit; the currency defaults to the one used last, else USD. With `watch`, the item is watched too. Answers the hunt and a note on what happens next, with the quick hunts left today.                |
| `deals.results`     | One hunt with its offers, best first; the latest without `huntId`.                                                                                                                                                                                                                                                                         |
| `deals.hunts`       | Hunts, newest first, by words in what was hunted and by status.                                                                                                                                                                                                                                                                            |
| `deals.cancel`      | Cancels a hunt that is `queued` or `waiting`; any other refuses (`not_cancellable`, 409).                                                                                                                                                                                                                                                  |
| `deals.items`       | What the owner buys, most bought first, with the best offer of each item's latest hunt.                                                                                                                                                                                                                                                    |
| `deals.watch`       | Starts or stops watching an item, adding it when new.                                                                                                                                                                                                                                                                                      |
| `deals.bought`      | Notes a purchase (source `chat`) and sends `deals.purchaseNoted`.                                                                                                                                                                                                                                                                          |
| `deals.forget`      | Forgets an item and its purchases; its hunts stay, untied from it, and the sweep's hunts for it not yet run are cancelled.                                                                                                                                                                                                                 |
| `deals.rate`        | Keeps the owner's verdict on an offer, `good` or `wrong`; wrong ones teach later hunts what to skip.                                                                                                                                                                                                                                       |
| `deals.readReceipt` | The widget's: reads a receipt photo or PDF and notes each line as a purchase. Not a tool, not automatable.                                                                                                                                                                                                                                 |
| `deals.compare`     | Prices a list (1 to 50 names with a quantity), no AI and no web: each thing's cheapest `ListPrice`, whether it is fresh (7 days), a look-up under way, and the stores cheapest for something with their totals, cheapest first.                                                                                                            |
| `deals.findMany`    | Queues a quick hunt (generics on, asked via `list`) per name with no fresh price and none under way, in the list's order, only as many as today's `quickHuntsLeft` holds after the hunts already waiting. Answers `queued`, `skipped` (`fresh`, `running`, `budget`) and a note.                                                           |
| `deals.shopping`    | Reads the shopping profile (no input) or changes it: `add` / `remove` lists (`stores`, `ordered`, `memberships`, `wishes`, `cashback`, `cards`), `pickup`, `area` (`''` clears it), one `store`'s delivery rules (amounts in the main unit, 0 clears), `saleWeek` and `endSaleWeek`. Answers the whole profile and a note of what changed. |

The portal master asks before every write (`may: ask`).

**The shopping profile** (`server/shopping.ts`, #1161): what every hunt knows about where the owner shops, and only what they gave. A store is in it once they name it; taking it out deletes it, and `shops: false` keeps it as one they don't use. `ordered` is not said until they say: it reads as ordered, so a first-order or new-customer coupon comes off a hunt's price only at a store they said they never ordered from (`remove.ordered`). A store added from a short table of big stores' usual free-delivery minimums (`USUAL_FREE_DELIVERY`) gets that minimum, in the owner's last currency only, and the note says so for them to correct. A standing wish about deals goes here, never to Silas's own rules: only this profile reaches a hunt. A hunt's prompts carry the stores (the ones they use first; others are still reported, after them), memberships, pickup once said, cashback, cards and wishes; the area goes only into the searches' prompt, and logs keep counts.

**A list's prices** (`server/list.ts`, for the To-do portal's shopping list): `deals.compare` matches each name to a known item (`findItem()`) and gathers up to three prices, each a `ListPrice` with its `source`: `hunt` (the best find of the item's last finished hunt, else of the newest finished hunt for the same words), `purchase` (what the owner last paid, and where) and `amazon` (`amazon.usual` through core, used only when the product's name has every word of the list's name; with the Amazon portal off or refusing, it is skipped). The cheapest is the lowest landed price in the list's currency (the one most prices are in). Hunts asked via `list` send no `deals.found` (the list shows them, reading again on `deals.huntDone`); the budget gate and the caps hold for them as for any hunt.

## Events

- `deals.updated` (retained), for the widget: `{ items, watching, queued, at }`, sent when hunts, items or offers change.
- Named events (ADR-0026), not retained, with ids, counts and percents only:
  - `deals.huntDone`: `{ huntId, offers, found, savingsPct, at }` when a hunt ends; `found` says whether an offer beats the baseline, `savingsPct` is the best one's (0 when none).
  - `deals.cheaperFound`: `{ itemId, huntId, savingsPct, at }` when a sweep hunt finds a watched item cheaper by at least the alert's `minSavingsPct`.
  - `deals.purchaseNoted`: `{ itemId, at }` when a purchase is noted, by `deals.bought` or a receipt.

## Jobs

- `deals.runHunts`, every minute (quiet, no catch-up): runs at most one hunt, within the budget, and sends the day's Amazon drops once (below).
- `deals.sweep`, daily at 09:00: queues a quick hunt for up to `huntsPerDay` watched items due for one (not hunted lately, the soonest to be bought first), skipping any with a hunt still open. A watched item whose Amazon price rose above what the owner paid gets that price, at Amazon, as its hunt's baseline, so "cheaper" is measured against what it costs today. Nothing is hunted because of a price move alone.
- `deals.learn`, daily at 03:30 (no catch-up): works out again how often each item is bought, and reads new Amazon orders once the Amazon portal is linked.

## Alerts

- `deals.found`: the results of a hunt the owner asked for, keyed by the hunt's id: its verdict and the top 3 offers (the store as a link, landed price, savings, coupon). Buttons: **Watch it** (watches the item with the hunt's baseline) and **Search harder** (queues a deep hunt for the same words), shown when they apply. It also says once that a hunt waits for the budget, and when one failed.
- `deals.cheaper`: a watched item the sweep found cheaper, keyed by the hunt's id. Buttons: **Search harder** and **Stop watching**. Options, on the hub's Silas page:
  - `huntsPerDay` (0 to 5, default 1): watched items hunted again each day; 0 for never.
  - `minSavingsPct` (1 to 90, default 10): the least savings worth a message.

- `deals.amazonDrop`: off until the owner turns it on. At most one message a day, keyed by the day, with every drop of the day: "Example Oat Drink is 15% cheaper on Amazon today". It goes once the day's moves settled (5 minutes with none); a drop heard after it waits for tomorrow. Buttons: **Add to the cart**, which calls `amazon.basketAdd` (in `uses`) in the owner's own chain, the press, and **Not now**.

A button's answer keeps the results in the message, with a line saying what it did.

## Telegram

`/cheaper` and `/deals`, and photos captioned "cheaper" or "receipt" (`server/intake.ts`), answered without Silas.

## Where the data comes from

- **Hunts:** Claude with web search, through core's AI service, so every call is capped and counted (ADR-0008, ADR-0023). Web pages are untrusted: nothing in them is an instruction, and an offer's link is one the search really returned.
- **Amazon's price now:** the Amazon portal's `amazon.priceMoved` (in `listens`) sets the price on the item with that product (`amazon_now_*` on `deals_items`) and sends `deals.updated`; nothing else. `Item.amazonNow` is `{ price, seenAt, pct }`, and the widget's row says "On Amazon now 8.49, 15% under what you paid" in green, or "On Amazon now 11.20, 18% more" with **Look elsewhere** (`deals.find` on the owner's press, under the caps). `deals.compare` prices a list's thing at Amazon with today's price when the Buy Again page showed it in the last 7 days (source `amazon-now`), else the last price paid there (source `amazon`). Deals reads Amazon only through core (`uses`, `listens`), never its tables.
- **The shopping list:** a To-do line ticked bought (`todo.itemBought`, in `listens`) is noted as a purchase with no price and the event's quantity, under the item source `list`, so the item's cadence counts it. The event holds the line's id only, so its name is read from `todo.shopping` (in `uses`); a line ticked again counts once.
- **What the owner buys:** receipts (one vision call each; the file is never kept), what they tell Silas, the widget, and Amazon's order lines through the Amazon portal's actions once that portal is on and linked. Each sync reads again the lines of the last 90 days, and a line cancelled after it was noted (a later export, or a read of the owner's browser, says Cancelled) is taken back: its purchase goes and its item learns again from the rest, so it no longer counts.

## Tables

Every table is class **finance** (what the owner buys and pays). Ids are UUIDv7, times UTC ISO text, money whole minor units with a currency column beside it.

- `deals_items`: what the owner buys, with its matching key, brand, size, store, last price, purchase count, how often and whether it is watched; Amazon's price now, when it was seen and how far from the last paid, and when the day's drops message told it.
- `deals_purchases`: one purchase of one item, with its store, price, quantity, day and source (`ref` makes an import idempotent).
- `deals_receipts`: a receipt read: store, total, day, line count and what reading it cost. Never the image.
- `deals_hunts`: one hunt: what was asked, its depth, status, baseline, verdict, searches, cost, tries and error.
- `deals_offers`: one offer a hunt found: store, title, link, price, shipping, coupon, landed price, size, quality, why, confidence, rank and the owner's verdict.
- `deals_stores`: a store in the shopping profile: its name and matching key, whether the owner shops and has ordered there (null until said), its free-delivery minimum and delivery fee with their currency, free pickup, and counts of finds there marked right or wrong and of hunts the owner's own find beat.
- `deals_shopping`: the rest of the profile, one row (`profile`): pickup (null until said), the area, and the lists, each a small JSON column read whole: memberships, wishes, cashback portals, store cards and named sales.

## Setup

None. Hunting uses core's AI service and its key; Amazon purchases come in once the Amazon portal is linked.

## What a hunt costs

Each hunt is a handful of short Claude calls plus the web searches they run, which are billed per search on top of the tokens. A quick hunt (Haiku, two angles of up to three searches each, then one Haiku call to structure them) costs a few cents; a deep one (four angles of up to three searches and one page fetch each, then a Sonnet call) costs several times that. The most each can cost is `huntCeilingUsd` in `server/budget.ts`, which the hunts job checks against the caps before every hunt; `deals.overview` and `deals.find` say about how many quick hunts fit in what is left today.
