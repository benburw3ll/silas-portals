# Security review: screens beyond loopback

- Date: 2026-12-09
- Scope: what O7's first build adds (#75, #99, ADR-0019, ADR-0092): the screens listener behind `tailscale serve`, pairing codes, device and child tokens, the browser's device cookie, core serving the UI, and the Mac app (`apps/screen`). This is #103's review.
- Method: the code at `60b3e96c`, read route by route; the repo's in-memory test app, asked what a paired device's token reaches; Tailscale's `serve` source for what it adds to a request; the sources of Tauri 2.12.5 and wry 0.57.1 for the Mac app's command gate, init script and navigation lock. Not run: a real tailnet, and the Mac app on a Mac.
- **Result: passes with conditions.** No path was found from the private network to an `admin` route, a secret, the AI caps, a token or Telegram's setup, nor from a web page to a paired browser's session. One path gives a screen more than the contract says (condition 1), and four cheap locks are missing (2 to 5).

## What is exposed, and to whom

- Core still binds `127.0.0.1` only. The **screens listener** is a second loopback port, open only when the home's `config.json` sets both `screensPort` and `privateHost`. `tailscale serve` gives it the address `https://<privateHost>` (say `https://hub.example.test`) on the owner's tailnet and passes each request on with its Host unchanged.
- **Who reaches it:** every machine the tailnet's access rules let through to the hub's port 443, any program on the hub machine itself, and the whole internet if Funnel is ever switched on.
- **Without a token** it answers `GET /v1/health`, `POST /v1/pair` and the built UI's static files, the pair page among them. Nothing personal.
- **With a device's or a child's token:** the actions, events and glance views of the portals in its scopes, the desktop's layout, and the owner's name, time zone and units (`/v1/profile`).
- **The loopback listener is as it was:** no cookie, no `/v1/pair`, every Host but loopback refused. A device token sent there as a bearer works with the same scopes, which takes a program on the hub.

## What is worth protecting

- The portals' data (health, the doorbell, lists, photos) and their actions (lights, writes).
- `admin`: secrets, tokens, the AI caps and spend, Telegram, Silas's settings, rules and memory, automations, consent.
- The owner's outside accounts: Ring, WHOOP, Apple, the Echo's pairing.
- Device tokens, child tokens, the cookie and pairing codes; the hub staying up; the AI budget.

## Trust boundaries

1. **Tailnet → `tailscale serve` → the screens port.** TLS ends at Tailscale, with the hub's certificate. Core tells a screen from the hub's own apps by the port alone: it reads no `X-Forwarded-*` and no `Tailscale-*` header.
2. **A page on the hub's origin ↔ every other site.** `ts.net` is a public suffix, so a tailnet's name is the site: another machine of the same tailnet is same-site with the hub, and SameSite alone does not stop its pages.
3. **In the Mac app:** Rust and the key store (the device token) ↔ the hub window's page (a child token) ↔ the pair window (no token).
4. **The hub machine is trusted.** Code running there as the owner can read the data home already.

## Threats

Files are under `apps/core/src` unless they say otherwise.

