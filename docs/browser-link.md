# The browser link

Some portals need a page only the owner's own signed-in browser can get. The browser link lets such a portal ask for that page without core ever holding the owner's session (ADR-0051). A small Silas extension in the owner's browser fetches the page and hands back its text; the portal reads it and drops it.

Some sites fill their pages in with their own scripts after the page loads, so a fetch gets empty placeholders where the content should be. For such a site, and only once the owner turns it on, the extension can read the page after the browser drew it (ADR-0052).

Nothing is on by default. No registry key, no token and no site permission exists until the owner links a browser and allows a site, and no page is read after drawing until the owner turns that on for the site.

## What it can and can't do

- It **fetches with GET**, over **https**, on a site a portal declares in its manifest (`browserHosts`) and the owner allowed in the browser's own permission prompt. Nothing else: it never clicks, fills a form, types, posts, adds to a cart or buys.
- **Reading a page after the browser draws it** (a drawn read) works only on a site a portal declares for it (`browserDrawnHosts`) and the owner turned it on for in the extension. The extension opens the page in a background tab of its own, waits until the browser drew it, reads its text once and closes the tab, within 25 seconds. The tab shows in the browser's window for those few seconds. It still never clicks, types or posts, and it never touches a tab the owner opened.
- It has **no access to cookies, passwords or the owner's tabs**. The browser sends its own cookies with the fetch, and loads the extension's own tab with them; neither the cookies nor the password ever reach core. It runs no script on a page, except, for a drawn read, its own fixed function in its own tab, which only reads the page's address and text.
- It keeps **a person's pace**: at least 3 seconds between pages of a site, at most 60 an hour and 300 a day per site, at most 2 asks waiting per portal, and one drawn read at a time. A drawn read counts as one page. A restart doesn't reset the count.
- **The page is never kept.** It goes to the portal that asked and nowhere else: not the database, the logs, the audit or a backup. The log and the audit hold the portal, the site, whether it was drawn, the status, the size and the time, never the address's path or query.
- It works **only while the browser runs**. With the browser closed, a portal shows what it last read. A drawn read also needs a browser window open (the tab opens in it).
- It works with **Chrome and Edge** on the hub machine.
- **One browser holds the link** (#1033). The link is one per Windows user, and every browser of that user can reach it, so the extension loaded in a second one (Edge beside Chrome, a second profile, a test Chromium) connects too. The first to connect holds the link for as long as it runs, except that a browser whose extension allows every site the holder's allows and more takes the link from it once (so Chrome, with the store allowed, takes it back from an Edge with nothing allowed that started first). Any other is refused: its menu says another browser holds the link, and it tries again once a minute. To move the link, turn Silas Portals off on the holding browser's extensions page, or quit that browser; the other takes the link within a minute. Silas reads only through the browser that holds the link, and only what that browser says of itself (its sites, its drawn switches, paused) is kept and shown by `cli browser status`, `cli doctor`, the Settings card and a portal's Set-up. Two browsers' sites are never merged.

## Linking a browser (once)

A portal that reads signed-in pages walks you through it in its own **Set-up** (the Amazon body's, ADR-0053). The browser refuses to open its extensions page for another program, and lets no program add an extension or allow a site, so a few clicks stay yours; the app opens everything it can.

1. **Connect.** In the portal's Set-up, press **Connect with the extension** (or, on the hub's Settings page, **Link a browser**, then **Open the guide**; or, from the installed app's own Node: `& "$env:LOCALAPPDATA\Programs\SilasPortals\node.exe" "$env:LOCALAPPDATA\Programs\SilasPortals\core\cli.mjs" browser link`). This registers the Silas extension's native host for this Windows user, makes its token, copies the extension into the data home and writes a guide page, `<data home>\browser\connect.html`, which opens in your default browser (or in the other one, with **Use Edge instead** / **Use Chrome instead**). The extension's folder is on the clipboard.
2. **Load the extension:** four clicks, which the guide and the Set-up both list. Click the puzzle piece at the top right of the browser, then **Manage extensions** (or go to `chrome://extensions` / `edge://extensions`); turn on **Developer mode**; press **Load unpacked**; paste the folder (`<data home>\browser\extension`) into the window's Folder box and press **Select Folder**.
3. **Allow the site.** Once the extension is loaded, its own page for the portal's site opens by itself in a tab. Press **Allow** there; the browser asks; say yes. (The extension's menu, the Silas Portals icon, lists every site with Allow beside it too.)
4. **Drawn reading, if a portal needs it.** Under an allowed site that a portal reads after drawing, that page (and the menu) shows a switch, **Read pages after the browser draws them**, off. Turning it on asks the browser for its `scripting` permission from that click (the browser grants it only from a click like this one; it may show its own dialog, or grant it at once since the site is already allowed). Turning it off stops it for that site; with no site left on, the extension gives the permission back. The extensions page's Details for Silas Portals lists the permission while it is held.

Then the portal reads for the first time by itself.

`cli browser status` says where the link stands and which sites the extension reads drawn pages on, and `cli doctor` has a **Browser link** line: not linked, linked and seen when, or linked and away, with the drawn sites, and a warning while the extension is paused (press Resume reading on its page). The hub's Browser link card shows the same per site.

## Updating the extension

A new build of the app carries its extension. At its next start, core copies it into `<data home>\browser\extension` and asks the running extension to reload itself from there. If `cli doctor` or the Settings card says the extension in the browser is older than the build's, open the browser's extensions page and press **Reload** on Silas Portals. An extension from before drawn reading keeps fetching; only its drawn reads are refused until it is reloaded.

## Pausing and removing it

- **Pause** in the extension's menu stops every fetch and drawn read; a portal then hears `paused`. **Resume** starts them again.
- **Remove** beside a site takes its permission back, and its drawn switch goes off with it.
- **Unlink** on the Settings page (or `cli browser unlink`) removes the registry keys, the native host's files, the guide page, the extension's copy, what the extension last said of itself and the token. Then remove the Silas extension in the browser's extensions page.

## For a portal

Declare the exact sites in the manifest (`browserHosts: ['shop.example.com']`), then call `ctx.browser.get(url)`. For a site whose pages fill in after loading, also list it in `browserDrawnHosts` (it must be in `browserHosts` too) and call `ctx.browser.getDrawn(url, { ready, gone })`: `ready` is a CSS selector the page must match before it is read and `gone` one it must no longer match (an empty placeholder, say), each at most 200 characters; with neither, the page is read once it stops changing. A selector list (`'#list, form[name=signIn]'`) lets a sign-in page end the wait too.

`ctx.browser.state()` says whether a browser is linked, whether it is running, which of the portal's sites the owner allowed (`allowed`), which it turned drawn reading on for (`drawn`), whether the extension is too old to draw (`extensionOld`), and whether the owner paused it (`paused`). A refusal is a `BrowserError` with one of: `not-linked`, `away`, `host-not-declared`, `host-not-allowed`, `paused`, `too-many`, `too-big`, `left-host`, `timeout`, and for a drawn read `drawn-not-declared` (not in `browserDrawnHosts`), `drawn-not-granted` (the owner's switch is off), `extension-too-old` (the owner presses Reload) and `bad-selector`.

In `pnpm dev` the fake browser serves pages from `SILAS_BROWSER_PAGES` (a folder with a `pages.json`), so a portal's reading runs with no extension; its link keeps the registry keys and token in memory and opens no real browser. `SILAS_BROWSER=fake-setup` starts it not linked, so a portal's Set-up can be walked on a dev home: Connect links, the fake extension connects once the guide "opened", and the store counts as allowed once its page "opened" (build the extension first: `pnpm --filter @silas/extension build`). A `pages.json` entry is a file name, which serves both a fetch and a drawn read, or `{ "fetched": "orders.html", "drawn": "orders-drawn.html" }`, which serves each its own file (the empty placeholders and the drawn page). In a portal's tests, `fakeContext({ browser: { state, page: (url, how) => ... } })` does the same: `how.drawn` says which was asked.

The threat model is in `docs/security/browser-link.md`.
