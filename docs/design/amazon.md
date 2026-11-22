# The Amazon portal

**Built** (#1017, #1018, #1019, outcome O31, 2026-11-22): the design rules the body follows. The names live in `plugins/amazon/contract.ts`; on a name the contract wins, on a rule this page does. Where the data comes from is ADR-0051, ADR-0052 and `plugins/amazon/README.md`: the orders list is read after the browser drew it, once the owner turns that on for the store's site in the Silas extension; until then the orders come from Amazon's export, and Arriving stays "Nothing on the way".

## 1. The sections, top to bottom

One file per section under `plugins/amazon/ui/`.

1. **The state line** (`state.tsx`). One quiet line about reading Amazon through the owner's browser: "Read 12 min ago" with **Refresh** (`amazon.refresh`). Amber with the attention text when Amazon wants a sign-in ("Sign in to Amazon in your browser") or changed its pages ("Amazon changed its pages"). "Browser closed, showing what was read at 09:40" when the browser is away: plain, never red. Nothing shows while no browser is linked; Set-up says how.
2. **Arriving** (`arriving.tsx`). One row per order not yet delivered, soonest first: up to three pictures and "+2", the first product's name cut to one line, and when: "Today", "Tomorrow", a weekday, a date, or Amazon's status when there is no day. A delivered order stays until the end of its day with a tick. A row opens the order: its lines with quantity and price, the total, and **Open on Amazon**. Empty: "Nothing on the way".
3. **Shopping for you** (`shopping.tsx`, #1019). An add field ("Ask Silas to shop for…", a comma between things) and one row per open wish: "Looking…" (and why it waits, when the browser is closed), its candidates as picture, name, price and rating with **Pick**, or "Nothing under 20 found" with **Drop**.
4. **The cart** (`basket.tsx`). Each line with its picture, the price of one and a stepper, and why it is there when Silas put it in ("your usual", "picked from 5"); the estimated total marked "about"; the body's one primary button. Empty: "Your cart is empty. Add from Buy again, or ask Silas."
5. **Buy again** (`usual.tsx`). The products bought most (`amazon.usual`): picture, name, "bought 6 times", the last price, the price now when Amazon's Buy Again page was read (#1020), and **Add**; a search field over everything ever bought.
6. **Orders** (`orders.tsx`). By order, not by line: the day, the total, a status chip and the pictures; a row opens its lines. Chips filter All, Arriving, Delivered and Cancelled; a search finds orders by a product's words; "Show more" reads the next 20.
7. **Set-up** (`setup.tsx`, ADR-0053), a fold at the foot, open only while the portal is `needs-setup`: four steps, one at a time, numbered, a done one ticked green, the current one's button the only primary, and the status line saying which ("Step 2 of 4: connect your browser"). **Your store** (a select, saved as the store want); **Connect your browser** (**Connect with the extension**, then the four clicks as core's guide page lists them, with the folder and the extensions page's address to copy, **Open the guide again** and **Use Edge instead**; with neither browser installed it says so and offers nothing); **Allow your store** (on the extension's own page, which opens by itself, with **Open it again**; "Reload the Silas extension…" while it is too old); **First read** (it starts by itself once; after a stop its words and **Read again**; a sign-in gets **Open Amazon**). While drawn reading is off, one quiet sentence says what it gives (new orders and what is arriving, from Amazon's own orders page) and that Buy again, search and today's prices work without it, with the orders then from the export, and **Open the extension's page**. At the foot, secondary, **Orders from before**: how to get the export, and **Import orders**.

With nothing imported or read, only Set-up shows, open: no empty lists.

## 2. The full page

Two columns: Arriving, Shopping for you, the cart and Set-up on the left; Buy again and Orders on the right. The state line sits above both.

## 3. Colour

Colour is state, from the design system's tones only:

- **Green** (`--wb-tone-good`): an order out for delivery; a price now lower than last time ("12% less than last time").
- **Amber** (`--wb-tone-warn`): a day that has passed; the attention text.
- **Plain** everything else, the closed browser included. Nothing in the body is red.

## 4. The cart and its confirm (#1019)

- The confirm is the one gate: **Confirm and open on Amazon** with the count and the "about" total runs `amazon.basketConfirm`, which answers Amazon's add-to-cart link for the lines not yet sent and marks them sent. The link opens Amazon's own page, where the owner finishes the order; the app never buys and never adds to Amazon's cart itself.
- After it: "Sent to Amazon 2 min ago. Finish the order there." with **Open again** (the link for the sent lines) and **Clear**.

## 5. Details

- Pictures are 40 px squares with rounded corners and a plain placeholder, from the copy the portal keeps (`amazon.picture`); nothing loads from Amazon in the body.
- Names are cut to one line, the full name on hover.
- Every list keeps its place while the data refreshes.
- A press shows its result at once and goes back, with one quiet line, if core refuses.
- Every Amazon link opens in the browser, never inside the body.

## 6. The console tile

`compactLine()` says the most useful single thing, in this order: the attention text; "2 arriving today"; "Cart: 3 things"; "Last order 4 d ago".
