# 0090. Search hard looks everywhere, and a second-hand find must clearly beat new

- Status: Accepted
- Date: 2026-12-07
- Deciders: the owner (asked for Search hard to find what a quick hunt can't: used, refurbished, open box and odd shops, #1431), drafted by Claude
- Amends: [0089](0089-deals-beats-a-web-search.md) (decision 2, what a deep hunt runs; decision 3, what it costs) and [0045](0045-deals-hunts-with-capped-web-search.md) (decision 3, the angles)

## Context

A deep hunt (the owner's "search hard", "Search deeper" on a message, `/cheaper deep`) ran the quick hunt's angles plus bigger packs, with a fourth search in each. It found what a quick hunt finds, a little more often. What it could not find is where the big savings on a durable thing usually are: a used listing on a marketplace, refurbished or open-box stock, an outlet, a liquidator or a small shop nobody has heard of. Those finds bring two risks a new-only hunt never had. A second-hand find can win on price while being worse, and a listing far below every other price is often not real.

## Decision

1. **Search hard has seven angles.** A deep hunt runs other stores, coupons, bigger packs, generics (unless the owner wants the exact brand), used listings, refurbished and open-box stock, and outlets, liquidation and small shops, four searches each, any real seller counting. A quick hunt is unchanged.
2. **Every offer has a condition.** `new`, `open_box`, `refurbished` or `used`, from the notes (new when they say nothing, never better than they give), and the page's own when the check reads one. The answer names a second-hand condition beside the winner and gives the best new price under it.
3. **A second-hand find leads only when it clearly beats new.** It never ranks above a new find of the same product that it doesn't beat by its margin, like for like, and it wins only when it saves at least its margin on what the owner pays: open box 5%, refurbished 10%, used 15%. The guard is applied last, after every other ordering rule. With no pack size to compare and no price to beat, the finds of the very product rank by what they cost, the sure ones first, so the cheapest by a margin still leads. A used listing counts by a fixed price only: an auction by its buy-it-now price, never by a bid.
4. **Too good to be true is left out.** A new find of the very product that no page confirmed, priced under half the median of the other new finds that compare with it (else under half of what the owner pays), is left out, and the hunt says how many it left out. A find whose page check ran without confirming it says so in its why.
5. **It stays one bounded run under the caps.** The stores angle runs alone, then the others three at a time; a cap that stops one lets the rest of the hunt run on and say which searches did not run. The deep plan opens the top six finds' pages, three at a time, and structures with Sonnet. Its most expensive run is about $0.47 at today's prices (it was $0.28), under the portal's $0.50 a day at the default caps, so three quick hunts or one deep one fit the default day. The caps and their path are untouched (ADR-0023), and every call stays under Haiku's long-context line.

## Consequences

- A deep hunt uses most of the portal's default day: after one, a quick hunt waits for the next day unless the owner raises the caps, which only the owner does.
- A used or refurbished find can still be a bad buy (a worn part, a short warranty, a seller with no record). The margins are the guard, the why names what to check, and the owner decides.
- The too-good-to-be-true filter can leave out a real clearance price. It only leaves out a find no page confirmed, and the hunt says it did; if real finds are left out often, the share (`FAR_BELOW`) is the knob.
- Small shops and marketplaces raise the chance of a scam page. Web pages stay untrusted: a link is one the search returned, and the search prompt names the doubt signs (a site whose name imitates a brand among them).

## Alternatives considered

- **A third depth for second-hand finds:** one more choice for the owner to make, when "search hard" already means look everywhere.
- **Leaving second-hand finds out of the ranking, in a list of their own:** the owner asked for the cheapest real option, and a find that clearly beats new should lead.
- **Letting the model judge what is too good to be true:** it praised finds the page check later dropped; a price far below the rest is arithmetic, and code can say exactly what it left out.
- **Raising the per-portal day so a quick and a deep hunt still fit together:** the caps are the owner's alone (hard rule 3).
