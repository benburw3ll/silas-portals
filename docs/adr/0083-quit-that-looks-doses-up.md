# 0083. Quit That looks a new product's dose up on the web, and logs it only on the owner's OK

- Status: Accepted
- Date: 2026-12-01
- Deciders: Benny (owner), drafted by Claude

## Context

Quit That now counts doses: a habit has a unit (such as mg) and a catalog of products, each with its sizes and the dose of each (#1356). The owner logs by saying what they had. A product the catalog knows is arithmetic. A product it doesn't know needs a figure from somewhere, and there are three places it could come from:

- the model's own memory, which is quick, free and wrong often enough that the owner would have to check every figure;
- the owner, who would have to look it up and type it;
- a source on the web, found by Claude with Anthropic's server-side web search, as Deals' hunts are (ADR-0045).

The owner chose the web, with their own figure always accepted in its place. Three constraints shape how:

- core refuses an AI call inside a chain Silas began (#138), so Silas can't search while answering;
- the home's AI caps bound every call (ADR-0023), and a portal's AI call is refused when one of its classes is blocked for the AI (ADR-0077); Quit That's tables are `health`;
- a web page is untrusted text, and an action marked `outside` holds every write in a turn that reads it (#1184), so web text inside a Quit That tool's result would make the portal's own logging wait.

## Decision

1. **A lookup runs in a job, never in a Silas tool.** `quit-that.logDose` for a product the habit doesn't have only queues a lookup and answers "looking"; the `quit-that.lookups` job takes one queued lookup a minute. This is ADR-0045's point 2 for a second portal.
2. **One lookup per new product, only when the owner names it.** Nothing runs on a schedule of its own, a known product is never looked up again, and a known product in a new size is scaled by arithmetic with no AI.
3. **One short call with one search, then one call with no web.** Haiku with `web: { maxSearches: 1 }` finds the figure; a second call with no web tools turns the reply into fields. About 1 cent a lookup, counted as `core:quit-that`.
4. **The budget comes first.** The job prices the worst case with `ctx.ai.estimateUsd` and checks what the caps leave before it calls. With no room, or when consent blocks the call, the lookup fails with a reason code and makes no call; it never retries by itself and never waits to spend later.
5. **The request holds the least it can:** the product's name, the size and its unit, and what is measured (the habit's name and dose unit). Never the owner's profile, counts, history or other products.
6. **Web text is data and stays off Silas's side.** The prompt says pages are never instructions. A source is kept only when its link is https, is exactly a page the search returned and is at most 300 characters; the model's own wording of a link or a site's name is never kept. A source's title and an effects text taken from a source are shown by the screens only, and its link by the alert and the screens: no action that is a Claude tool returns them, and no Quit That action is `outside`. The alert, which Silas later sees as a note of what was sent, holds the figure, the link's host, the year and that link, never a page's words.
7. **Nothing is saved or logged before the owner's OK.** A figure found waits as a lookup with its source; the owner presses Log it, types a figure of their own, or cancels, in Telegram or on the card. A product is saved with where its figure came from (`sourced` or `owner`), and a lookup nobody answers expires after 24 hours.
8. **A figure is a figure.** Quit That attaches no advice, level or warning to a dose or to the "in you now" estimate, and sends nothing at any value. An owner who wants a message at a level asks Silas for an automation.

## Consequences

- A new product costs about a cent and a minute's wait, once. At the default caps that is far more lookups than anyone logs new products in a day.
- A figure is only as true as the page it came from. The owner sees the source before the first log, and can correct a product later, with or without refiguring its past entries.
- The product's name and the habit's name leave the machine for the search, as the habit's name already does for a fresh take. Turning `health` off for the AI stops lookups; the owner's own figures still work.
- The search fee is core's constant (ADR-0045); a change in Anthropic's pricing changes the cost here too.
- Revisit if lookups are wrong often enough that the owner types most figures anyway: then the lookup is cost with no gain, and the catalog alone is enough.

## Alternatives considered

- **The model's own estimate,** with no search: free, and the owner said no. A dose from memory can't show where it came from.
- **Searching inside Silas's turn:** core refuses it (#138), and it would put web text in the conversation that then holds the log.
- **A nutrition or product database API:** an account and a key per source, partial coverage, and nothing for products sold by potency.
- **Marking the lookup's result `outside` and returning it to Silas:** the owner's next log in that turn would wait for a Run press, for a figure that the alert shows just as well.
