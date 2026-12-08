# 0053. A portal's Set-up drives the browser link

- Status: Superseded by [0091](0091-amazon-is-decommissioned.md) (Amazon decommissioned, 2026-12-07); before that: Accepted
- Date: 2026-11-22
- Deciders: Benny (owner), plus Claude, who drafted it (#1027)
- Amended in part by: [0079](0079-the-cart-fills-unattended.md) (points 1, 3 and 4: a portal may ask for the acting switch page, and core may start the linked browser for a fill the owner asked for)

## Context

ADR-0051 linked the owner's browser from the hub's Settings page: press **Link a browser**, then load the Silas extension by hand (the extensions page, Developer mode, Load unpacked, the folder) and allow a site in the extension's menu. The owner opened the Amazon body on the installed build and found its Set-up confusing: plain text pointing at the hub's Settings and Portals pages, and one button, Import orders. They asked for a body that says what to do, a button like "Connect with extension", and the app opening things itself: it is one owner on their own machine.

What the browser allows, proved in a real browser on 2026-11-22:

- A second process handing `chrome://extensions/` to a running Chromium gets the new tab page, not the extensions page: Chromium takes only web-safe and `file:` addresses from the command line.
- `--load-extension` is off in branded Chrome.
- No program may add an extension or grant it a site: Load unpacked, and the site permission prompt, are the owner's clicks in the browser.

The body's window holds a token with only `plugin:<id>` (scene.rs, windows.rs), and the browser link's routes and the masters' PATCH were admin only, so a body could not drive any of it.

## Decision

1. **A portal's own Set-up drives the browser link.** The Amazon body walks four steps, one at a time, the current step's button the only primary: the store, Connect, Allow, and the first read. It calls core's `/v1/browser-link` routes through `useBrowserLink()` in `@silas/sdk/react`, which the hub's Settings card uses too. `ctx.browser` gains nothing: a plugin's server gets no new power.
2. **Who may call the routes.** An admin, as before, and a portal's own window (a token with exactly `plugin:<id>`, never a wildcard) for a portal that declares `browserHosts`: it may read the link's view (with only its own sites of what the extension said), link (once: a link already made stays), open core's guide page, and ask the extension to show its page for one of its own sites. **Unlink stays admin only.** A portal's own window may also PATCH that portal's master's `wants`, and nothing else of it (never `may`, nudges or memory), and gets the wants back: the Amazon store is saved from its Set-up.
3. **Core opens only its own guide page.** Linking writes `<home>\browser\connect.html`: a static, self-contained dark page with the four clicks (the SDK's `CONNECT_STEPS`, the words the Set-up shows too), the extensions page's address and the extension's folder to copy, and the honest sentence that the browser lets no program add an extension by itself. Inline CSS and a tiny inline script, a Content-Security-Policy that blocks the network, no token, nothing of the home but the folder. Core writes it again at each start while linked; unlink removes it with the link's folder. `POST /v1/browser-link/guide` opens it, through the launcher (`apps/core/src/ops/browser-launcher.ts`), Windows only, every program run with `execFile` and each value one argument, no shell:
   - the default browser, when it is Chrome or Edge (HKCU's https `UserChoice` ProgId): `explorer.exe <guide>`; Explorer starts the browser, so it is never core's child (core runs in a job that ends its children);
   - the other one, when the owner asks for it: its exe from `App Paths` (HKLM, then HKCU); if it isn't running, `explorer.exe <exe>` first, then wait up to 10 s for its process; then `<exe> <file URL of the guide>`, which hands the page to the running browser and exits. With no process after the wait, nothing is opened. "Running" means a live process whose path is that very exe (`Get-Process` through `powershell.exe`, a fixed command): a process that only shares the name (a test browser, another Windows user's) can take no hand-over, so it doesn't count;
   - it never opens a `chrome://` or `edge://` address and never a string a caller gives: the guide's path is fixed when core makes the launcher, and the route takes only `chrome` or `edge`.
4. **The extension may be asked to show its own page.** Core's new `open` message (protocol 3) names one declared site. The extension honours it only for a site in its `BROWSER_HOSTS`, opens only its own page (`popup.html?host=<site>`) in a foreground tab whose window comes forward, reuses that page when it is already open (found with `runtime.getContexts`), and ignores a second `open` within 5 seconds. Core sends it at once to an extension that can take it; with none connected it keeps it, one at a time, for 15 minutes, and sends it right after the next hello unless that hello already allows the site; to an older extension it answers `too-old`, and the Reload core already asks for brings one that can. The page says what Silas may do on the site, has a big **Allow** (the browser's own prompt, from that click), then the drawn switch (ADR-0052) and "You can close this tab".
5. **The browser's prompts stay the owner's clicks.** Load unpacked, Allow and the drawn switch's `scripting` grant are each the owner's press in the browser. The extension gets **no new permission**: no `tabs`; opening and focusing its own tab and window needs none.
6. **Only the extension's own pages change a switch.** The worker takes a message only from a sender with the extension's id and its own address (`chrome-extension://<id>/…`): the popup, and its page in a tab. A script the extension ran in a site's tab (a drawn read's function, in the isolated world) carries the extension's id with the site's address, and stays refused.
7. **A dev home walks it without the machine.** Under the fake browser (`SILAS_BROWSER=fake` or `fake-setup`) the link's registry keys and token stay in memory and the launcher is a fake: a dev Link writes no registry key and no credential. `fake-setup` starts not linked; the fake extension connects once the fake launcher "opened" the guide, and a site counts as allowed once `open` showed its page.

## Consequences

- The owner's path is one button, Connect, then four clicks the guide and the body both list, then Allow on a page that opens by itself, then a first read that starts by itself. A sign-in gets **Open Amazon**; the export moves to the foot, under "Orders from before".
- The words of the stops and of the portal's status name the portal's Set-up, not the hub's Settings page.
- A compromised core already holds every token and the data home. What this adds to it: it can open its own guide page in Chrome or Edge, and ask the extension to show the extension's own page for a declared site. Neither grants anything: the guide is static, and Allow is the owner's click in the browser's prompt.
- A compromised portal window (an XSS in a body) gains: reading the link's view for its own sites, linking a browser once (registry keys and a token for this home's host, which only the Silas extension can use), opening the guide, asking the extension to show its page for its own sites, and setting its own portal's wants. It cannot unlink, change `may`, reach another portal's sites or wants, or grant a site.
- Polling: while Set-up waits on the browser, the body reads the overview and the link's view every 2 s; the launcher keeps which browsers are installed for 30 s, so that costs no registry reads.
- Revisit if Chromium ever lets a program open its extensions page or load an extension with the owner's OK, or if a second portal needs a Set-up (the SDK's hook and words are ready for it).

## Alternatives considered

- **Open `chrome://extensions` from core.** The browser refuses it from the command line (tried); a new tab page is all the owner would get.
- **`--load-extension`.** Off in branded Chrome; and a browser started with it by core would be core's child.
- **Keep the link admin-only and send the owner to the hub's Settings page.** What the owner found confusing; the body is where they are.
- **An `amazon.*` action that saves the store or opens the browser.** It would give a plugin's server a power over the owner's settings or machine; the owner's press in the body, through core's own routes, keeps it the owner's.
- **The `tabs` permission to find and focus the extension's page.** Not needed: `runtime.getContexts` finds the extension's own pages, and opening and focusing a tab or window needs no permission.
