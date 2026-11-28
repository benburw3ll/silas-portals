# 0079. A cart is filled with nobody at the PC: the act runs unseen, core may start the browser, and the fill outlasts the turn

- Status: Accepted (2026-11-27, in the pull request that builds it)
- Date: 2026-11-27
- Deciders: Benny (owner: "i just want it to put it in automatically i want it run my comptuer when im not home … then i just look at my phoen and its all in my cart is the end goal", on the O43 milestone); drafted by Claude (#1332, #1334, #1335, #1336)
- Amends: [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md) points 1, 3, 6, 10 and 11, and [0053](0053-a-portals-set-up-drives-the-browser-link.md) points 1, 3 and 4. Everything else in both stands: the never lists, the owner's switch, the pace of a page, and that only the owner's Buy now places an order.

## Context

The owner sends "<item> x3" to Silas on Telegram from anywhere and wants the things in their Amazon cart, Amazon Fresh above all, with nobody at the home PC. They then look at the cart on their phone and press Buy there.

ADR-0054 built acting for an owner who watches: a background tab in a window that is open, a checkout review held for 15 minutes, and a confirm that does all of it inside one action call. On the owner's first real asks (2026-11-27) nothing reached a cart:

- the browser on the home PC was closed for hours, and core could not start it;
- a Telegram turn ends after 120 seconds, while a fill of 40 units needs minutes;
- a browser running with no window can open no tab, so an act answered `timeout` before its first step;
- Chrome on Windows treats a covered, minimized or locked window as hidden: timers run once a second, animation frames not at all;
- the Fresh add had never run on a real page, and a click from the isolated world can be ignored by a control with inline handlers.

There is no other way in: no address and no API fills an Amazon Fresh cart in 2026 (the add form has no store field, the product API is retired, the Alexa list API is closed). Driving the page in the owner's own browser is the one path.

## Decision

1. **An act runs unseen.** It depends on nothing a screen has to draw: no animation frame, no intersection observer, no visible or focused window. Its waits count real time against their deadline, so a throttled timer still ends inside the act's time. An act never focuses a window, never makes a tab active and never brings the browser forward. Only a hand-over, which the portal asks for when the owner is to take the tab, still brings it to the front (ADR-0054 point 6).
2. **With no window open, the act opens one itself:** minimized (`state: 'minimized'` alone: Chrome on Windows shows a window asked for as both unfocused and minimized as a normal one), reused by later acts, its id kept in `chrome.storage.session` and swept as act tabs are. The manifest asks for no new permission.
3. **`wait` and `click` need an element that can be seen:** one with a box, not `display: none` or `hidden`. That is computed from layout, which a hidden tab still does, never from painting. A step may say `unseen`: then a control that is there but folded away (a row of the buy box that is shut) still ends the wait, and is pressed when nothing that can be seen is; one that can be seen always goes first.
4. **A click may name fallbacks and a confirmation.** `or` lists more selectors, tried in order after the first; the first one that matches an element that can be seen and that no refusal covers is clicked. `expect` is a selector that shows the click did what it was for; when it never shows, the step stops `not-confirmed`. An act may ask for a `pace`: a fixed wait before each page after the first, at most 5 seconds, never random. Amazon's terms forbid software that mimics a person, so the pace is steady and nothing imitates one.
5. **The click runs in the page's main world, on the element the isolated world checked.** Every refusal (the extension's own lists, the act's `never` selectors, a sign-in) is still decided in the isolated world by the extension's constant function. Only then is that one element pressed from the main world, so a control with inline handlers takes the press. What crosses to the main world is a constant function and a one-time mark, never core's words as code.
6. **Protocol 5.** The extension's hello says `protocol: 5`. Core sends a click's `or` and `expect` and an act's `pace` only to such an extension, and answers `extension-too-old` to an older one. An act with none of them still runs on protocol 4, exactly as ADR-0054 built it.
7. **An unattended fill stops at the cart.** A cart ask adds to the cart and reads the cart back; it never goes on to the checkout review. The checkout review and the owner's Buy now, Edit and Cancel (ADR-0054 points 7 to 9) stay for when the owner asks to go to checkout (the confirm's `checkout` input). The main store's lines go in as a local-market store's do: each product's own page and its Add to cart, under a never list of their own that keeps every click off Buy Now, one-click, the checkout and the other stores' forms. An add is proven by the cart as read back, never by how the page looked.
8. **A sign-in or a robot check stops the fill and waits for the owner.** The fill's report says so. Silas never solves one and never tries again by itself.
9. **Core may start the linked browser for a fill the owner asked for** (`ctx.browser.wake`). It starts it through Explorer, never as core's child, as ADR-0053's launcher starts it for the guide; it waits at most 90 seconds for the extension's hello. It runs only for a portal that declares act hosts, only in a chain the owner started, and is audited. The launcher still opens no `chrome://` or `edge://` address and no string a caller gives.
10. **A portal may ask the extension to show its page at the acting switch** (`ctx.browser.open(host)`), for its own act hosts, in a chain the owner started, audited as an act is. A queued open of this kind is kept for a site that is already allowed, because an allowed site can still have acting off. The page opens and nothing changes: the switch stays the owner's own press on the extension's own page, and core can send no change to it.
11. **A fill outlasts the turn** (`ctx.after`). An action, a portal's Telegram command or an alert's button may hand core work that runs once it has answered: in no turn, under its own time limit (the action's, or the command's or button's own; at most 15 minutes), ended only by that limit or by core stopping. It runs in the same chain one call deeper, so it may act exactly when the call could and may never place: it is no press. The confirm answers at once ("Filling your Amazon Fresh cart…"), and when the fill ends the portal sends one Telegram message, an alert that answers the owner's own ask, with what each cart holds, what is missing and why, and each cart's link. It says plainly that nothing was ordered.
12. **The first real fill is no longer watched.** ADR-0054 point 10 said the first real act is one the owner watches. The owner chose unattended: the check is one Fresh item sent from the phone (`docs/testing/amazon-cart.md`). No session runs an act against a real store: tests and the dev app use the fake browser, saved pages with invented products, and a local fake store.

## Consequences

- **Amazon's terms: the owner's account is what is at risk, and the risk is larger than ADR-0054 said.** On 2026-11-27 Amazon answered a session's own browser, which was only opening a store page, with "Access restricted. Continued access by an unauthorized AI agent violates Amazon's Conditions of Use, to which our customers have agreed." ADR-0054 said to revisit if Amazon's terms closed the door on tools a user directs on their own account; that page is the first-hand sign that they may have. The fill is deterministic code in the owner's own browser at a steady pace, hides nothing and imitates no person, but Amazon may treat it as an agent all the same, and may restrict the account. The switch "Let Silas click and type on this site" is off as shipped and is the owner's own press: turning it on is the owner's decision, and the Decide draft on the board ("does Silas's extension say it's an agent on Amazon?") holds what is known.
- **A window may appear.** With the browser closed, starting it opens its usual window; with no window, the act's own one is minimized. Neither takes the focus by the extension's doing, but a browser that starts is seen by whoever sits at the PC.
- **A redesign of Amazon's pages** still shows as a stop, never a guess. A stop on a missing control or a missing confirmation writes the page's skeleton (no text, no values) so the next fix has the real shape.
- **A compromised core** gains what point 9 adds: it could start the owner's browser. It could already act on a switched-on site while the browser ran (ADR-0054). It still cannot turn a switch on, and still cannot press a buy control.
- **The owner reloads the extension once.** An installed extension from before protocol 5 answers `extension-too-old` for a fill until the browser restarts or the owner presses Reload on the extensions page.

## Alternatives considered

- **A visible, focused window** (the web research's first advice): it avoids the hidden-tab throttling, and takes the owner's screen while they work. The owner dropped it for the unattended case.
- **`chrome.debugger` for trusted clicks:** it works on any control, and shows a banner, needs a new permission and widens what a compromised core could do. Kept out.
- **Claude in Chrome:** a Claude session driving a browser is billed to the plan and can't be reached from Silas's Telegram with nobody there.
- **A job that fills the cart:** a job never acts (ADR-0054 point 5), and that stays. `ctx.after` keeps the owner's own chain instead.
- **Raising the turn's time limit:** every other turn would wait longer on a stuck call, and a fill would still die with its turn.
