# Echo

A Matter bridge on the home network that an Echo (or any Matter controller) pairs with once, named switches the owner's voice turns on and off, and named sayings the hub makes the Echo speak (ADR-0034). Each change a controller makes is an event an automation can start from; nothing else of the hub is reachable from Matter. No AI runs in it.

Every condition of `docs/security/echo-bridge.md` holds (#539). The portal is `offByDefault`: off in every home, dev ones included, until the owner switches it on, and only that switch starts the bridge.

## What it listens on

- **UDP 5540** (Matter) and **UDP 5353** (mDNS), IPv6 only, on every adapter with an IPv6 address, while the portal is on and core runs. Nothing on IPv4 and nothing on TCP. A datagram on 5540 from a sender that is not this machine, link-local or inside one of the adapters' own prefixes is dropped.
- **The pairing window** opens only when the owner presses **Pair** in the widget: 15 minutes, closed by the hub's own timer, on success, or after 20 failed attempts. A bridge that starts, restarts or loses its last controller opens none by itself.
- At most 5 controllers. A new controller, or a pairing window a controller opened, sends the `echo.watch` alert (no code and no id in its text).
- Switching the portal off, or stopping core, stops the bridge: nothing listens afterwards.
- **One adapter** (ADR-0034 decision 9): the owner can pin the bridge to one network adapter with an IPv6 link-local address. mDNS then runs on that adapter only, the Matter socket binds its link-local address, and only that adapter's link and prefixes count as on-link. A pinned adapter that is gone keeps the bridge stopped (never every adapter instead) until it is back and the owner tries again, or picks another.

## What it keeps

- **`echo_switches`** (class `general`): id (`sw-` and eight random letters), label (1 to 40 characters), on, `created_at`, `updated_at`. At most 20. Labels never appear in a log or an event.
- **`echo_sayings`** (class `general`): id (`sy-` and eight random letters), label (1 to 40 characters), `last_said_at`, `created_at`. At most 20; none ships. Only a name: **the words the Echo speaks live only in the owner's routine on the Echo's side**, never in the hub, its logs or its events. Labels never appear in a log or an event.
- **`echo_settings`** (class `general`): one row (id 1), the pinned adapter's name or null for every adapter, `updated_at`. The name is never logged.
- **The secret `echo.matter-state`**: matter.js's commissioning state (fabrics, sessions, counters, the passcode), base64-wrapped JSON, written whole with one `ctx.secrets.set()` at most once a second and once on stop. A failed write keeps the last good one. It is encrypted in the database and sealed by every backup; matter.js gets no files.

## The widget

Before pairing, **Pair** opens the window, then the widget shows the QR code (drawn as SVG) and the manual code with one line of steps until it closes. Once paired: the switches with their toggles (`echo.setSwitch`), add and remove (it asks once more), the sayings, then the paired controllers (fabric label, and the maker when its vendor id is a known one) and **Forget pairing**, which first says the Echo will have to pair again. Always: **Network**, the adapter the bridge is pinned to or every adapter, with **Try again** while the pinned one is missing, and **Sayings**: add, remove, and **Say it now** per saying, which shows "Wait N s" while its 30 seconds run. Folded, it shows how many switches are on.

## Sayings

Each saying is a bridged contact sensor named by its label, closed at rest (Matter's contact sensor reads BooleanState `stateValue` true as closed). `echo.say` opens it, closes it 5 seconds later on the portal's own timer, and the owner's routine on the Echo's side ("when it opens", and "when it closes") speaks the owner's words. Once every 30 seconds per saying at most; the hold is kept in memory from `ctx.now()` and, over a restart, from `last_said_at`. A stop closes an open sensor at once, and a start sets every sensor closed before the node goes online. If the owner's check finds that a routine never runs on a contact sensor, ADR-0034's fallback (decision 11) swaps only the bridge's device for a saying (`Sensor`, `sayingState` and `sayingOpen` in `server/bridge.ts`) for a plug turned on and off; the actions stay. matter.js saves no contact sensor state, so a crash inside the 5 seconds leaves nothing open to restore. The routine recipe is in `docs/testing/echo-checklist.md`.

## Actions

- `echo.status` (widget only: no tool, `may: never`): `{ state, pairing?, controllers, paired, switches, cause?, network }`; `pairing` holds the manual code, the QR text (`MT:...`) and its 21 rows of modules (from matter.js's own encoder) only while the owner's window is open and no controller is paired; `cause` says why it is failing; `network` holds the adapters the owner can pin, the pin, and whether it is missing.
- `echo.switches`: `{ choices: [{ id, label }], on }`, for automations' `choice` params.
- `echo.addSwitch { label }`, `echo.removeSwitch { switchId }`, `echo.setSwitch { switchId, on }`: writes, `may: ask`. `echo.setSwitch` sets the bridged plug so the controller's app shows it, and sends no `echo.switched`.
- `echo.sayings`: `{ choices: [{ id, label }], wait }`, for automations' `choice` params; `wait` is the seconds until each saying can be said again.
- `echo.addSaying { label }`, `echo.removeSaying { sayingId }`: writes, `may: ask`.
- `echo.say { sayingId }`: a write that ships `may: ask`, so an automation or a nudge runs it only once the owner sets it to auto. Answers `{ said: true }`, or `{ said: false, retryInSeconds }` inside the 30 seconds (nothing flips); an unknown saying is `not_found`, a bridge that isn't paired or not running is `not_set_up` with the step, and one that failed to start is `bridge_failing` with its cause.
- `echo.pair`, `echo.forgetPairing` and `echo.setAdapter { adapter }` (the owner's buttons: no tool, not automatable, `may: never`). `echo.setAdapter` saves the pick (an adapter from `network.adapters`, or null for every adapter), then restarts the bridge; restarts run one at a time.

## Events and automations

- `echo.switched { switchId, on, at }` (not retained): a paired controller turned a switch on or off; at most one a second per switch, the last state winning.
- `echo.said { sayingId, at }` (not retained): the hub flipped a saying; its id and time only.
- `echo.updated { switches, controllers }` (retained): counts, for the widget.
- No automation ships (#1495): the switch alert that once shipped off was removed, as nobody had switched it on. The owner asks Silas for one on `echo.switched`, the switch picked from `echo.switches`; a home that stored it keeps it, off and marked gone.

## Forgetting a pairing

**Forget pairing** in the widget (it asks first) stops the bridge, deletes `echo.matter-state` (every controller, session and the passcode) and starts it again uncommissioned with a new passcode; press **Pair** to pair again. Remove the bridge's devices in the Echo's app too, or it keeps them as unresponsive. The owner's checks are in `docs/testing/echo-checklist.md`.
