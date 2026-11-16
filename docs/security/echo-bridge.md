# Security review: the Echo bridge on the home network

- Date: 2026-11-16
- Scope: the first listener of the hub that is not on loopback, the Echo portal's Matter bridge (ADR-0034, #492). It reviews the design and the spike on [`spike/492-matter-bridge`](https://github.com/benburw3ll/silas-portals/tree/spike/492-matter-bridge); the portal itself (#493) and sayings (#494) are built against it.
- Method: matter.js 0.18.0's sources, core's code at `809a276`, and the spike's test run on the hub machine (its report is quoted in ADR-0034, "The spike"). Line numbers in `@matter/*` files are in their published `dist/esm` code.
- **Result: passed with conditions.** The design leaves no path from the network to core's API, data, secrets or other portals. The conditions under "What #493 must do" are what keep it that way; the portal stays `devOnly` until each one is in the code with a test.

## What is exposed

| Listener | Address                    | When                                             | What answers                                              |
| -------- | -------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| UDP 5540 | `[::]`, every IPv6 adapter | While the portal is on and core runs             | Matter (PASE to pair, then CASE), encrypted per session   |
| UDP 5353 | `[::]`, every IPv6 adapter | Same                                             | mDNS: the bridge's adverts, and answers to Matter queries |
| (IPv4)   | none                       | Never: `network.ipv4: false`, `mdns.ipv4: false` |                                                           |
| (TCP)    | none                       | Never: matter.js's TCP transport is off          |                                                           |

Core's HTTP API stays on `127.0.0.1` (`apps/core/src/core.ts:636`), and its Host check stays loopback-only (`apps/core/src/http/middleware/host-origin.ts:16`). The spike shows the process holding UDP `[::]:5540` and `[::]:5353` and no TCP port while the bridge runs.

## Who might attack

- **A device on the home network that is not paired:** a guest's phone, a compromised smart plug, a visitor on the Wi-Fi.
- **A paired controller:** the Echo, and through it whoever controls the owner's account with its vendor (shared households, a compromised account, the vendor's cloud).
- **Someone who can read the hub's logs, events, Telegram chat or the repository.**
- Not in scope: code already running on the hub as the owner, which can read the data home today.

## The questions

### 1. Is there a path from a Matter message to core's HTTP API, the database, secrets or another portal's actions?

No, by construction, and the conditions keep it so.

