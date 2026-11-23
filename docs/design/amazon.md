# The Amazon portal

**Built** (#1017, #1018, #1019, #1041, outcome O31, 2026-11-22): the design rules the body follows. The names live in `plugins/amazon/contract.ts`; on a name the contract wins, on a rule this page does. Where the data comes from is ADR-0051, ADR-0052 and `plugins/amazon/README.md`: the orders list is read after the browser drew it, once the owner turns that on for the store's site in the Silas extension; until then the orders come from Amazon's export, and Arriving stays "Nothing on the way".

## 1. The sections

One file per section under `plugins/amazon/ui/`. With nothing imported or read, the body is Set-up alone (7), open: no empty lists. After it (#1041), the paused note, the state line (1) and the orders note sit at the top, and the rest is in four tabs, one panel at a time, so the body fits the console's pane at its own width with no sideways scroll (`tabs.tsx`):

- **Shop**: Shopping for you (3), then the cart (4).
- **Orders**: Arriving (2), then Orders (6).
- **Buy again**: Buy again (5), with its search and the Prices list.
- **Connection**: Set-up's place once it is done (8).

A tab is its word, muted until chosen; the chosen one is in the text colour with a 2 px violet underline. Shop counts what is in the cart, Orders what is on the way, both in the number face and quiet; a wish waiting for a pick puts a small amber dot on Shop. The tab last chosen is kept for the window (`localStorage`, in try and catch: a window may have none), Shop with none kept. The arrow keys, Home and End move between tabs, as in the hue portal's studio. Every panel stays mounted, hidden while another is chosen, so a search, a filter or an open order keeps its place between tabs.

1. **The state line** (`state.tsx`). One quiet line about reading Amazon through the owner's browser: "Read 12 min ago" with **Refresh** (`amazon.refresh`). Amber with the attention text when Amazon wants a sign-in ("Sign in to Amazon in your browser") or changed its pages ("Amazon changed its pages"). "Browser closed, showing what was read at 09:40" when the browser is away: plain, never red. Nothing shows while no browser is linked; Set-up, or Connection after it, says how.
2. **Arriving** (`arriving.tsx`). One row per order not yet delivered, soonest first: up to three pictures and "+2", the first product's name cut to one line, and when: "Today", "Tomorrow", a weekday, a date, or Amazon's status when there is no day. A delivered order stays until the end of its day with a tick. A row opens the order: its lines with quantity and price, the total, and **Open on Amazon**. Empty: "Nothing on the way".
3. **Shopping for you** (`shopping.tsx`, #1019). An add field ("Ask Silas to shop for…", a comma between things) and one row per open wish: "Looking…" (and why it waits, when the browser is closed), its candidates as picture, name, price and rating with **Pick**, or "Nothing under 20 found" with **Drop**.
4. **The cart** (`basket.tsx`). Each line with its picture, the price of one and a stepper, and why it is there when Silas put it in ("your usual", "picked from 5"); the estimated total marked "about"; the body's one primary button. Empty: "Your cart is empty. Add from Buy again, or ask Silas."
5. **Buy again** (`usual.tsx`). The products bought most (`amazon.usual`): picture, name, "bought 6 times", the last price, the price now when Amazon's Buy Again page was read (#1020), and **Add**; a search field over everything ever bought.
6. **Orders** (`orders.tsx`). By order, not by line: the day, the total, a status chip and the pictures; a row opens its lines. Chips filter All, Arriving, Delivered and Cancelled; a search finds orders by a product's words; "Show more" reads the next 20.
7. **Set-up** (`setup.tsx`, ADR-0053), the whole body while the portal is `needs-setup`: four steps, one at a time, numbered, a done one ticked green, the current one's button the only primary, and the status line saying which ("Step 2 of 4: connect your browser"). **Your store** (a select, saved as the store want); **Connect your browser** (**Connect with the extension**, then the four clicks as core's guide page lists them, with the folder and the extensions page's address to copy, **Open the guide again** and **Use Edge instead**; with neither browser installed it says so and offers nothing); **Allow your store** (on the extension's own page, which opens by itself, with **Open it again**; "Reload the Silas extension…" while it is too old); **First read** (it starts by itself once; after a stop its words and **Read again**; a sign-in gets **Open Amazon**). While drawn reading is off, one quiet sentence says what it gives (new orders and what is arriving, from Amazon's own orders page) and that Buy again, search and today's prices work without it, with the orders then from the export, and **Open the extension's page**. At the foot, secondary, **Orders from before**: how to get the export, and **Import orders**.
8. **Connection** (`connection.tsx`, #1041), Set-up once it is done, as rows with no steps and no ticks: **Store** (the same select); **Browser** ("Connected"; "Closed", that Silas reads again once Chrome or Edge is open, and a fold **Add the extension again** with the four clicks; "Add the extension", amber, with the four clicks open, while it never connected (an export imported before a browser, or Connect just pressed); "Paused" with **Open the extension's page**; "Out of date" with Reload; "Waiting for Allow" with **Open the extension's page**; "Not connected" with **Connect with the extension**, the panel's one primary); **Order reading** ("On", or "Off" with what it gives and **Open the extension's page**); **Last read** ("12 min ago" and the orders list's, with **Refresh**); and **Orders from before** (how to get the export, and **Import a newer export**). The words that wait on the owner (not connected, paused, out of date, waiting for Allow) are amber.

## 2. The full page

The tabs stay. Shop and Orders are one tab, "Shop · Orders" with both counts, whose panel is two columns: Shopping for you and the cart on the left, Arriving and Orders on the right. Buy again and Connection are one column, at most 720 px wide. The notes and the state line sit above the tabs.

## 3. Colour

Colour is state, from the design system's tones only:

- **Green** (`--wb-tone-good`): an order out for delivery; a price now lower than last time ("12% less than last time").
- **Amber** (`--wb-tone-warn`): a day that has passed; a price now 5% or more over last time ("18% more than last time", #1138); the attention text; Shop's dot while a wish waits for a pick; Connection's words that wait on the owner.
- **Violet** (`--wb-tone-info` in the console family): the chosen tab's underline.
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
