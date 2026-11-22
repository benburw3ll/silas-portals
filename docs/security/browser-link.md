# The browser link: threat model

ADR-0051, #1015. The owner's browser fetches a signed-in page a portal asks for, through the Silas extension and a native messaging host. What it guards: the owner's signed-in sessions in that browser, and core's API.

## The parts

- **The extension** (`apps/extension`): Manifest V3, permissions `nativeMessaging` and `alarms` only; each site a portal declares is an optional host permission the browser asks the owner for. No content scripts; none of `cookies`, `tabs`, `scripting`, `webRequest` or `history`. Its id is fixed by the public key in its manifest.
- **The native host** (`apps/core/src/tools/browser-host.ts`): started by the browser through `<home>\browser\host.cmd`, registered under `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.silasportals.browser` and the Edge key, whose manifest's `allowed_origins` names only the extension's id. It reads core's port from `core.json` and the link's token from Credential Manager, and passes messages on. It holds no state and logs nothing.
- **Core** (`apps/core/src/plugins/browser.ts`, `/v1/browser/socket`): checks every ask, keeps the pace, hands the page to the portal that asked.
- **The token**: scope `browser`, made at link time. It opens `/v1/browser/socket` and nothing else; every other route, the events stream included, answers 403 to it, and admin can't open the socket.

## Threats

1. **A hostile web page.** It can't reach the native host: only the extension whose id is in `allowed_origins` can, and the browser enforces it. It can't reach core's API: there is no new listening port, core's guard refuses foreign Hosts and Origins, and it has no token. The extension runs no script on any page and reads no page it wasn't asked for.
2. **A hostile extension.** Another extension can't connect to the native host: its id isn't in `allowed_origins`. It can't message the Silas extension: no `externally_connectable`. An extension the owner installed with broad host permissions can already read those sites itself; the link adds nothing to what it can do.
3. **A hostile local program** running as the owner. It can read Credential Manager, the data home and the registry as the owner can, so it could take the link's token. With it, it can only answer asks (feed a portal a false page) or take asks (learn which URLs a portal reads); it can't call an action, read an event or a setting, or reach an admin route. It already has the owner's browser profile on disk. A program as another Windows user reaches none of it: the keys are HKCU and the home is the owner's. The host program answers only when the browser passes the Silas extension's origin as its caller.
4. **A stranger's native host manifest pointing at the host program.** The program checks the caller's origin argument and exits for any other; without the token in this user's Credential Manager it reaches nothing in core anyway.
5. **An ask core shouldn't send.** A portal can ask only through `ctx.browser`: https only, no user or password, no port, a host it declared exactly (no wildcards: `pnpm check` and the manifest refuse them), GET only (there is no way to ask for anything else). The extension checks https, the host and the owner's permission again before it fetches, and refuses without fetching.
6. **A page that redirects elsewhere.** The extension never passes on another host's page (it sends the final URL with no text), and core refuses any final URL off the asked host (`left-host`).
7. **The pace bypassed.** One queue per host, shared by every portal; the hourly and daily ceilings count the call audit's rows, so a restart keeps them; at most 2 asks per portal wait.
8. **A page or its address in a log, the database or a backup.** Core hands the page to the caller only. The log and the audit (`browser:<host>`) hold the portal, host, status or refusal code, bytes and milliseconds; tests prove neither holds the path, the query or any of the page. Error messages are core's own words.
9. **Linking for every user.** Only `HKCU` keys are written; the code refuses any other hive. One home per Windows user: linking a second home is refused while another is registered.

## What would change

If the owner later allows the extension to read a page after the browser has drawn it (ADR-0051, "Found on the first look"), the extension would need a tab or `scripting` (and a host permission at load), which threats 1 and 2 above would have to be written again for: a drawn page runs Amazon's scripts, and reading it means an injected script or a tab the extension controls.
