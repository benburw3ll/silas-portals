# The Amazon cart from away: the owner's one check

Silas fills the Amazon cart, Amazon Fresh above all, while nobody is at the PC (ADR-0079). The owner sends "<item> x1" to Silas on Telegram from anywhere; the home PC adds it in the browser, in a background tab or a minimized window of the extension's own, and never presses Buy. The owner looks at the cart on the phone and buys there, or doesn't. This page is the one check of that, done once, with no soak. The tests before it run against saved pages and a local fake store, never a real one (`apps/extension/test/act-amazon.test.ts`, `apps/extension/e2e/act.spec.ts`).

**The account at risk is yours.** Amazon has answered automated browsing with "Access restricted … unauthorized AI agent", and its Conditions of Use may count this fill as one, even though it is plain code in your own browser at a steady pace that hides nothing and imitates no person. Amazon could restrict the account. Turning acting on for the store is your decision, made on the extension's own page; Silas can't turn it on (ADR-0079, Consequences).

**The extension updates itself.** The build that carries this is extension 0.5.0 (protocol 5). After the install, core copies it into the data home and tells the running extension to reload itself, so nothing needs pressing. Only if a fill's report says `extension-too-old`: open the browser's extensions page and press **Reload** on Silas Portals (or restart the browser), then send the item again.

## Before leaving

1. In the browser on the home PC, open the Silas Portals extension's page for `www.amazon.com` (the Amazon body's Connection tab opens it), and check that **Read pages after the browser draws them** and **Let Silas click and type on this site** are both on. Check that the browser is signed in to Amazon.
2. Leave the PC on. The browser may be open, minimized, covered or closed: Silas starts a closed one, and with no window open the extension opens its own, minimized. The screen may lock.

## From the phone

1. Send Silas one Amazon Fresh item on Telegram, as `<item> x1` (one thing the owner buys from Fresh, by the name Silas knows it by).
2. **The first reply** comes at once and says `Filling your Amazon Fresh cart…`.
3. **A second message** follows within a few minutes and says what the Fresh cart holds now, what is missing and why, and the cart's link. It says that nothing was ordered.
4. Open the Amazon app on the phone: the item is in the **Amazon Fresh** cart, one unit more than before. Buy it there, or remove it.

That is the check. If it passed, tick it in the run's report; nothing else waits on it.

## What core's log says

Back at the PC, `<data home>\logs\core.log` (the data home is `%LOCALAPPDATA%\SilasPortals`) holds, for that ask, in order:

- `local carts filled` with `acts` of at least 1, `units` of 1 and `ended: null`;
- `carts read` with `lines` of at least 1 and `ended` not set.

The log holds counts and codes only: never the item's name, a price or an address.

## When Amazon wants you

A sign-in page, a one-time code or a robot check ("Enter the characters you see below") stops the fill: Silas never solves one and never tries again by itself. The second message then says the cart wasn't filled because Amazon asked to sign in (`needs-sign-in`), and the fill waits for you at the PC. Sign in in that browser, then send the item again. In core's log, `local carts filled` shows `ended: "needs-sign-in"`, and no `carts read` follows.

Other stops show the same way, by their code, in the message and the log: `act-not-granted` (the acting switch is off: Silas opens the extension's page at it, and it stays off until you turn it on), `not-confirmed` (Amazon showed no sign that the add went in), `control-not-found` (the page's shape changed; its skeleton is written for the next fix), `extension-too-old` (above).
