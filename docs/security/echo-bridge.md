# Security review: the Echo bridge on the home network

- Date: 2026-11-16
- Scope: the first listener of the hub that is not on loopback, the Echo portal's Matter bridge (ADR-0034, #492). It reviews the design and the spike on [`spike/492-matter-bridge`](https://github.com/benburw3ll/silas-portals/tree/spike/492-matter-bridge); the portal itself (#493) and sayings (#494) are built against it.
- Method: matter.js 0.18.0's sources, core's code at `0951d8a`, the spike's test run on the hub machine (its report is quoted in ADR-0034, "The spike"), and a second, adversarial pass over the draft, whose findings are folded in below. Line numbers in `@matter/*` files are in their published `dist/esm` code.
- **Result: passed with conditions.** The design leaves no path from the network to core's API, data, secrets or other portals. The conditions under "What #493 must do" are what keep it that way; the portal stayed `devOnly` until each one was in the code with a test, and is `offByDefault` since #539.

## What is exposed

| Listener | Address                    | When                                             | What answers                                              |
| -------- | -------------------------- | ------------------------------------------------ | --------------------------------------------------------- |
| UDP 5540 | `[::]`, every IPv6 address | While the owner's switch is on and core runs     | Matter (PASE to pair, then CASE), encrypted per session   |
| UDP 5353 | `[::]`, every IPv6 adapter | Same                                             | mDNS: the bridge's adverts, and answers to Matter queries |
| (IPv4)   | none                       | Never: `network.ipv4: false`, `mdns.ipv4: false` |                                                           |
| (TCP)    | none                       | Never: matter.js's TCP transport is off          |                                                           |

"Every IPv6 address" means every adapter's, VPNs and virtual switches included, and global and ULA addresses as well as link-local ones: the socket accepts any sender (`@matter/general` `net/udp/UdpTransport.js:33`). The mDNS socket drops off-link senders (`@matter/general` `net/udp/UdpMulticastServer.js:157`); the Matter socket does not, so the portal does (condition 13). Core's HTTP API stays on `127.0.0.1` (`apps/core/src/core.ts:636`), and its Host check stays loopback-only (`apps/core/src/http/middleware/host-origin.ts:16`). The spike shows the process holding UDP `[::]:5540` and `[::]:5353` and no TCP port while the bridge runs.

## Who might attack

- **A device on the home network that is not paired:** a guest's phone, a compromised smart plug, a visitor on the Wi-Fi, or a peer on a VPN the hub is on.
- **A paired controller:** the Echo, and through it whoever controls the owner's account with its vendor (shared households, a compromised account, the vendor's cloud).
- **Someone who can read the hub's logs, the shell's log, events, Telegram chat or the repository.**
- Not in scope: code already running on the hub as the owner, which can read the data home today.

## The questions

### 1. Is there a path from a Matter message to core's HTTP API, the database, secrets or another portal's actions?

No, by construction, and the conditions keep it so.

