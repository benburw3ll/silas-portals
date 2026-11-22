# The browser link

Some portals need a page only the owner's own signed-in browser can get. The browser link lets such a portal ask for that page without core ever holding the owner's session (ADR-0051). A small Silas extension in the owner's browser fetches the page and hands back its text; the portal reads it and drops it.

Nothing is on by default. No registry key, no token and no site permission exists until the owner links a browser and allows a site.

## What it can and can't do

- It **fetches with GET**, over **https**, on a site a portal declares in its manifest (`browserHosts`) and the owner allowed in the browser's own permission prompt. Nothing else: it never clicks, fills a form, posts, adds to a cart or buys.
- It has **no access to cookies, passwords, tabs or page scripts**. The browser sends its own cookies with the fetch; neither the cookies nor the password ever reach core.
- It keeps **a person's pace**: at least 3 seconds between pages of a site, at most 60 an hour and 300 a day per site, at most 2 asks waiting per portal. A restart doesn't reset the count.
- **The page is never kept.** It goes to the portal that asked and nowhere else: not the database, the logs, the audit or a backup. The log and the audit hold the portal, the site, the status, the size and the time, never the address's path or query.
- It works **only while the browser runs**. With the browser closed, a portal shows what it last read.
- It works with **Chrome and Edge** on the hub machine.

## Linking a browser (once)

1. **Link.** On the hub's Settings page, press **Link a browser** under Browser link. (Or, from the installed app's own Node: `& "$env:LOCALAPPDATA\Programs\SilasPortals\node.exe" "$env:LOCALAPPDATA\Programs\SilasPortals\core\cli.mjs" browser link`.) This registers the Silas extension's native host for this Windows user, makes its token and copies the extension into the data home.
2. **Load the extension.** In Chrome (`chrome://extensions`) or Edge (`edge://extensions`), turn on **Developer mode**, choose **Load unpacked** and pick the folder the Settings card names: `<data home>\browser\extension`.
3. **Allow a site.** Open the extension's menu (the Silas Portals icon) and press **Allow** beside the site a portal needs. The browser asks; say yes.

`cli browser status` says where the link stands, and `cli doctor` has a **Browser link** line: not linked, linked and seen when, or linked and away.

## Pausing and removing it

- **Pause** in the extension's menu stops every fetch; a portal then hears `paused`. **Resume** starts them again.
- **Remove** beside a site takes its permission back.
- **Unlink** on the Settings page (or `cli browser unlink`) removes the registry keys, the native host's files, the extension's copy and the token. Then remove the Silas extension in the browser's extensions page.

## For a portal

Declare the exact sites in the manifest (`browserHosts: ['shop.example.com']`), then call `ctx.browser.get(url)`; `ctx.browser.state()` says whether a browser is linked, whether it is running, and which of the portal's sites the owner allowed. A refusal is a `BrowserError` with one of: `not-linked`, `away`, `host-not-declared`, `host-not-allowed`, `paused`, `too-many`, `too-big`, `left-host`, `timeout`. In `pnpm dev` the fake browser serves pages from `SILAS_BROWSER_PAGES` (a folder with a `pages.json`), so a portal's reading runs with no extension.

The threat model is in `docs/security/browser-link.md`.
