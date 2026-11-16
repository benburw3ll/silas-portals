# 0034. The Echo through a Matter bridge on the home network

- Status: Proposed (the security review in [`docs/security/echo-bridge.md`](../security/echo-bridge.md) passed on 2026-11-16 with conditions; the Echo portal, #493, moves this record to Accepted when it ships them)
- Date: 2026-11-16
- Deciders: Benny (owner: "let's also prioritize the Echo"), drafted by Claude from the spike below
- Records: #492, the first issue of O15 "The Echo joins the hub". Makes one exception to "Core stays on loopback" (`docs/ARCHITECTURE.md`, ADR-0005).

## Context

The owner has an Echo the hub cannot reach. In order of value, the owner wants it to (A) speak short reminders the hub triggers, (B) switch hub automations by voice ("turn on focus"), and later (C) carry free speech to Silas. The only official, local route is Matter: the hub exposes a bridge on the home network and the Echo pairs with it as a Matter controller.

What exists today:

- **Core is loopback only.** `listen()` serves the HTTP API with `hostname: '127.0.0.1'` (`apps/core/src/core.ts:636`), and `apps/core/src/http/middleware/host-origin.ts:16` accepts only a loopback Host. The one other listener, `LoopbackService` (`apps/core/src/plugins/loopback.ts`, ADR-0016), binds `127.0.0.1` and `::1` only, and only while one OAuth sign-in waits, on a port from the manifest's `callbackPorts` (`packages/sdk/src/manifest.ts:28`).
- **No long-lived service.** `PluginDef` (`packages/sdk/src/plugin.ts:17`) has actions, events, jobs, commands, alerts, listeners, automations, migrations, terms, a master, `status` and `glance`, and nothing a portal runs for as long as core runs. `PluginHost.stop()` (`apps/core/src/plugins/host.ts:671`) only aborts the host's signal, and a context built outside a call runs in an owner chain (`freshCause(call?.via ?? 'command')`, `host.ts:313`; `OWNER_CHAINS`, `:94`). Core's stop calls `plugins.stop()` (`core.ts:589`) and then `db.close()` (`core.ts:596`), inside the shell's 5 seconds.
- **An off portal's code does not run.** Core loads only the portals that are on, and `watchSwitches()` (`apps/core/src/plugins/switches.ts:157`) restarts core once the switches change. A `devOnly` portal nobody switched is on whenever `SILAS_DEV_PLUGINS` is set (`switches.ts:52`), which the dev scripts and the e2e test do (`scripts/dev.ts:47`, `apps/ui/e2e/smoke.spec.ts:29`), and CI runs on the hub PC.
- **Secrets.** `ctx.secrets` keeps a plugin's secrets encrypted in core's `secrets` table (`packages/sdk/src/secrets.ts`, ADR-0004, ADR-0016), which every backup seals (ADR-0021). `SecretStore.set()` writes one row with one upsert (`apps/core/src/secrets/store.ts:67`), and adds the value, and every string of 8 characters or more inside a JSON value, to the log scrubber, which never forgets one (`store.ts:69`, `apps/core/src/secrets/scrubber.ts:11`). ADR-0020 rule 8 keeps keys and tokens in that table only, never in a plugin's table.
- **Dependencies.** `pnpm-workspace.yaml` refuses versions younger than 3 days (`minimumReleaseAge: 4320`), and runs a dependency's install script only when `allowBuilds` lists it.
- **matter.js.** `@matter/main` 0.18.0 was published on 2026-10-20, Apache-2.0, with no install script; `@matter/nodejs` 0.18.0 declares `engines.node` `>=20.19.0 <21.0.0 || >=22.13.0`. Its ecosystem notes, for this controller: bridges are supported; the device must listen on port 5540 only; it needs an Endpoint 1 that is the device or an aggregator; bridged nodes are separate devices; a cluster the spec does not allow on an endpoint is ignored.
- **matter.js's Node defaults do not suit core** (read from the 0.18.0 sources, shown by the spike): it reads core's argv, every `MATTER_*` variable and `config.json` under its root folder, `%APPDATA%\matter` (`@matter/nodejs` `environment/NodeJsEnvironment.js:52`; it parses that file even when told not to use it, `:61`); it keeps its state as plain files under `%APPDATA%\matter` (`NodeJsEnvironment.js:167`, `:215`); it traps SIGINT, SIGTERM and SIGABRT and sets `process.exitCode` (`environment/ProcessManager.js:16`, `:65`, `:87`), where core's `main.ts:29` already handles SIGINT, SIGTERM and SIGBREAK; its warnings and errors go to `console.warn` and `console.error` (`@matter/general` `log/Console.js:23`), so to core's stderr, which the shell reads and nothing scrubs; and it logs the passcode, the manual pairing code and the QR at "notice" whenever an uncommissioned node starts (`@matter/node` `behavior/system/commissioning/CommissioningServer.js:249`). An uncommissioned node opens its own pairing window for 48 hours (`@matter/protocol` `protocol/DeviceCommissioner.js:235`).
- **Not confirmed by any vendor page:** that a routine on the Echo's side fires reliably on a bridged Matter contact sensor. A community report says contact sensors kept firing where momentary switches stopped, with the routine set on both Open and Closed, and about 30 seconds between state changes.

## Decision

1. **One route.** A new portal, `echo` (`plugins/echo`), exposes one Matter bridge with matter.js: an aggregator on endpoint 1, with bridged nodes under it. No cloud service of the hub's own, no vendor login in the hub, no unofficial or cookie-based interface, no Hue-bridge emulation. Any Matter controller can pair; specs say "the Echo" or "a Matter controller".

2. **Switches in (job B).** The owner makes named switches in the portal (a label and an id in the portal's table; nothing ships named). Each is a bridged on/off plug-in unit. A change from a controller publishes `echo.switched { switchId, on, at }` (not retained), which automations use as a trigger. `echo.setSwitch { switchId, on }` sets one from the hub, so the controller's app shows the truth. Labels the controller writes inside Matter never change the hub's labels.

3. **Sayings out (job A).** The owner makes named sayings (a label and an id). Each is a bridged contact sensor that the hub flips: `echo.say { sayingId }` opens it, then closes it 5 seconds later, at most once every 30 seconds per saying (a call inside the 30 seconds answers `{ said: false, retryInSeconds }`). The spoken text lives only in the owner's routine on the Echo's side, set on both Open and Closed, never in the hub. `echo.say` is `mutates: true` and ships `may: ask`.

4. **The one exception to loopback.** The bridge listens on the home network: UDP 5540 (Matter) and mDNS on UDP 5353, **IPv6 only** (`network.ipv4: false`, `mdns.ipv4: false`). The socket is bound to every IPv6 address of every adapter, VPNs included, unless the owner pins one adapter (decision 9), and the portal drops Matter datagrams from senders that are not on-link for an advertising adapter. Nothing else of core leaves loopback. What a device on the network can reach, unpaired and paired, is in the security review. The portal ships `devOnly` in #493, and becomes off by default like every portal that needs setup once #493 meets the review's conditions. Since #539 its manifest says `offByDefault: true` (no `devOnly`): off in every home, dev ones included, until the owner switches it on. Switching the portal off stops the bridge and closes its sockets.
   - **Only the owner's switch starts it.** The bridge starts only when the home's switch for `echo` is on, never because `SILAS_DEV_PLUGINS` turned a `devOnly` portal on, so dev runs and CI on the hub PC never bind the home network. Tests use an ephemeral port. A bind that fails (port taken, no IPv6) marks the portal failing with the cause; it never stops core.

5. **The bridge's lifetime is the portal's,** through a new SDK hook that #493 builds: `definePlugin({ service })`, where `service.start(ctx)` returns `{ stop() }`. Its `ctx` carries a job's cause (`freshCause('job')`), not an owner chain, so nothing a Matter message triggers can run an `ask` write (ADR-0026). The portal loads matter.js with a dynamic `import()` inside `start`, so an off portal never loads it, although core imports every portal's code. Core starts it after loading the portal (migrations run), never for an off portal, and on core's stop awaits `stop()` (at most 2 seconds) before `db.close()`, so the last state write lands. matter.js's mDNS service belongs to the process, not the node: `stop()` closes the node and then the mDNS service, and the spike shows nothing left on 5540 or 5353 after it.

6. **Commissioning state is key material** (fabric credentials, session resumption, counters and the passcode): matter.js keeps it through a storage adapter over `ctx.secrets`, as one value, `echo.matter-state`, never as files in the data home, and so sealed by every backup. The adapter is the spike's `SecretsStorageDriver`: every change writes the whole snapshot with one `ctx.secrets.set()`, in order; a write that fails leaves the last good row and is retried with the next change and on stop ("write the new state, then swap"). Two conditions come with it, because a switch toggle is a write (the spike: 22 writes to pair, 4 for 4 plug commands, about 6 KB each) and the scrubber keeps every value it was given:
   - the adapter stores the snapshot base64-wrapped, so the scrubber holds it as one opaque entry, not every label inside it; and core's scrubber replaces, rather than adds, the previous value of this one secret (a per-secret option of `ctx.secrets.set`, #493), so it does not grow with every toggle while rotated tokens elsewhere stay masked;
   - the adapter coalesces writes to at most one a second, plus one on stop.

   matter.js gets no filesystem and no file storage driver at all (decision 7), so nothing of it lands under `%APPDATA%\matter` or the data home.

7. **matter.js inside core is configured before it loads** (the spike's `matter-env.ts`, imported before `@matter/main`): no argv, no environment variables, no config file, no signal traps, no exit codes, no filesystem, no storage drivers but the portal's, and a root folder of its own that is never created, so the `config.json` it parses regardless is never there. Its logs never reach core's log or stderr as text: the same module replaces matter.js's console destination, before anything logs, with one that drops everything below "warn" and turns each warning or error into the portal's own line with the facility, the level and a count, at most one a minute per facility. Its text can hold peer addresses, fabric ids and, at debug, the passcode (the spike's log scan).

8. **Pairing.** matter.js makes a random passcode and discriminator on the first start (not the well-known test passcode), kept in the state. The hub and the portal's widget show the QR and the manual code while the bridge waits for its first controller, and the paired controllers after; nothing else shows, logs or sends them (the portal's `CommissioningServer` overrides the logging one, as the spike's `QuietCommissioningServer` does). The pairing window opens only when the owner presses "Pair" in the hub, for 15 minutes (the window's own timeout, and a hub timer that ends any window still open), and closes on success, at the end, or after 20 failed attempts (matter.js's limit); the bridge does not open one by itself on start or after its last controller leaves (matter.js would, for 48 hours). A paired controller can open a window of its own (Matter's multi-admin): the bridge accepts at most 5 controllers, the hub lists them, and core alerts the owner, with no code or id in the text, when a new one pairs or a window opens that the hub did not open. The action that returns the codes is `tool: false` and `may: never`, so Silas never sees them. "Forget pairing" is an owner action with a confirmation: it stops the bridge, deletes `echo.matter-state`, and starts it again uncommissioned with a new passcode.

9. **Adapters.** By default the bridge advertises on every adapter with an IPv6 link-local address. The portal shows which ones, and has one setting that pins the bridge to one adapter by name, for a hub with several (Wi-Fi and Ethernet, a VPN, a virtual switch): mDNS (`mdns.networkInterface`) and the 5540 socket both.

10. **The dependency:** `@matter/main` and `@matter/nodejs` pinned exactly in `plugins/echo/package.json`, with no `allowBuilds` entry. They are the portal's alone, so they stay out of the workspace catalog.

11. **The unconfirmed point and its fallback.** Job A rests on a routine on the Echo's side firing on a bridged contact sensor, which no vendor page confirms. If the owner's check (`docs/testing/echo-checklist.md`) fails, a saying becomes a bridged on/off plug-in unit that the hub turns on (and off again after 5 seconds), and the owner's routine runs on "turns on". The `echo.say` contract stays the same.

12. **Later, not here:** free speech to Silas needs a custom skill and a relay (#82).

No AI runs in any of this: switches and sayings are deterministic.

## The spike

Run on the hub machine on 2026-11-16, on [`spike/492-matter-bridge`](https://github.com/benburw3ll/silas-portals/tree/spike/492-matter-bridge) at `fe8cac1`: `plugins/echo/spike/` holds the bridge, the storage adapter, the configuration and one test, which runs the bridge and matter.js's own controller in one process (`pnpm --filter @silas/echo-spike spike`). The branch is never merged; #493 starts from it. `pair.ts` beside the test runs the same bridge on the home network for the owner's pairing check, with its state in memory. The test's report (`spike-output.txt`; the test never prints a code, it counts where they appear):

```text
Node v26.13.0 on win32 10.0.26300; @matter/main 0.18.0
process handlers after loading matter.js: SIGINT=0 SIGTERM=0 uncaughtExceptionMonitor=0
bridge started: root 0, aggregator 1, plug 2, contact sensor 3; commissioned=false; pairing window=BasicWindowOpen
process handlers with the bridge running: SIGINT=0 SIGTERM=0 SIGABRT=0 uncaughtExceptionMonitor=0
  netstat (running): UDP [::]:5353 *:* 35964
  netstat (running): UDP [::]:5540 *:* 35964
  TCP ports this process listens on (running): none
mDNS advert seen by the controller: deviceName="Example Bridge" vendorId=65521 productId=32768 deviceType=14 commissioningMode=1 pairingHint=33 discriminator=<redacted> addresses=[IPv6 link-local:5540]
commissioned over [::1]:5540 in 379 ms; bridge commissioned=true, fabrics on the bridge=1, peers on the controller=1
controller sent On: the bridge's plug is on after 0 ms (onOff$Changed: [true])
bridge flipped the contact sensor: controller saw open after 58 ms, closed after 126 ms
storage after pairing and the first exchanges: 22 ctx.secrets writes, snapshot 6217 chars
4 plug commands and 2 sensor flips cost 4 more ctx.secrets writes
injected one failed ctx.secrets write (seen=true): right after it the stored value was the last good snapshot (unchanged=true, parses=true); the retry then stored the new one (changed=true, failed writes=1)
driver totals before the restart: writes=28 failed=1 snapshot=6217 chars
bridge stopped; ctx.secrets keys: ["matter-state"]; the snapshot holds 14 matter.js storage contexts: sessions, root, root.basicInformation, root.generalDiagnostics, root.parts, events, root.generalCommissioning, root.operationalCredentials, root.accessControl, fabrics, root.subscriptions
bridge restarted from ctx.secrets: commissioned=true, fabrics=1, plug onOff=true, pairing window=WindowNotOpen
controller sent Off after the restart: the bridge saw it 13 ms later (wait 0 ms); commission() calls=1, peers on the controller=1
after both nodes closed: 0 UDP socket(s) of this process on 5540 or 5353
control: a bridge on an empty ctx.secrets map starts commissioned=false; with matter.js's default CommissioningServer the passcode is in its log: 1 in Commissioning/notice
after stop: 0 UDP socket(s) of this process on 5540 or 5353
matter.js log scan (650 lines at all levels, quiet bridge and the controller): passcode 1 in ControllerCommissioner/debug; manual code 0; QR payload 0; fabric id 2 in Fabric/debug, 1 in ControllerCommissioner/info, 1 in ControllerCommissioner/debug
```

```text
 Test Files  1 passed (1)
      Tests  1 passed (1)
   Duration  2.27s (tests 51%, import 46%, transform 2%)
```

What it proves, point by point:

- **Node 26 runs it.** Node 26.13.0 loads `@matter/main` 0.18.0 and starts the bridge (aggregator on endpoint 1, an on/off plug-in unit on 2, a contact sensor on 3) on UDP 5540. Nothing native is built, so Smart App Control has nothing to block. With `matter-env.ts`, no signal or `uncaughtExceptionMonitor` listener appears, before or after the node starts.
- **Commissioning, the plug and the sensor.** matter.js's controller commissions the bridge over `[::1]:5540` (PASE over loopback), sends On and the bridge sees it, and sees the sensor open and then close.
- **Restart without re-pairing.** The state, kept through the adapter over a `fakeContext()` secrets map, brings the bridge back commissioned with its fabric; the controller's next command reaches it 13 ms later with no second `commission()`. A failed write left the last good snapshot in place.
- **Nothing listens after stop.** While it runs, the process holds UDP `[::]:5540` and `[::]:5353` and no TCP port. Once the nodes close, no socket of the process is on 5540 or 5353 (netstat, in the test), and after the test `Get-NetUDPEndpoint -LocalPort 5540` finds no endpoint.
- **The repo's rules** (from the install's own output, not the test's). `pnpm install` adds 11 packages: the seven `@matter/*` 0.18.0 (2026-10-20) and four `@noble/*` crypto packages (2026-08-27), none with a `preinstall`, `install` or `postinstall` script, and nothing in `allowBuilds`. The guard is live: pinning the newest build (`@matter/main@0.18.1-alpha.0-20261115-f2ccf3e12`, a day old) is refused with `ERR_PNPM_NO_MATURE_MATCHING_VERSION`, "7 versions do not meet the minimumReleaseAge constraint", and leaves `package.json` and the lockfile unchanged:

```text
$ pnpm install
✓ Lockfile passes supply-chain policies (verified 7d ago)
Packages: +11
Done in 14.8s using pnpm v12.16.1

$ pnpm --filter @silas/echo-spike add @matter/main@0.18.1-alpha.0-20261115-f2ccf3e12
Error: ERR_PNPM_NO_MATURE_MATCHING_VERSION

  × adding a new package
  ╰─▶ 7 versions do not meet the minimumReleaseAge constraint:
        @matter/general@0.18.1-alpha.0-20261115-f2ccf3e12 was published at
      2026-11-15T06:35:40.338Z, within the minimumReleaseAge cutoff (2026-11-
      13T07:56:21.520Z)
        @matter/main@0.18.1-alpha.0-20261115-f2ccf3e12 was published at 2026-
      11-15T06:37:36.911Z, within the minimumReleaseAge cutoff (2026-11-
      13T07:56:21.520Z)
      …
```

What it found, which shaped the decisions above:

- **mDNS cannot run on the Windows loopback adapter** (matter.js needs an `fe80::` address for an adapter's IPv6 zone, `@matter/nodejs` `net/NodeJsNetwork.js:129`). The operational advert names the LAN adapter's addresses, so a bridge bound to `::1` alone is never reached after pairing: the test's first run timed out there. The bridge binds `[::]:5540`; pairing still went over loopback, and the rest of the traffic stayed inside the hub (to its own link-local address).
- **The advert names the device** (`DN`, here "Example Bridge") and publishes the hub's MAC address as its host name (`@matter/protocol` `mdns/MdnsServer.js:464`) with the adapter's IPv6 addresses: see the review.
- **The commissioning window** is open on the first start and closed after a restart of a paired bridge, as above; decision 8 stops matter.js opening one by itself.

## Security review

[`docs/security/echo-bridge.md`](../security/echo-bridge.md) answers the issue's questions and attacks the listener: no path from a Matter message to core's HTTP API, the database, secrets or another portal's actions; an unpaired device can only see the advert and try the passcode while the owner's window is open; the state is a sealed secret; codes and fabric data stay out of logs, stderr, events and Telegram; the bridge runs only while the owner's switch is on and core runs. An adversarial second pass found what the first draft missed, and decisions 4 to 9 now carry it: dev runs and CI on the hub PC would have bound the home network through `SILAS_DEV_PLUGINS`; a context built outside a call runs in an owner chain; the Matter socket accepts senders on every address, VPNs included; matter.js writes warnings to stderr, which nothing scrubs; it reopens a 48-hour window after its last controller leaves; and every label inside a JSON secret would mask that text in the logs. **Result: passed with conditions** (13 of them), which #493 meets before the portal leaves `devOnly`.

## Consequences

- The Echo, or any Matter controller, can switch hub automations and be told to speak, with no cloud service of the hub's own and no AI.
- **The hub has a listener on the home network** for the first time, narrow and owner-switched, and a dependency that speaks a network protocol: matter.js updates are security updates, taken through Dependabot and `minimumReleaseAge` like any other.
- **Harder:** a portal now has a long-lived service, so core's stop must wait for it; the scrubber must change before a secret can change often; matter.js's Node defaults must be switched off before it loads, in every process that loads it.
- **Pairing is owner-present:** the window opens only from the hub, so a hub that restarts never invites a pairing by itself.
- **To watch:** the owner's check of a routine on a contact sensor (the fallback in decision 11), the 30 seconds between flips, Windows Firewall prompts and IPv6 on the owner's adapter (`docs/testing/echo-checklist.md`), and the number of state writes once the portal runs for weeks.
- **A crash in matter.js is a crash of core:** a remote sender who finds one takes the whole hub down for as long as the shell's restart delay, which grows while core keeps failing (`apps/desktop/src-tauri/src/core_proc.rs:34`).
- **Revisit** if matter.js destabilises core (then the bridge moves to a child process), if a controller needs IPv4, or if the Echo stops firing routines on bridged sensors.

## Alternatives considered

- **A cloud skill (Smart Home skill with a hosted endpoint):** a public endpoint, account linking and a hosted service of the hub's own, for what Matter does locally. Free speech (C) still needs a skill, later, with #82's relay.
- **Cookie-based unofficial interfaces:** they use the owner's account session, risk the account, and break often.
- **Hue-bridge emulation:** hit-or-miss on current Echos, and another unofficial protocol on the network.
- **The Proactive Events API, the Routines Kit:** fixed schemas with no free text; the kit was withdrawn on 2026-05-13.
- **matter.js's own file storage:** plain files under `%APPDATA%\matter`, outside the database and its encrypted backups.
- **A sealed table of the portal's own** (the state encrypted under a key kept in `ctx.secrets`): fewer scrubber entries, but key material in a plugin's table against ADR-0020 rule 8, and a second key to keep. Fixing the scrubber is smaller and helps every portal.
- **The bridge in its own process:** a matter.js fault could not take core down, but a second lifetime, IPC for every event and action, and its own copy of the state to seal. Revisit if matter.js proves unstable inside core.
- **IPv4 as well:** a second socket and A records for nothing Matter needs; added only if the owner's controller needs it.