- **The HTTP API.** matter.js speaks Matter over UDP and never calls core's HTTP API: it has no token and the portal gives it none. Core's API keeps its loopback bind and Host check.
- **What a Matter message can cause in core.** The bridge's endpoints are matter.js behaviors. The portal reacts to one thing only: an on/off change on a switch's endpoint, which publishes `echo.switched { switchId, on, at }` with `ctx.emit`, and a plugin can emit only its own events (`PluginHost.context()`, `apps/core/src/plugins/host.ts`, ADR-0026). Labels or other attributes a controller writes inside Matter change nothing in the hub (ADR-0034 decision 2).
- **Other portals.** `echo.switched` reaches another portal's action only through an automation the owner made and switched on, under ADR-0026's rules: `may`, a write needs the owner's chain or `auto`, depth 5, the audit row. The portal's code never calls `ctx.call` in response to a Matter message (condition 2).
- **The database and secrets.** matter.js gets one thing of core's: the storage adapter, which reads and writes the single secret `echo.matter-state` through the portal's `ctx.secrets`, scoped to `echo.` (`apps/core/src/plugins/secrets.ts`). It gets no `ctx.db`, no other secret and no filesystem (`config.installFilesystem = false`, the spike's `matter-env.ts`).
- **matter.js's own remote interfaces.** matter.js has optional HTTP, WebSocket and MQTT behaviors (`@matter/node` `behavior/system/http`, `websocket`, `mqtt`). The bridge's node is `ServerNode.RootEndpoint` with the portal's commissioning server and none of them (condition 3); the spike shows no TCP listener.
- **Residual risk:** matter.js parses network input inside core's process. It is JavaScript (no native parser), so a bug there is a crash or a stall of core rather than code execution, and the shell restarts a crashed core. ADR-0034 keeps "the bridge in its own process" as the answer if that ever happens.

### 2. What can an unpaired device on the network do, and can the pairing window stay open with nobody there?

- **Always, while the portal is on:** see the operational advert of a paired bridge (`_matter._tcp`, see question 6) and send UDP to 5540. Without a session, Matter answers nothing but the secure-channel handshakes, and CASE needs a certificate from a fabric the bridge already trusts.
- **Only while a pairing window is open:** see the commissionable advert (`_matterc._udp`) and try PASE with a guess of the passcode. The passcode is random (27 bits, matter.js's generator, never the well-known test value), PASE is SPAKE2+ with at least 1000 PBKDF iterations, and the window closes after 20 failed attempts (`@matter/protocol` `session/pase/PaseServer.js:24`, `:80`).
- **The window with nobody there.** matter.js opens a window by itself whenever an uncommissioned node starts, for up to 48 hours (`@matter/protocol` `protocol/DeviceCommissioner.js:235`; the spike's first start shows `pairing window=BasicWindowOpen`). A paired bridge opens none on restart (the spike: `pairing window=WindowNotOpen`). The portal changes the first case: the window opens only when the owner presses "Pair" in the hub, for 15 minutes, and closes on success, at the end, or after 20 failures (condition 4). A hub that restarts, or a portal switched on, never invites a pairing by itself.

### 3. What can a paired controller do?

Inside Matter, a paired controller is an administrator of the bridge, as with any Matter device (matter.js gives the commissioner's subject an `Administer` entry over the whole node, `@matter/node` `behaviors/access-control/AccessControlServer.js:79`). It can:

- switch the owner's switches (the plug-in units), which is what they are for;
- read every attribute, the contact sensors' states included;
- rename a bridged node inside Matter, which changes nothing in the hub;
- open a pairing window of its own and let another controller pair (Matter's multi-admin), or remove a fabric.

Outside Matter it can do one thing: cause `echo.switched` events, at most as fast as it flips switches (condition 5 bounds the rate). It cannot read the hub's data, the switch and saying labels the owner keeps in the portal's table, or anything of another portal. Because a controller can add another one, the hub lists the bridge's paired controllers (fabrics) and their count is in the portal's state, so a new one is visible (condition 6).

### 4. The commissioning state: where is it kept, can a failed write corrupt it, do backups seal it?

- **Where:** one secret, `echo.matter-state`, through the storage adapter (ADR-0034 decision 6). The spike's snapshot holds matter.js's contexts `sessions`, `fabrics`, `root.operationalCredentials`, `root.accessControl`, `events`, the node's attributes and the passcode, about 6 KB. matter.js has no filesystem and no file driver, so `%APPDATA%\matter` is never created (checked after the spike) and nothing of it lands in the data home.
- **A failed write:** each change writes the whole snapshot with one `SecretStore.set()`, one upsert of one row (`apps/core/src/secrets/store.ts:67`). The spike injected a failure: right after it the stored value was the last good snapshot and still parsed, and the retry then stored the new one (`injected one failed ctx.secrets write ... unchanged=true, parses=true`). A crash between writes loses at most the changes since the last write; matter.js's counters are designed for that.
- **Backups:** the `secrets` table is in the database, which every backup copies and encrypts (ADR-0021). A restored backup restores the pairing as of that backup.
- **Found:** the scrubber. `SecretStore.set()` adds each value, and each string of 8 characters or more inside it, to the log scrubber, which never drops one (`store.ts:69`, `apps/core/src/secrets/scrubber.ts:11`). The spike counted 22 writes to pair and one more per switch toggle, so the scrubber would grow by about 6 KB per toggle for as long as core runs, and scan every log line against all of it. Condition 7 fixes this before the portal ships.

### 5. The pairing code and fabric data: logs, events, Telegram, committed files

- **matter.js logs the codes by default:** an uncommissioned node logs the passcode, the discriminator, the manual pairing code and the QR at "notice" (`@matter/node` `behavior/system/commissioning/CommissioningServer.js:249`). The spike's control run shows it (`the passcode is in its log: 1 in Commissioning/notice`). The portal's commissioning server overrides that method (the spike's `QuietCommissioningServer`); with it, the spike's scan of all 649 log lines at every level found the manual code 0 times and the QR payload 0 times. The passcode appeared once, in the controller's own debug log (`ControllerCommissioner/debug`), and fabric ids at debug and info (`Fabric`, `ControllerCommissioner`). The hub runs no controller, but matter.js's text can still hold peer addresses and fabric ids, so none of it reaches core's log as text (condition 8).
- **Events:** `echo.switched` carries a switch id, a boolean and a time. No event carries a code, a fabric or an address (condition 9).
- **Telegram and the assistant:** the codes are shown in the hub's pairing view and the portal's widget only, from an owner-scoped action. They are never in an alert, a Telegram message, an action result Silas can read, `dailyLine`, `terms` or a glance (condition 9).
- **Committed files:** the spike prints no code; its report counts where they appear, and the ADR quotes it with the discriminator as `<redacted>`. Tests make passcodes at run time and use invented names (`Zorbulon`, `Example Bridge`).

### 6. Which adapters advertise, and what does the advert publish?

- **Adapters.** The bridge binds `[::]:5540` and matter.js's mDNS socket binds `[::]:5353`, joining the multicast group on every adapter that has an IPv6 link-local address (`@matter/nodejs` `net/NodeJsNetwork.js:129`). On Windows that can include virtual adapters (Hyper-V, WSL, a VPN). The loopback adapter cannot carry mDNS at all (no `fe80::` address), which is why the bridge cannot be loopback-only. The portal shows the advertising adapters and can pin mDNS to one by name (ADR-0034 decision 9).
- **While a window is open** (`_matterc._udp`, `@matter/protocol` `advertisement/mdns/CommissionableMdnsAdvertisement.js:55`): a random instance name; `D` (the 12-bit discriminator, which is in the QR too), `CM`, `VP` (vendor and product id), `DT` (14, an aggregator), `DN` (the device name), `PH`, and the session timing values. The spike saw `deviceName="Example Bridge" vendorId=65521 productId=32768 deviceType=14 commissioningMode=1 pairingHint=33`.
- **Always, once paired** (`_matter._tcp`): an instance named from the fabric's compressed id and the bridge's node id, as Matter requires, and the timing values.
- **In both:** a host name made from the adapter's MAC address (`@matter/protocol` `mdns/MdnsServer.js:464`) and the adapter's IPv6 addresses.
- **Decided:** `DN` is a fixed product text, never the owner's name or a room; the switch and saying labels are never advertised (they are bridged nodes' labels inside Matter, readable only by a paired controller). The MAC-based host name and the addresses are visible to the home network, as for any Matter device on it; accepted.

### 7. "Forget pairing"

An owner action in the hub with a confirmation. It stops the bridge, deletes `echo.matter-state` (every fabric, the sessions and the passcode go with it), and starts the bridge again uncommissioned, with a new passcode and no window until the owner presses "Pair". The Echo's side keeps a dead device until the owner removes it in the companion app (the checklist says so). The spike's control run shows an empty state starts uncommissioned (`a bridge on an empty ctx.secrets map starts commissioned=false`).

### 8. Logs

The portal's own lines hold switch and saying ids, counts, durations and the window's state. Never the passcode, a pairing code, a fabric or node id, a controller's address, or a label (condition 8). matter.js's lines are reduced to facility, level and a count (ADR-0034 decision 7).

### 9. The bridge while the portal is off, or after core stops

- **Off:** core loads only the portals that are on, and a switch change restarts core (`apps/core/src/plugins/switches.ts:157`), so an off portal's code, and its bridge, never runs.
- **Core stops:** the new `service` hook's `stop()` is awaited before `db.close()` (ADR-0034 decision 5). It closes the node and then matter.js's mDNS service, which belongs to the process, not the node. The spike shows both sockets gone once the nodes close (`after both nodes closed: 0 UDP socket(s) ... on 5540 or 5353`).
- **Core crashes or is killed:** the process ends and Windows closes its sockets. No other process of the hub runs matter.js.
- **Signals:** matter.js would trap SIGINT, SIGTERM and SIGABRT and set `process.exitCode` (`@matter/nodejs` `environment/ProcessManager.js:16`, `:65`, `:87`), next to core's own handlers (`apps/core/src/main.ts:29`). The spike's configuration turns that off (`SIGINT=0 SIGTERM=0 uncaughtExceptionMonitor=0` after loading).

### 10. The Windows Firewall prompt

The first time the bridge binds on the home network, Windows may ask whether Node.js (inside the installed app) may communicate on networks. The owner allows **private networks only**, never public. Nothing in the app clicks it, changes a firewall rule or asks for admin rights. Without it, the Echo finds nothing; loopback still works, so the hub's own views stay correct. `docs/testing/echo-checklist.md` has the step.

## What #493 must do

The portal stays `devOnly` until each of these is in the code with a test (or, where it says so, a check):

1. **Configure matter.js before it loads** (`matter-env.ts`): no argv, environment, config file, signal traps, exit codes, filesystem or file storage; test: after loading, no new SIGINT, SIGTERM or `uncaughtExceptionMonitor` listener, and no `%APPDATA%\matter`.
2. **React to switch changes only:** the only code a Matter message runs in the portal publishes `echo.switched`; no `ctx.call`, no other effect. Review, and a test that a controller's label write changes no hub label.
3. **Root endpoint only:** no HTTP, WebSocket or MQTT behavior on the node, and no TCP transport; test: the bridge's process listens on no TCP port.
4. **Owner-opened window:** no window on start, "Pair" opens one for 15 minutes, closing on success or after 20 failures; test with a fake clock that the window closes at 15 minutes and is closed after a restart of an unpaired bridge.
5. **Bound the switch rate:** at most one `echo.switched` per switch per second (later changes within the second collapse into the last state); test.
6. **Show the controllers:** the hub's pairing view lists the paired controllers (fabric label and vendor id only) and the portal's state has their count.
7. **Scrubber per name:** core's scrubber keeps one value per secret name (`set` replaces, `delete` drops), and the adapter coalesces writes to at most one a second plus one on stop; test: 100 writes of a changing secret leave the scrubber's size where one write left it.
8. **Logs:** the quiet commissioning server, and matter.js's text never in core's log (facility, level and count only); test: a run that pairs and toggles leaves no passcode, manual code, QR payload or fabric id in the captured log, at any level.
9. **Codes stay in the pairing view:** no event, alert, Telegram text, action result outside the owner's pairing view, `dailyLine`, `terms` or glance carries a code, fabric or address; test on the event schemas and the actions' outputs.
10. **Lifetime:** `service.stop()` is awaited before `db.close()` with a 2-second limit; test: after core's stop, no socket on 5540 or 5353 and the last state write is in the secrets table.
11. **IPv6 only:** `network.ipv4: false` and `mdns.ipv4: false`; test: no IPv4 socket on 5540 or 5353.

## Residual risks accepted

- matter.js parses network input inside core (question 1).
- A paired controller is a full Matter administrator of the bridge and can add another controller (question 3); the owner sees the list.
- The adverts show the hub's MAC-based host name and IPv6 addresses to the home network (question 6).
- The owner's vendor account and its cloud see the switch flips and the routine's text, which is why no text and no personal data travel through the bridge (ADR-0034 decision 3).
