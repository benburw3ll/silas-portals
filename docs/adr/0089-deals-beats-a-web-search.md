# 0089. A hunt answers from what only the hub knows

- Status: Accepted
- Date: 2026-12-03
- Deciders: Benny (owner: asked for Deals to be "above and beyond" a deal finder, and filed the O36 issues), drafted by Claude
- Amends: [0045](0045-deals-hunts-with-capped-web-search.md) (decision 3, what a quick and a deep hunt run; decision 6, what a hunt may read of the owner's own store account)
- Amended in part by: [0090](0090-deals-search-hard-looks-everywhere.md) (decisions 2 and 3: a deep hunt searches everywhere, used, refurbished and open box too, and costs about $0.47)
- Superseded in part by: [0091](0091-amazon-is-decommissioned.md) (decision 1, the read of the owner's own Amazon page, and the Amazon half of decision 8, the button that put a find in the Amazon basket: Amazon is decommissioned)

## Context

A hunt (ADR-0045) searched the open web and ranked what it found by a price that left out what the order really costs. Asked where a thing the owner buys was cheapest, it gave four stores, no Amazon line and no coupon; the owner then found a coupon on Amazon's own page and bought there. A plain web search gives the same answer. What a web search cannot know is what the hub already holds: what the owner pays and how often, their own signed-in Amazon price, the stores and memberships they use, what they found themselves last time, and how the price moved.

Three things stood in the way. The Amazon portal's `amazon.product` reads a product's page through the owner's browser "only on the owner's own ask" (its contract), and a hunt runs in a job. A quick hunt was sized for six a day under the default per-portal cap, so it ran no coupon search and opened no page. And an offer carried one coupon string and one number, with unknown delivery counted as free.

## Decision

1. **A hunt the owner asked for reads their own Amazon page first.** When the hunt is for something they buy on Amazon (an item with a product id), the hunts job calls `amazon.product` once, for one page, and adds an offer marked as their signed-in price, with the page's coupon and Subscribe & Save. This is the owner's ask run a minute later, so it keeps the Amazon contract's rule. A hunt the portal starts by itself (the daily sweep) and a list's look-ups never read a page. It is a read at the extension's pace (ADR-0051): nothing is clipped, nothing goes in a cart, and with Amazon off, signed out or no browser linked the hunt still runs and says Amazon wasn't read.
2. **Every ask searches coupons and confirms its top prices.** The default hunt runs the stores and coupons angles (and generics unless the owner wants the exact brand), then one more short call, with web fetch only, opens the top three finds' own pages. A find whose page shows another price is corrected, one that is out of stock or another product is dropped, and the rest carry the time they were checked. A page that refuses a fetch stays a search-result price: no bot check is ever worked around. A deep hunt adds the bulk angle and a fourth search in every angle.
3. **The plans stay under the home's caps, at core's price.** The caps and their path are untouched (ADR-0023). At today's prices the default hunt reserves about $0.13 at most (it was $0.08) and a deep one about $0.28 (it was $0.23), so at the default caps about three or four hunts fit a day, a default hunt and a deeper one fit the same day, and the sweep's hunt still fits in its half of the portal's day. Every call still stays under Haiku's long-context line.
4. **Discounts stack in code.** A hunt's AI calls only fill a discount's fields (its layer, amount or percent, cap, minimum, first order, when it pays out). Which discounts combine is decided by `stack.ts`: per-store rules held as data, and for a store with no rules one store-side discount plus cashback. A discount that needs a first order counts only where the shopping profile says the owner has not ordered. An offer has the price checkout charges today, the price after what comes back later (a mailed coupon, a rebate, cashback), and the next order's price when the first differs. Ranking uses today's.
5. **Unknown is not zero.** An offer whose delivery or fees are unknown has no total: it says "fees unknown", and it never outranks a known total within 3% of its price. A store's free-delivery minimum is used only when the profile or the store's page gave it.
6. **The shopping profile is Deals' own data.** The stores the owner uses and has ordered from, their memberships, cashback portals and store cards, whether pickup is fine, an area for local stores, sales they name and their standing wishes for hunts live in Deals' tables, set by `deals.shopping` or the body's card. Only what the owner gives is kept. The area leaves the home only inside a hunt's search prompt, and logs keep counts. A standing wish about deals goes here and not to Silas's rules, which no hunt reads.
7. **The answer is built by code.** The hunt's message and the body's card show the same lines, each worked out from stored offers: the winner, its real total, the comparison with what the owner pays per unit and per year, buy now or wait, and what was checked. The model keeps one sentence of why. Buy now or wait is arithmetic on the item's stored prices, and with under three prices a hunt says nothing.
8. **Still nothing is bought.** The one button under an answer opens the store's checked page, or puts an Amazon find in the owner's Amazon basket through the Amazon portal, on their press only. What else would clear a free-delivery minimum is a suggestion in words.

## Consequences

- Fewer hunts fit a day at the default caps than before. More needs the owner to raise the caps, which only the owner does.
- The coupon, Subscribe & Save and size selectors on Amazon's product page are written from a hand-made page, like the page's other selectors, and are unproven until a real page is read: a field that isn't found is null, never guessed.
- The per-store stacking rules and the big stores' default free-delivery minimums are data in code and go stale. A store the rules don't know gets the cautious default, and a minimum is the owner's to correct in the profile.
- A hunt's search prompt now carries what the owner gave about where they shop. It goes to the AI provider with the rest of the prompt, as the product's name always did.

## Alternatives considered

- **Reading Amazon for every hunt, the sweep's too:** against the Amazon contract's rule, and a daily unattended page read is what gets an account a robot check.
- **Letting the model add up the stack:** it took a first-order discount off an order that couldn't use it (#1186). Arithmetic the owner acts on is code's.
- **Keeping the wishes in Silas's rules and passing them to Deals:** a portal reads no other portal's data (rule 11), and the owner should see and edit what steers a hunt in the portal that hunts.
- **Counting unknown delivery as a typical fee:** a guess shown as a total is how the old ranking misled.
