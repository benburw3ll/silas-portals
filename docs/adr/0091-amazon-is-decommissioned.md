# 0091. Amazon is decommissioned, and the browser link and the Silas extension with it

- Status: Accepted (2026-12-07: the owner asked for Amazon to be decommissioned)
- Date: 2026-12-07
- Deciders: the owner ("anything with the Amazon cart we can ignore; we should just decommission Amazon, it didn't work well"); drafted by Claude from that ask and the code as built (#1443)
- Supersedes: [0044](0044-amazon-orders-by-export-cart-by-link.md), [0051](0051-amazon-orders-from-the-owners-browser.md), [0052](0052-the-browser-link-may-read-a-drawn-page.md), [0053](0053-a-portals-set-up-drives-the-browser-link.md), [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md), [0079](0079-the-cart-fills-unattended.md) and [0080](0080-a-cart-ask-confirms.md). Supersedes in part [0089](0089-deals-beats-a-web-search.md): decision 1 (a hunt reads the owner's own Amazon page) and the Amazon half of decision 8 (the button that put a find in the Amazon basket).

## Context

The Amazon portal (`plugins/amazon`, O31, O34, O43) read the owner's orders through the owner's own browser, kept a basket Silas built from what the owner usually buys, and filled Amazon's carts in that browser, also with nobody at the PC, after the owner's confirm. Reading and acting went through the browser link: a native messaging host core registered for the Windows user, a token scope of its own, a socket route, and the Silas extension, which fetched pages, read drawn ones and clicked and typed on a store the owner switched on (0051 to 0054, 0079). An "<item> x3" message on Telegram confirmed the cart with no Run press (0080). Deals and To-do read Amazon through core: the orders became purchases, Amazon's price now became a price source and an alert, a hunt read the owner's signed-in price, coupon and Subscribe & Save first (0089), and a press could put a find or a shopping list's lines in the Amazon basket.

A check of real use on 2026-12-07, over 14 days, found the portal switched off in the owner's home, its last cart fill on 2026-11-28, and the cart ask failing three runs of three on the real model (#1399). Deals was in real use: seven hunts in the same 14 days. The owner then asked for Amazon to be decommissioned: gone from the app, not only switched off.

No other portal declares a browser host or calls `ctx.browser`: the browser link and the extension existed only for Amazon.

## Decision

1. **The Amazon portal is gone from the build.** Its plugin folder, its widget and body, its actions, events, jobs, nudge, alerts, Telegram messages and tools for Silas go, with core's Amazon-only paths: its room in the layout, the named handlers that kept "buy" from loading its tools, and the fake store core's tests filled carts in.
2. **The cart ask goes.** The own-ask through of 0080 (an amount in the owner's own typed words confirming `amazon.basketConfirm` with no Run) is removed from the tool loop. [0056](0056-a-telegram-message-runs-the-changes-it-names.md), [0059](0059-outside-content-is-data.md), [0061](0061-outside-hold-ten-minutes.md) and [0062](0062-more-of-the-same-change-runs.md) stand as they were before 0080 amended them, with no exception for any action.
3. **The browser link and the Silas extension go.** `ctx.browser` and the manifest's `browserHosts`, `browserDrawnHosts` and `browserActHosts` leave the SDK; the native messaging host, the `browser` token scope, `/v1/browser/socket`, the proof key the host checked, `cli browser link | unlink | status`, the doctor's Browser link line, the hub's Browser link card, `SILAS_BROWSER` and `apps/extension` leave core, the hub and the build. A token that still names the scope reaches no route. The installer keeps naming an older build's helper that still holds one of its set-aside folders (#1124): the build installed before this one runs such a helper. `ctx.after`, 0079's way for work to outlast the call, stays in the SDK and core with its test: it is general, and nothing in it reaches a browser.
4. **Deals keeps hunting without Amazon.** It loses every input that came through the Amazon portal, the owner's Amazon account or the extension: the order history and how often from Amazon's orders, Amazon's price now and its drops alert, the read of the owner's signed-in price, coupon and Subscribe & Save, and the "Add to Amazon basket" button. It answers from what is left: its hunts on the web, receipts, the purchases the owner names, the shopping profile and checked prices. A public Amazon listing a hunt finds on the web is a store like any other.
5. **To-do's shopping list loses Amazon.** "Add to the Amazon basket", Amazon as a price source and the tick from an Amazon order go; its prices come from Deals' hunts and the owner's purchases.
6. **What was stored stays.** The Amazon portal's tables, its rows in the migration ledger, its switch, its master values (wants, `may`, nudges), its secrets and its memory facts stay in the data home, unread. Deals' Amazon tables and columns stay in its schema, unread and unwritten, so no migration drops them. So do the browser link's token row and, on the machine, the link's folder in the data home, its two HKCU native-host keys and its Credential Manager entry. Deleting any of it is the owner's call: [docs/install.md](../install.md) has the steps, and removing the extension from the browser is the owner's own click.
7. **Core clears only its own rows that would still act**, as [0074](0074-retired-portals.md) did: a core migration deletes Amazon's jobs' scheduler rows and takes its id out of the console's kept bodies, glance tiles and kept places, and deletes the scheduler rows of the Deals jobs that went. A run of its nudge still open ends at the next tick, and an automation that names one of its actions, events or nudges stays saved, never runs and says why in the hub, as for any portal that is gone.

## Consequences

- Silas can no longer say what the owner ordered or what is arriving, keep a basket or fill a cart, and a hunt no longer knows the owner's own Amazon price or coupons. The real-model eval drops its Amazon scenarios.
- Less red-zone code ships: no program the browser starts, no token that answers a browser, and nothing that can click or type in the owner's browser.
- Until the owner removes the Silas extension from the browser, it keeps trying to reach a host that is gone, once a minute, and says it is not connected. Nothing it does reaches core.
- Amazon back, or any portal that needs the owner's signed-in browser, would be a new portal and a new ADR; the link's design is in this repository's history, and the old tables are there to read.

## Alternatives considered

- **Switch the portal off in the owner's home only.** Not taken: the owner asked for it gone, and an off portal still ships its code, its jobs, its tools and, here, the browser link.
- **Keep a read-only orders import for Deals' purchase history.** Not taken: it would keep the portal's import, its tables and its parser alive for one input, and Deals already learns from receipts and what the owner says.
- **Keep the browser link for a future portal.** Not taken: no portal uses it, and it is the riskiest code in the build.
- **Drop the Amazon tables and the link's leftovers in a migration.** Not taken: deleting the owner's data is the owner's call, and tables nobody reads cost nothing.