- **The HTTP API.** matter.js speaks Matter over UDP and never calls core's HTTP API: it has no token and the portal gives it none. Core's API keeps its loopback bind and Host check.
- **What a Matter message can cause in core.** The bridge's endpoints are matter.js behaviors. The portal reacts to one thing only: an on/off change on a switch's endpoint, which publishes `echo.switched { switchId, on, at }` with `ctx.emit`, and a plugin can emit only its own events (`apps/core/src/plugins/host.ts:353`, ADR-0026). Labels or other attributes a controller writes inside Matter change nothing in the hub (ADR-0034 decision 2).
- **The chain a Matter message runs in.** A context built outside a call runs in an owner chain today (`freshCause(call?.via ?? 'command')`, `host.ts:313`; `OWNER_CHAINS`, `:94`), in which an `ask` write may run. The service's context carries a job's cause instead (ADR-0034 decision 5, condition 2), so a Matter message can never stand in for the owner's click.
- **Other portals.** `echo.switched` reaches another portal's action only through an automation the owner made and switched on, under ADR-0026's rules: `may`, a write needs the owner's chain or `auto`, depth 5, the audit row. The portal's code never calls `ctx.call` in response to a Matter message (condition 2). A voice command is not authentication: anyone the Echo hears, and anyone with the owner's vendor account, can flip a switch, so an automation on `echo.switched` should not run `auto` writes the owner would not let a visitor run.
- **The database and secrets.** matter.js gets one thing of core's: the storage adapter, which reads and writes the single secret `echo.matter-state` through the portal's `ctx.secrets`, scoped to `echo.` (`apps/core/src/plugins/secrets.ts`). It gets no `ctx.db`, no other secret and no filesystem (`config.installFilesystem = false`, the spike's `matter-env.ts`).
- **matter.js's own remote interfaces.** matter.js has optional HTTP, WebSocket and MQTT behaviors (`@matter/node` `behavior/system/http`, `websocket`, `mqtt`). The bridge's node is `ServerNode.RootEndpoint` with the portal's commissioning server and none of them (condition 3); the spike shows no TCP listener.
- **Residual risk:** matter.js parses network input inside core's process. It is JavaScript (no native parser), so a bug there is a crash or a stall of core rather than code execution. A crash takes the whole hub down until the shell restarts core, and the shell waits longer after each crash in a row (`apps/desktop/src-tauri/src/core_proc.rs:34`), so a sender who can crash it on demand keeps the hub down. ADR-0034 keeps "the bridge in its own process" as the answer if a matter.js fault ever crashes core.

### 2. What can an unpaired device on the network do, and can the pairing window stay open with nobody there?

- **Always, while the portal is on:** see the operational advert of a paired bridge (`_matter._tcp`, see question 6) and send UDP to 5540. Without a session, Matter answers nothing but the secure-channel handshakes, and CASE needs a certificate from a fabric the bridge already trusts.
- **Only while a pairing window is open:** see the commissionable advert (`_matterc._udp`) and try PASE with a guess of the passcode. The passcode is random (27 bits, matter.js's generator, never the well-known test value), PASE is SPAKE2+ with at least 1000 PBKDF iterations, and the window closes after 20 failed attempts (`@matter/protocol` `session/pase/PaseServer.js:24`, `:80`). The same limit lets a device on the network close the owner's window on purpose by failing 20 times; the owner presses "Pair" again.
- **The window with nobody there.** matter.js opens a window by itself whenever an uncommissioned node starts, and again when its last controller leaves (it resets the node), for up to 48 hours (`@matter/protocol` `protocol/DeviceCommissioner.js:239`; the spike's first start shows `pairing window=BasicWindowOpen`). A paired bridge opens none on restart (the spike: `pairing window=WindowNotOpen`). The portal changes both cases: the window opens only when the owner presses "Pair" in the hub, for 15 minutes, and closes on success, at the end, or after 20 failures (condition 4). A hub that restarts, a portal switched on, or a controller that leaves never invites a pairing by itself.

### 3. What can a paired controller do?

Inside Matter, a paired controller is an administrator of the bridge, as with any Matter device (matter.js gives the commissioner's subject an `Administer` entry over the whole node, `@matter/node` `behaviors/access-control/AccessControlServer.js:79`). It can:

- switch the owner's switches (the plug-in units), which is what they are for;
- read every attribute, the contact sensors' states included;
- rename a bridged node inside Matter, which changes nothing in the hub;
- open a pairing window of its own and let another controller pair (Matter's multi-admin), or remove a fabric.

Outside Matter it can do one thing: cause `echo.switched` events, at most as fast as condition 5 allows. It cannot read the hub's data, the switch and saying labels the owner keeps in the portal's table, or anything of another portal. Because a controller can add another one, the bridge accepts at most 5 controllers (matter.js's default is 254, `@matter/node` `behaviors/operational-credentials/OperationalCredentialsServer.js:60`), the hub lists them, and core alerts the owner when a new one pairs or a window opens that the hub did not open (condition 6).

### 4. The commissioning state: where is it kept, can a failed write corrupt it, do backups seal it?

- **Where:** one secret, `echo.matter-state`, through the storage adapter (ADR-0034 decision 6). The spike's snapshot holds matter.js's contexts `sessions`, `fabrics`, `root.operationalCredentials`, `root.accessControl`, `events`, the node's attributes and the passcode, about 6 KB. matter.js has no filesystem and no file driver, so `%APPDATA%\matter` is never created (checked after the spike) and nothing of it lands in the data home.
- **A failed write:** each change writes the whole snapshot with one `SecretStore.set()`, one upsert of one row (`apps/core/src/secrets/store.ts:67`). The spike injected a failure: right after it the stored value was the last good snapshot and still parsed, and the retry then stored the new one (`injected one failed ctx.secrets write ... unchanged=true, parses=true`). A crash between writes loses at most the changes since the last write; matter.js's counters are designed for that.
- **Backups:** the `secrets` table is in the database, which every backup copies and encrypts (ADR-0021). A restored backup restores the pairing as of that backup, including a controller the owner has removed since; the hub lists the controllers after a restore so the owner can see it (condition 6).
- **Found: the scrubber.** `SecretStore.set()` adds each value, and each string of 8 characters or more inside a JSON value, to the log scrubber, which never drops one (`store.ts:69`, and on `get` and at open, `:54`, `:44`; `apps/core/src/secrets/scrubber.ts:11`). The spike counted 22 writes to pair and one more per switch toggle, so the scrubber would grow by about 6 KB per toggle for as long as core runs and scan every log line against all of it; and every label inside the JSON, such as a name a controller writes, would mask that text in every log line. Condition 7 fixes both before the portal ships: the snapshot is base64-wrapped (one opaque entry), and the scrubber replaces this one secret's previous value instead of adding it, while rotated tokens elsewhere stay masked.

### 5. The pairing code and fabric data: logs, events, Telegram, committed files

- **matter.js logs the codes by default:** an uncommissioned node logs the passcode, the discriminator, the manual pairing code and the QR at "notice" (`@matter/node` `behavior/system/commissioning/CommissioningServer.js:249`). The spike's control run shows it (`the passcode is in its log: 1 in Commissioning/notice`). The portal's commissioning server overrides that method (the spike's `QuietCommissioningServer`); with it, the spike's scan of all 650 log lines at every level found the manual code 0 times and the QR payload 0 times. The passcode appeared once, in the controller's own debug log (`ControllerCommissioner/debug`), and fabric ids at debug and info (`Fabric`, `ControllerCommissioner`). The hub runs no controller, but matter.js's text can still hold peer addresses and fabric ids.
- **Two ways out of the process.** matter.js's default destination writes warnings and errors with `console.warn` and `console.error` (`@matter/general` `log/Console.js:23`), so to core's stderr, which the shell reads into its own log and nothing scrubs (`apps/desktop/src-tauri/src/core_proc.rs:229`). The portal replaces that destination in `matter-env.ts`, before anything logs, and nothing of matter.js's text reaches core's log or stderr: only facility, level and a count, at most one line a minute per facility (condition 8).
- **Events:** `echo.switched` carries a switch id, a boolean and a time. No event carries a code, a fabric or an address (condition 9).
- **Telegram and the assistant:** the codes are shown in the hub's pairing view and the portal's widget only. An action is one of Silas's tools unless it says otherwise (`tool: def.tool ?? true`, `packages/sdk/src/action.ts:57`), so the action that returns them is `tool: false` and `may: never`. They are never in an alert, a Telegram message, `dailyLine`, `terms` or a glance (condition 9).
- **Committed files:** the spike prints no code; its report counts where they appear, and the ADR quotes it with the discriminator as `<redacted>`. Tests make passcodes at run time and use invented names (`Zorbulon`, `Example Bridge`).

### 6. Which adapters advertise, and what does the advert publish?

- **Adapters.** The bridge binds `[::]:5540` and matter.js's mDNS socket binds `[::]:5353`, joining the multicast group on every adapter that has an IPv6 link-local address (`@matter/nodejs` `net/NodeJsNetwork.js:129`). On Windows that can include virtual adapters (Hyper-V, WSL, a VPN). The loopback adapter cannot carry mDNS at all (no `fe80::` address), which is why the bridge cannot be loopback-only. The portal shows the advertising adapters and can pin the bridge to one by name, mDNS and the 5540 socket both (ADR-0034 decision 9).
- **While a window is open** (`_matterc._udp`, `@matter/protocol` `advertisement/mdns/CommissionableMdnsAdvertisement.js:55`): a random instance name; `D` (the 12-bit discriminator, which is in the QR too), `CM`, `VP` (vendor and product id), `DT` (14, an aggregator), `DN` (the device name), `PH`, and the session timing values. The spike saw `deviceName="Example Bridge" vendorId=65521 productId=32768 deviceType=14 commissioningMode=1 pairingHint=33`.
- **Always, once paired** (`_matter._tcp`): an instance named from the fabric's compressed id and the bridge's node id, as Matter requires, and the timing values.
- **In both:** a host name made from the adapter's MAC address (`@matter/protocol` `mdns/MdnsServer.js:464`) and the adapter's IPv6 addresses.
- **Decided:** `DN` is a fixed product text, never the owner's name or a room; the switch and saying labels are never advertised (they are bridged nodes' labels inside Matter, readable only by a paired controller). The MAC-based host name and the addresses are visible to the home network, as for any Matter device on it; accepted.

### 7. "Forget pairing"

An owner action in the hub with a confirmation. It stops the bridge, deletes `echo.matter-state` (every fabric, the sessions and the passcode go with it), and starts the bridge again uncommissioned, with a new passcode and no window until the owner presses "Pair". The Echo's side keeps a dead device until the owner removes it in the companion app (the checklist says so). The spike's control run shows an empty state starts uncommissioned (`a bridge on an empty ctx.secrets map starts commissioned=false`).

### 8. Logs

The portal's own lines hold switch and saying ids, counts, durations and the window's state. Never the passcode, a pairing code, a fabric or node id, a controller's address, or a label (condition 8). matter.js's lines are reduced to facility, level and a count (ADR-0034 decision 7).

### 9. The bridge while the portal is off, in dev and CI, or after core stops

- **Off:** core loads only the portals that are on, and a switch change restarts core (`apps/core/src/plugins/switches.ts:157`), so an off portal's bridge never runs. Core imports every portal's code up front (`apps/core/src/plugins/plugins.gen.ts`), so the portal loads matter.js only inside `service.start`, with a dynamic `import()`: an off portal never loads it (condition 1).
- **Dev and CI:** a `devOnly` portal nobody switched is on whenever `SILAS_DEV_PLUGINS` is set (`switches.ts`, `onByDefault`); since #539 the Echo is `offByDefault` instead, off in dev homes too until switched on. The dev scripts set it (`scripts/dev.ts:47`, `scripts/desktop.ts:95`), and so does the e2e test (`apps/ui/e2e/smoke.spec.ts:29`), which CI runs on self-hosted runners on the hub PC. The bridge therefore starts only when the home's own switch for `echo` is on, never from that default, and tests bind an ephemeral port (condition 12).
- **Core stops:** the new `service` hook's `stop()` is awaited before `db.close()` (ADR-0034 decision 5). It closes the node and then matter.js's mDNS service, which belongs to the process, not the node. The spike shows both sockets gone once the nodes close (`after both nodes closed: 0 UDP socket(s) ... on 5540 or 5353`).
- **Core crashes or is killed:** the process ends and Windows closes its sockets. No other process of the hub runs matter.js.
- **Signals:** by default matter.js would trap SIGINT, SIGTERM and SIGABRT and set `process.exitCode` (`@matter/nodejs` `environment/ProcessManager.js:16`, `:65`, `:87`), next to core's own handlers (`apps/core/src/main.ts:29`). With the spike's configuration none appears, after loading or with the bridge running (`process handlers with the bridge running: SIGINT=0 SIGTERM=0 SIGABRT=0 uncaughtExceptionMonitor=0`).

### 10. The Windows Firewall prompt

The first time the bridge binds on the home network, Windows may ask whether the app may communicate on networks. The owner allows **private networks only**, never public. Nothing in the app clicks it, changes a firewall rule or asks for admin rights. Without it, the Echo finds nothing; loopback still works, so the hub's own views stay correct. `docs/testing/echo-checklist.md` has the step.

## What #493 must do

The portal stayed `devOnly` until each of these was in the code with a test (or, where it says so, a check); since #539 all are:

1. **Configure matter.js before it loads, and load it late:** `matter-env.ts` turns off argv, environment, config file, signal traps, exit codes, filesystem and file storage, gives matter.js a root folder that is never created, and replaces its console destination; `service.start` loads `@matter/main` with a dynamic `import()`. Tests: with the portal off, no `@matter/*` module is loaded; with the bridge running, no new SIGINT, SIGTERM, SIGABRT or `uncaughtExceptionMonitor` listener, and no `%APPDATA%\matter`.
2. **React to switch changes only, in a job's chain:** the only code a Matter message runs in the portal publishes `echo.switched`; no `ctx.call`, no other effect, and the service's context carries `freshCause('job')`. Tests: a controller's label write changes no hub label; an `ask` write through the service's context answers `needs_ok`.
3. **Root endpoint only:** no HTTP, WebSocket or MQTT behavior on the node, and no TCP transport. Test: the bridge's process listens on no TCP port.
4. **Owner-opened window:** no window on start or after the last controller leaves; "Pair" opens one for 15 minutes, with a hub timer that ends any window still open, closing on success or after 20 failures. Tests with a fake clock: the window closes at 15 minutes; it is closed after a restart of an unpaired bridge, after the last fabric is removed, and after "Forget pairing".
5. **Bound the switch rate:** at most one `echo.switched` per switch per second (later changes within the second collapse into the last state). Test.
6. **Watch the controllers:** at most 5 fabrics (`supportedFabrics`); the hub's pairing view lists the paired controllers (fabric label and vendor id only), also after a backup is restored; core alerts the owner, with no code or id in the text, when a new one pairs or a window opens that the hub did not open. Tests for the limit and the alert.
7. **The scrubber:** the adapter stores the snapshot base64-wrapped, core's scrubber replaces rather than adds this secret's previous value (a per-secret option, so rotated tokens elsewhere stay masked), and the adapter coalesces writes to at most one a second plus one on stop. Test: 100 writes of a changing state leave the scrubber's size where one write left it, and a label inside the state is not masked in a log line. **Met (#539):** `ctx.secrets.set(name, value, { replace: true })` keeps the scrubber's values per secret name and forgets the old ones only after the write commits, while a value another secret or a token still has stays masked; `apps/core/test/secrets.test.ts` ("a replace write"), and `plugins/echo/test/storage.test.ts` for the adapter's replace.
8. **Logs and stderr:** the quiet commissioning server; matter.js's text never in core's log or on stderr (facility, level and count only, at most one line a minute per facility). Test: a run that pairs and toggles leaves no passcode, manual code, QR payload or fabric id in the captured log or the captured stderr, at any level.
9. **Codes stay in the pairing view:** the action that returns them is `tool: false` and `may: never`; no event, alert, Telegram text, other action result, `dailyLine`, `terms` or glance carries a code, fabric or address. Tests on the event schemas and the actions' outputs.
10. **Lifetime:** `service.stop()` is awaited before `db.close()` with a 2-second limit. Test: after core's stop, no socket on 5540 or 5353 and the last state write is in the secrets table.
11. **IPv6 only:** `network.ipv4: false` and `mdns.ipv4: false`. Test: no IPv4 socket on 5540 or 5353.
12. **Only the owner's switch binds the network:** the service starts only when the home's switch for `echo` is on, not from `SILAS_DEV_PLUGINS`; tests bind an ephemeral port; a failed bind marks the portal failing with the cause and leaves core running. Tests for each.
13. **On-link senders only:** the portal drops 5540 datagrams whose source is not on-link for an advertising adapter (link-local, or one of the adapter's own prefixes), and pinning an adapter binds 5540 to it too. Test with a fake network. **Met (#539):** the owner pins one adapter in the portal (`echo.setAdapter`, owner-only); mDNS then runs on that adapter, the 5540 socket binds its link-local address, the advert publishes that address alone, and on-link means that adapter's prefixes; a pinned adapter that is gone keeps the bridge stopped; `plugins/echo/test/pin.test.ts`.

## Residual risks accepted

- matter.js parses network input inside core, and a crash it can be made to have keeps the hub down while the shell's restart delay grows (question 1).
- A paired controller is a full Matter administrator of the bridge and can add another controller (question 3); the owner sees the list and gets an alert.
- Anyone the Echo hears can flip a switch (question 1).
- The adverts show the hub's MAC-based host name and IPv6 addresses to the home network (question 6).
- The owner's vendor account and its cloud see the switch flips and the routine's text, which is why no text and no personal data travel through the bridge (ADR-0034 decision 3).
