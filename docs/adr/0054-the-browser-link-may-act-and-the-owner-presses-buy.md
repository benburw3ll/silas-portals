# 0054. The browser link may click and type on a site the owner switched on; only the owner's Buy now places an order

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted
- Date: 2026-11-22
- Deciders: Benny (owner: "i want to place the order i want it to get everything ready and i want like a buy now, edit, or cancel button", on #1045 and the board's Decide draft "who presses Place your order"); drafted by Claude (#1045)
- Amends: [0051](0051-amazon-orders-from-the-owners-browser.md) point 2 and [0052](0052-the-browser-link-may-read-a-drawn-page.md) point 5 (their "never a click, a typed key, a form or a post"), and [0044](0044-amazon-orders-by-export-cart-by-link.md) point 2 ("never buys")
- Amended in part by: [0079](0079-the-cart-fills-unattended.md) (points 1, 3, 6, 10 and 11: an act runs unseen, opens its own window when none is open, clicks from the main world, stops a cart ask at the cart, and protocol 5)

## Context

The owner wants Silas to do the shopping on Amazon in their own browser: fill the cart, take it to checkout, check the delivery address and the card's last four digits against their usual ones, and leave them one press. Their words, from the overnight session: "ill just verify the purchase before I do it and it will verify teh shipping address and cards 4 last digits being used which should be my default card always".

Every record so far says the extension reads and never clicks, types or posts (ADR-0051 point 2, ADR-0052 point 5), and `docs/security/browser-link.md` said a change that wanted clicking or typing would need a new record and the model written again. This is that record.

The board's Decide draft named two readings of "verify the purchase before I do it":

- **A. The owner presses Amazon's own "Place your order"** on the checkout page Silas reached, in their browser.
- **B. Silas presses it after the owner's OK** on Silas's own screen, with guards.

The owner decided (2026-11-22): Silas gets everything ready, then shows the order with **Buy now**, **Edit** and **Cancel**. Only the owner's Buy now press places the order. So the last press is the owner's, as in A; it is made on Silas's screen rather than Amazon's, which brings B's guards.

What the browser offers, beyond ADR-0052: in a tab the extension opened, `scripting.executeScript` may run a function the extension ships that clicks an element (`element.click()`) or sets an input's value and fires its `input` and `change` events, in the isolated world; `tabs.update` can navigate that tab and bring it forward, and `windows.update` focus its window, with no `tabs` permission.

## Decision

1. **An act is a short list of steps, and the steps are data.** A portal asks for one with `ctx.browser.act(steps, opts)`. A step is one of:
   - `open` an https address on the act's host (the first step always opens; a later one navigates the same tab);
   - `wait` until a CSS selector matches;
   - `click` the first element a selector matches;
   - `type` text into the first input a selector matches;
   - `read` the page's HTML (only as the last step; the portal parses it, as every page).

   The extension runs each step with a function constant of its own, in the isolated world of its own tab, main frame only; selectors and text go to the function as arguments and only to `querySelector`, `click()` and an input's value. Core never sends code. Caps: at most 12 steps, 90 seconds for the whole act (core waits 100), selectors of at most 200 characters, typed text of at most 200 characters, no control characters. One act, place or drawn read at a time.

2. **A third switch per site, off as shipped.** On the extension's popup and its one-site page, under "Read pages after the browser draws them", a site a portal declares for acting (`browserActHosts`, each one also in `browserDrawnHosts`) gets **"Let Silas click and type on this site"**, with one sentence on what it allows and what is never done. It can be on only while drawn reading is on for the site (it uses the same `scripting` grant); turning drawn reading off, removing the site or taking `scripting` back turns it off. Only the owner's click on the extension's own page turns it on. **Pause all reading** stops acts as it stops reads. The switches live in `chrome.storage.local` and go to core with the hello and state (`acting`).

3. **Where an act may act: only its own tab, only on the site.** The extension opens a new background tab for the act, keeps its id in `chrome.storage.session` (swept at the worker's start, as a drawn read's), and before every step checks that the tab is still there and on the act's host over https, a host the portals declare for acting, the owner allowed, and switched on, and that the extension isn't paused. A tab that left the site stops the act (`left-host`). A sign-in page, a one-time code page or a robot check (a password field, or Amazon's sign-in and captcha addresses and forms) stops it (`needs-sign-in`): that is the owner's. It never acts in a tab the owner opened, and has no `tabs` permission to find one.

4. **What is never done in an act, on any site.** The extension refuses it itself, whatever core sends:
   - typing into a password, one-time code or card field (by type, `autocomplete`, name and id), or anything typed while a sign-in page shows;
   - clicking a buy control (place order, buy now, one-click, pay, confirm purchase, by id, name, form action and the control's words), a payment method or address control (add, change or "use this"), a gift card, a membership or trial (Prime), or a sign-in. The list ships in the extension (`apps/extension/src/act.ts`), in the store languages Amazon has; a portal adds its own `never` selectors on top, and a control inside one is refused too (`buy-control`, `refused-field`).

5. **An act is a write.** Core sends one only in a chain the owner started: a press in a portal's body, a Telegram command or button, or a message to Silas. Never from a job, an automation, a nudge, a listener's chain or MCP (`not-owners`). It waits in the host's queue at the pace of a page (ADR-0051), counts as one page, and has one audit row (`browser-act:<host>`) with the portal, the host, the result and the step count; never a selector, a typed value, an address or the page.

6. **How an act ends.** The portal says: close the tab, hand it over, or hold it.
   - **Handed over:** the tab is left open and brought to the front for the owner (its window focused). From then on the extension never touches it and the sweep never closes it.
   - **Held:** the tab stays in the background for 15 minutes under a random ticket the extension makes and answers with. Nothing but `place` or `release` with that ticket touches it; after 15 minutes, or when the worker restarts, it is closed.
   - **A stop** (a control not found, a sign-in, a refusal, leaving the site, the time cap) answers how far the act got; the portal says whether its tab is then handed over as it is or closed.

7. **Only the owner's Buy now places an order.** Placing is not an act step and no act may press a buy control (point 4). It is a separate ask, `place`, with its own guards at every layer:
   - **The press:** core sends `place` only when the portal's code runs for an owner's press: a press in the portal's body (an action call over the owner's HTTP door) or a Telegram button under the portal's own message, never from chat text (a message to Silas, a typed command), an automation, a job, a nudge, a listener or MCP (`not-pressed`). The portal's Buy now action is not a tool and not automatable.
   - **The portal's guards** (Amazon, #1049): the checkout check passes (the delivery address and the card's last four digits are the owner's usual ones, and the checkout holds the count of things the owner confirmed); the order's total is within the owner's ceiling per order and, with what was placed today, per day; the portal never selects another address or card (and point 4 refuses those controls); one Buy now per checkout.
   - **The extension's guards:** `place` names a held ticket younger than 15 minutes; the tab is still on the switched-on site and shows no sign-in; the control core names is one the extension's own list recognises as a place-order control (a positive check: `place` can press nothing else); the page still shows the texts the check saw (the total, the card's tail and the delivery address, never empty), else nothing is pressed (`changed`); at most 3 places a day by the extension's own count; the ticket is spent before the press, so it is pressed once. After the press it waits for the next page, reads it for the portal (Amazon's own "order placed" page) and hands the tab to the owner. A press whose answer never came back is taken as maybe placed: never pressed again, and counted toward the day's ceiling.
   - **The ceilings** are the owner's: two wants of the Amazon portal's master (per order and per day, in the store's currency), changed in the portal's Connection tab. Unset, they are about 150 and 300 US dollars in the store's currency (`plugins/amazon/server/checkout.ts`).

8. **Edit and Cancel.** **Edit** releases the held tab to the owner: it comes to the front at Amazon's checkout, where they change anything and place the order themselves (or don't); Silas then touches nothing of it. **Cancel** closes the held tab; nothing is placed, and what was added stays in the owner's Amazon cart, which the portal says. A checkout whose 15 minutes passed says so; Edit then opens the store's cart page as an ordinary link.

9. **Where the three buttons live.** In the Amazon body's Cart, the order shows ready with the check's line, the total and the three buttons. When the confirm came from Telegram or Silas, the portal also sends one Telegram message (an alert answering that confirm, never one of its own accord) with the same three buttons; a press in either place settles the checkout, and the other one says what happened. The Telegram message waits in the owner's quiet hours as every alert does, unless the owner sets it to send then on the hub's Alerts page.

10. **Who acts first on a real store.** No session runs an act or a place against a real store: tests and the dev app use the fake browser and invented products. The first real act, and the first real Buy now, are ones the owner watches.

11. **Protocol 4.** The extension's hello says `protocol: 4` and carries `acting`; core sends `act`, `place` and `release` only to such an extension and answers `extension-too-old` to an older one. The extension answers each with one `acted` message (how far it got, how it ended, the ticket, a stop's code), followed, when the act read a page, by the page in pieces as a drawn read's (the native host passes both on unchanged).

## Consequences

- **The words change.** The extension's description and its pages no longer say "read-only": they say what the third switch allows and what is never done. `docs/browser-link.md` says what the switch is and how to turn it off; `docs/security/browser-link.md` has the model with acting in it.
- **What it costs, said plainly:**
  - **Amazon's terms.** Clicking is further from what Amazon's Conditions of Use provide for than reading is, and the account at risk is the owner's. The pace, the owner's switches and the owner's press keep it small; Revisit if Amazon's terms or the courts close the door on tools a user directs on their own account (ADR-0051).
  - **A compromised core** could drive an act on a site the owner switched on, up to the refusals in point 4: fill the cart, open pages, type into ordinary fields. It could press Place your order only on a checkout the extension holds (an act's ticket, at most 15 minutes old), on a page showing a place-order control the extension recognises, at most 3 times a day. That is the gap between "the owner presses" and "Silas presses on the owner's press": the owner chose the latter. A compromised core already holds every token and the data home.
  - **A page's own scripts run** in the act's tab, as when the owner opens the page; they meet an isolated world and constant functions, and what comes back is text for the portal's parser.
- **A redesign of Amazon's pages** shows as a stop with how far the act got ("the cart is filled; checkout did not open") and the tab handed to the owner, never as a guess. The selectors live in the portal, so a fix is a core install.
- **The confirm stays the one gate** for what goes into Amazon's cart: an act runs only from the owner's confirm, and with acting off the confirm gives today's link.
- **Revisit** if Amazon offers a shopper's ordering API, if the browser offers a narrower way to act, or if the owner wants Silas to do more on Amazon (cancel, return, lists): each is a new ask with its own refusals, not a wider act.

## Alternatives considered

- **A: the owner presses Amazon's own Place your order.** The narrowest: no place ask at all. Not what the owner chose: they want the order ready on Silas's screen with Buy now, from the body or the phone.
- **B as Silas's own call:** Silas places after an OK in chat. Refused by the decision: chat text never places; only a press does.
- **Core sends a script, or the extension runs a page's own functions.** Code from outside the extension: refused, as in ADR-0052.
- **A headless or second automated browser.** Refused by ADR-0051: a session outside the owner's browser, and what robot checks are built to catch.
- **Acting in the owner's own open tab.** Needs the `tabs` permission and acts where the owner is looking; the extension's own tab acts only where an act asked.
- **No ceilings, the check alone.** The check catches the wrong address or card, not a wrong amount; a ceiling bounds what one press can spend.
