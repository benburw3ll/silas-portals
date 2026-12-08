# 0052. The browser link may read a page its own tab drew, when the owner grants it

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted
- Date: 2026-11-22
- Deciders: Benny (owner: orders read from Amazon's own pages in the owner's own browser; the grant per site is theirs); drafted by Claude
- Amends: [0051](0051-amazon-orders-from-the-owners-browser.md), its point 2. Point 5 amended by [0054](0054-the-browser-link-may-act-and-the-owner-presses-buy.md) (acting)

## Context

This was built without the owner's answer to the board's Decide draft on reading drawn pages (ADR-0051, "Found on the first look"). That is why it ships off, and why the owner's grant in the browser is the decision: `scripting` is handed over only through the browser's permission request, from the owner's own click on a site's switch, and nothing changes for an owner who never makes it; the browser itself enforces that.

The owner asked for orders read from Amazon's own pages in their own browser (ADR-0051, point 1). A fetch with the browser's own cookies gets the orders list with each order card an empty placeholder (`div.csd-encrypted-sensitive`) that Amazon's own scripts fill in after the page loads; the order's id, day, total, products and status, and the links to its details, aren't in the fetched page. Buy Again and search results arrive whole and are read by fetch today.

ADR-0051's point 2 says the extension only fetches and has no access to tabs or page scripts. Reading what the browser drew needs one of them. What the browser offers an extension for it:

- **A tab of its own** (`chrome.tabs.create`, no `tabs` permission needed for a tab the extension opened itself), which loads the page with the browser's cookies and runs the site's scripts as when the owner opens it.
- **`chrome.scripting.executeScript`**, which runs a function the extension ships in that tab and returns what it answers. It needs the `scripting` permission and a host permission for the page. `scripting` can be an optional permission: the extension can request it only from the owner's click, and holds it until it gives it back or the owner removes it on the extensions page.
- **An isolated world**: the injected function runs with the page's DOM but its own JavaScript globals, so the page's scripts can't see or change it.

## Decision

1. **A portal may ask for a drawn page.** It lists, in its manifest's `browserDrawnHosts`, which of its `browserHosts` it reads drawn: exact hosts, each one also in `browserHosts` (the manifest and `pnpm check` refuse any other). It calls `ctx.browser.getDrawn(url, { ready, gone })`. `ready` is a CSS selector the page must match before it is read, and `gone` one it must no longer match (an empty placeholder); both are data, at most 200 characters, with no control characters, checked by core and again by the extension, and only ever handed to `querySelector`. With neither, the page is read once its element count stays the same for a short quiet period.
2. **The owner's switch, per site, ships off.** In the extension's menu, each allowed site a portal declared drawn gets one switch, "Read pages after the browser draws them", with one sentence on what it means. Turning it on asks the browser for `scripting` (an optional permission, never asked at load) from that click; the browser grants it only from such a click, with its own dialog or, since the site is already allowed, at once. That click is the owner's decision. Turning it off stops drawn reads for the site, and the last switch off gives `scripting` back. The switches live in `chrome.storage.local` and go to core with the extension's hello and state.
3. **What a drawn read does.** The extension checks the ask again (https, a declared drawn host, the host permission, the switch, `scripting`) and refuses without opening anything. It opens the URL in a new background tab of its own (`active: false`), waits for the load and the ready condition under a hard timeout (25 seconds, inside core's 30), and reads the page once with `executeScript`: on that tab id only, the main frame only, in the isolated world, passing a function constant from the extension's own code that returns `location.href` and `document.documentElement.outerHTML` (and the navigation's status when the browser gives it). No string from core is ever run as code. A final URL off the asked host gives no text (`left-host`); the size cap is the fetch's (`too-big`). The tab is closed in `finally`, on a timeout too, and the ids of the tabs it opened are kept in `chrome.storage.session` so a worker that died mid-read closes them when it starts again. One drawn read at a time.
4. **Core refuses a drawn ask** unless the portal declared the host drawn (`drawn-not-declared`), the extension reported the owner's grant for it (`drawn-not-granted`), and the extension's hello says it can draw (`protocol` 2; an extension from before this record is `extension-too-old`, and its plain fetches keep working). A drawn read waits in the same queue at the same pace and under the same ceilings as a fetch, and counts as one page. Its audit row's action is `browser-drawn:<host>` (a fetch's stays `browser:<host>`), and the pace counts both. The log and audit rules stand: never the path, the query or the page.
5. **ADR-0051's point 2 is amended.** What stays: a GET navigation only, over https, on hosts a portal declared and the owner allowed; never a click, a typed key, a form or a post; no cookies permission and no cookie reaching core; never a tab the owner opened (no `tabs` permission, no query of the owner's tabs); the page never stored or logged; the pace. What is new, and what it costs:
   - **A tab the extension controls.** It shows in the owner's window for a few seconds while the page draws, then closes.
   - **An injected constant function.** The extension ships it; core can't change it.
   - **The site's scripts run in that tab** exactly as when the owner opens the page: the same requests, the same tracking, the same robot checks.
   - **`scripting`, once granted,** works only on the hosts the owner allowed (it needs a host permission too), and the extension uses it only on its own tab.
   - **A background tab may draw less** than a tab the owner looks at: browsers slow hidden tabs, so a page that waits for a visible frame may not finish. The ready selectors and the timeout bound it.

## Consequences

- **Orders can be read from Amazon's own pages** once the owner turns the switch on for their store, and only then: the order reader (#1017) uses `getDrawn` and keeps the export as history and correction.
- **The extension changes** (0.2.0): the `storage` permission (the switches; the drawn tabs' ids, which must not outlive the browser session) and `scripting` as an optional one. A core install copies it into `<home>\browser\extension` at the next start while linked; core tells an older extension that says hello to reload itself from there, and when the browser still runs the old one, `cli doctor` and `cli browser status` say so and the owner presses Reload on the browser's extensions page.
- **The threat model grows** (`docs/security/browser-link.md`): a hostile page in the extension's tab meets an isolated world and a constant function, and nothing from the page is run or trusted beyond being text for the portal's parser.
- **Amazon's terms** are as ADR-0051 says; a tab that runs Amazon's own scripts looks more like the owner than a fetch does, and is still an automated read the owner directs.
- **Revisit** if a browser offers a way to read a drawn page without a tab, if Amazon puts the orders back in the fetched page, or if the owner's answer to the Decide draft is no: then the switch stays off for good, or the drawn read goes.

## Alternatives considered

- **The export alone for orders:** days old and a snapshot; "what is arriving" can never come from it (ADR-0051).
- **Reading a tab the owner already has open:** needs the `tabs` permission and reads what the owner is looking at, whenever it is there; the extension's own tab reads only what a portal asked for.
- **Decrypting the cards in core:** means re-making Amazon's page scripts and holding their key in core. Refused.
- **An offscreen document with frames:** Amazon refuses to be framed, and getting past that means stripping its headers with `declarativeNetRequest`. Refused.
- **A headless or second automated browser:** ADR-0051 refuses it (a session outside the owner's browser, and what robot checks are built to catch).