1. **`admin` from a screen.** Stopped by `http/middleware/screens.ts` (`screensToken`), which runs before every route of the `/v1` app and refuses a token that holds `admin` or is not a device's or a child's: the shell's ephemeral tokens and every stored token from before (the migration makes them `api`). `auth/pairing.ts` makes no code with `admin`, and `http/routes/auth.ts` mints no child wider than its device. `test/screens.test.ts` walks every route the app has, so a route added under `/v1` later is walked too. Left: condition 1; and the walk skips routes outside `/v1/`, where only the static pages are today.
2. **One listener taken for the other.** Two apps on two servers (`wire/http.ts`, `http/app.ts`); neither reads a header to decide which it is. The cookie is read only by `screensToken`; `/v1/pair` is mounted only on the screens app; answers are signed for the shell only on loopback (`http/ui.ts`). Left: nothing found.
3. **A forged Host, DNS rebinding, another site's requests.** `screensGuard` wants the Host to be exactly `privateHost` and an Origin, when sent, to be `https://<privateHost>`; a page in a browser on the hub that reaches `127.0.0.1:<screensPort>` under another name gets `403`. The cookie is `__Host-silas-device`, HttpOnly, Secure, SameSite=Strict, so a same-site machine cannot set or overwrite it. With the cookie, a change needs our Origin, the event socket's upgrade always needs it (no cross-site socket), and a read passes only with no Origin (or ours) and a `Sec-Fetch-Site` that is `same-origin` or absent. No CORS header is ever sent. Left: a browser too old to send `Sec-Fetch-Site` lets a same-site page fire reads it cannot see; no HSTS header and no `nosniff` on API answers.
4. **Pairing.** A code is 40 random bits, stored as a SHA-256 hash, good for 5 minutes, and used up with the token's insert in one immediate transaction, so a race has one winner (`auth/pairing.ts`). The clock is the hub's. Ten tries a minute for every caller together is 50 guesses against one code's life. Wrong, used and expired answer the same. The code travels in the fragment, and the pair page takes it out of the address bar before reading it (`apps/ui/src/pair/Pair.tsx`). Left: whoever reaches the listener can spend the ten tries and keep the owner from pairing for as long as it keeps at it, which is the lesser evil while every caller is `127.0.0.1`; condition 3.
5. **A token's life.** A device token is 256 random bits, kept as a hash, ends 90 days after pairing or after 30 days unused; a child works only while its device does (`auth/tokens.ts`). Revoking a device deletes its children in the same statement and closes their sockets at once (`http/routes/events.ts`), within 2 seconds from the command line. A browser cannot turn its cookie into a token a script can read (`http/routes/auth.ts`). A `hubOnly` action (sign-ins, connects, the Echo's pairing) is refused to every device and child (`http/routes/actions.ts`); all seven are also `tool: false` and `automatable: false`, so neither Silas nor an automation runs one. Left: conditions 1 and 5; a screen cannot end its own token (the Mac app's Unpair only forgets it); the failed-credential throttle is a signal, not a brake, since a right token always passes; a child with one portal's exact scope is that portal's own window, so it may set that portal master's wants and use the core actions the portal names (lock rules, light rules), as the hub's own window does.
6. **Leaks.** Request logs hold the method, the path and the status; pairing logs the device's id; a refused hub token logs its id (`http/app.ts`, `http/routes/pair.ts`). Codes and tokens are given to the log scrubber. Every `/v1` answer on the listener is `no-store`, and pages send `Referrer-Policy: no-referrer`. A browser never gets the token in a body. The Mac app logs statuses and error text, and its settings file holds the hub's address and the device's name only. Left: `/v1/health` tells anyone on the tailnet the build, the uptime and Telegram's state.
7. **The served pages.** The policy in `http/ui.ts` (`screensCsp`): scripts, styles, fonts and frames from the page's own origin, connections to it and its `wss://` only, no objects, no base, no form targets, `frame-ancestors 'none'`. `/` redirects to a fixed path. The file server takes known types under the UI folder only, and refuses dotfiles, backslashes, colons, empty segments and anything that leaves the folder. Left: every portal's page shares one origin and one cookie on a browser, where the hub gives each window its own token; the portals are built-in code (ADR-0006).
8. **The Mac app** (`apps/screen/src-tauri/src`). The device token stays in Rust and the OS key store, one entry per hub origin, so it only ever goes back to the hub that gave it (`store.rs`, `client.rs`). HTTPS with certificate checks, plain HTTP for a loopback hub only, no redirect followed (`hub.rs`, `client.rs`). The hub window's page gets a child token from an init script in the main frame; it can go nowhere but the hub's origin, opens no new window, and no capability names it, so Tauri refuses it every command (`main.rs`, `build.rs`, `capabilities/pair.json`). A second launch hands over without its arguments, so `--hub` cannot move a running app, and a first launch with another hub finds no token for it. Left: condition 4; the init script trusts the navigation lock alone; the app is signed ad hoc and not notarized, so what the owner installs is only as good as where it came from.
9. **The operator's side.** `cli doctor` warns when `tailscale serve status` shows Funnel on (`ops/screens.ts`), and the setup doc says never to use it and to give the hub a name that says nothing personal. Left: condition 2; the tailnet's access rule is the owner's to write (the checklist below); a program that takes the screens port before core does gets what `tailscale serve` passes on, tokens included, and doctor does not notice.
10. **Homes from before.** Every stored token becomes `api` and is refused on the listener. An empty home, or one with only one of the two settings, has no listener; doctor says "half set". A port that is taken costs the screens only.

## Conditions

Before the real data home accepts a pairing:

1. **A screen reaches Silas and its settings through the wildcard.** The default scope `plugin:*` (and a child minted with `plugin:assistant`) covers core's own `assistant.*` actions, whose scope "only admins hold" until now. Checked on the test app: a device token, bearer or cookie, adds a standing rule (`assistant.rules`), adds and lists memory facts, lists the automations (and by the code switches one on or off), resets the hub chat and runs a turn of Silas that spends AI money (`assistant.ask`), while `/v1/assistant` and `/v1/memory` answer it `403`. A rule or fact planted this way outlives the device's revocation. Close it in `http/routes/actions.ts` and `http/routes/events.ts`: a device or child never reaches a name whose owner is on `RESERVED_IDS`, except through the owner's door; `deviceMayHold` and `childMayHold` refuse `plugin:<reserved id>`; a test pins it. Web chat (#101) then opens Silas on purpose, with its own scope.
2. **Refuse Funnel in code.** `tailscale serve` marks a request that came through Funnel with `Tailscale-Funnel-Request`; `screensGuard` should answer it `403`.
3. **Bound the pairing body.** `POST /v1/pair` reads a JSON body of any size from a caller with no token; a body limit of about a kilobyte, as `/v1/findings` has.
4. **The Mac app's artifact.** CI uploads `silas-portals-mac` from every pull request, a stranger's fork included now that the repo is public. Upload only for the repo's own branches, and say in `apps/screen/README.md` to take it only from a "Mac app" run on `main`.
5. **Make `hubOnly` hold by construction.** `defineAction` should refuse a `hubOnly` action that is a tool or automatable, since only the HTTP route checks the flag.

Worth doing, not blocking: an origin check inside the Mac app's init script; a way for a device to revoke itself; `/v1/health` trimmed on the listener; doctor noticing a screens port that core does not hold.

## The operator's checklist

1. **Funnel is off.** `tailscale serve status` shows no Funnel, and `cli doctor` says "Tailscale Funnel: off". Never run `tailscale funnel` on the hub.
2. **An access rule admits only the owner's devices.** In the Tailscale admin console's access controls, the rule that reaches the hub names the owner's own devices (or user) as its source and the hub's port 443 as its destination: no `*` source, no shared-in user, no shared machine.
3. **The hub's machine name says nothing personal.** Its HTTPS certificate puts the name in public certificate logs for good.
4. **`tailscale serve` points at the screens port only,** the one `cli screens status` shows, never at the port in `core.json`.
5. **Codes are read off the hub and typed into the hub's own address.** A code is worth a device to whoever gets it within its 5 minutes.
6. **The Mac app comes from a "Mac app" run on `main` that the owner started,** or from the owner's own build. Never from another pull request's run.
7. **A lost device:** revoke it on the hub, then remove it from the tailnet. Until condition 1 is closed, also read Silas's rules and memory after revoking.
8. **Now and then:** `cli devices list`, and revoke what is no longer used.

## Not covered yet

- **Web chat (#101):** a screen as a door to Silas needs its own scope, its own cap and a rule for writes. Condition 1 exists because that door is open early.
- **The phone page (#100)** and a service worker that caches the UI's static files.
- **The console on the Mac (#76):** a window per portal with its own child token, and a Tauri capability for the hub's origin limited to the widget commands. Today's app grants that origin nothing.
- Notarizing the Mac app; a Mac as the hub (#73); the Telegram relay (#82); MCP (#102).
