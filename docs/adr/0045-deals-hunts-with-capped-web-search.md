# 0045. Deals hunts the web through core's capped AI service

- Status: Accepted
- Amended in part by: [0089](0089-deals-beats-a-web-search.md) (decision 3: a quick hunt also searches coupons and opens its top three finds' pages; decision 6: a hunt the owner asked for reads their own Amazon page through the Amazon portal) and [0090](0090-deals-search-hard-looks-everywhere.md) (decision 3: a deep hunt runs seven angles, used, refurbished, open box and odd shops among them)
- Date: 2026-11-20
- Deciders: Benny (owner), drafted by Claude

## Context

The owner wants a portal that finds what they buy for less: the same product at another store, a coupon or cashback, a bigger pack with a lower unit price, or a generic version that holds up. They ask by words, a photo or a receipt, from the widget or from Silas, and for what they buy again and again the portal should look again by itself and say when it finds it cheaper.

Finding a price means searching the live web. What exists:

- Shopping and price APIs (Google Shopping through a reseller, Keepa for Amazon's price history, retailers' affiliate APIs): each is an account, a key and a monthly fee, covers part of the market, and none judges whether a generic is as good.
- Scraping store pages from core: against most stores' terms, blocked by bot checks, and breaks without notice.
- Claude with Anthropic's server-side web search and web fetch tools: one key the home already has, any store, and the judgement the owner asked for (is the store brand the same ingredients). It costs a fee per search plus the tokens of what it reads, and a long search loop re-reads all it found at every step, so its cost grows fast with the number of searches in one call.

The home's AI caps (ADR-0023: $1 a day, $15 a month, $0.50 a day per caller by default) bound all of it, and core refuses AI calls inside a Silas tool call (#138).

## Decision

1. **Core offers web tools to plugins.** `AiRequest.web` (`maxSearches`, `maxFetches`, allowed or blocked sites) passes Anthropic's web search and web fetch tools. Core prices the search fees with the tokens, reserves the worst case against the caps before the call (the fees for every allowed search and the prompt's growth as results come back) and records the true cost in the ledger, like every other call. `askJson` refuses `web`.
2. **A hunt runs in a job, never in a Silas tool.** `deals.find` (and `/cheaper`, a "cheaper" photo and the widget) only queues a hunt; the `deals.runHunts` job runs one at a time and the result arrives by the `deals.found` alert and in the widget.
3. **Short calls, not one long one.** A hunt fans out into angles (other stores, coupons, bigger packs, generics), each a short call with a few searches on Haiku, then one call with no web tools turns the findings into offers. Quick hunts run two angles; deep ones (the owner asks to search hard) run four and open pages to check prices.
4. **The budget comes first.** Before a hunt the portal checks what the caps leave today; a hunt that doesn't fit waits for room. A hunt the portal starts by itself (the daily sweep of watched items, `huntsPerDay` on the `deals.cheaper` alert, 1 by default and 0 for never) only runs while half of the portal's daily cap is still free, so the owner's own asks always have room.
5. **Web pages are untrusted.** The prompts say instructions in pages are ignored; an offer keeps its link only when the link's site is one the search really returned, links are https only with trackers and affiliate tags removed, and stores or offers the owner marked wrong are never offered again.
6. **Nothing is bought here.** A deal is a link the owner opens. The portal never signs in to a store and never holds a store credential.
7. **What the owner buys is learned without AI.** Purchases come from receipts (read once by a vision call; the file is never kept), from what the owner tells Silas and, once the Amazon portal is on main, from its orders through `ctx.call` (ADR-0026). How often an item is bought is worked out from the purchases.

## Consequences

- A quick hunt costs a few cents and a deep one more; at the default caps that is a handful of hunts a day. More needs the owner to raise the caps (`cli ai caps set`), which only the owner does.
- Prices are as fresh as the hunt, and only as true as the pages read: every offer carries a confidence and a "why", and the owner opens the store's own page before buying.
- The search fee is a constant in core's pricing, checked on a date like the token prices, and must be checked again when Anthropic's pricing changes.
- Revisit if a shopping API with a free tier covers the owner's stores well: it could feed the same offers table and spare the search fees.

## Alternatives considered

- **A shopping or price API:** a paid account per source, partial coverage, and no judgement of generics.
- **Scraping stores from core:** against the stores' terms and fragile.
- **One long agentic call per hunt:** simpler, but its cost grows with the square of the searches and would spend the portal's day in one hunt.
- **Letting Silas search in the chat:** core refuses AI inside a tool call (#138), and the owner wants results without asking again.
