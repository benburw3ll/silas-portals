# Echo

A Matter bridge on the home network that an Echo (or any Matter controller) pairs with once, and named switches the owner's voice turns on and off (ADR-0034). Each change a controller makes is an event an automation can start from; nothing else of the hub is reachable from Matter. No AI runs in it.

The portal ships `devOnly`: it stays off until the owner switches it on for the home, and only that switch starts the bridge (never a dev default), until every condition of `docs/security/echo-bridge.md` holds.

## What it listens on

- **UDP 5540** (Matter) and **UDP 5353** (mDNS), IPv6 only, on every adapter with an IPv6 address, while the portal is on and core runs. Nothing on IPv4 and nothing on TCP. A datagram on 5540 from a sender that is not this machine, link-local or inside one of the adapters' own prefixes is dropped.
- **The pairing window** opens only when the owner presses **Pair** in the widget: 15 minutes, closed by the hub's own timer, on success, or after 20 failed attempts. A bridge that starts, restarts or loses its last controller opens none by itself.
- At most 5 controllers. A new controller, or a pairing window a controller opened, sends the `echo.watch` alert (no code and no id in its text).
- Switching the portal off, or stopping core, stops the bridge: nothing listens afterwards.
- **One adapter** (ADR-0034 decision 9): the owner can pin the bridge to one network adapter with an IPv6 link-local address. mDNS then runs on that adapter only, the Matter socket binds its link-local address, and only that adapter's link and prefixes count as on-link. A pinned adapter that is gone keeps the bridge stopped (never every adapter instead) until it is back and the owner tries again, or picks another.

## What it keeps

- **`echo_switches`** (class `general`): id (`sw-` and eight random letters), label (1 to 40 characters), on, `created_at`, `updated_at`. At most 20. Labels never appear in a log or an event.
- **`echo_settings`** (class `general`): one row (id 1), the pinned adapter's name or null for every adapter, `updated_at`. The name is never logged.
- **The secret `echo.matter-state`**: matter.js's commissioning state (fabrics, sessions, counters, the passcode), base64-wrapped JSON, written whole with one `ctx.secrets.set()` at most once a second and once on stop. A failed write keeps the last good one. It is encrypted in the database and sealed by every backup; matter.js gets no files.

## The widget

Before pairing, **Pair** opens the window, then the widget shows the QR code (drawn as SVG) and the manual code with one line of steps until it closes. Once paired: the paired controllers (fabric label and vendor id), the switches with their toggles (`echo.setSwitch`), add and remove, and **Forget pairing**, which first says the Echo will have to pair again. Always: **Network**, the adapter the bridge is pinned to or every adapter, with **Try again** while the pinned one is missing. Folded, it shows how many switches are on.

## Actions

- `echo.status` (widget only: no tool, `may: never`): `{ state, pairing?, controllers, paired, switches, cause?, network }`; `pairing` holds the manual code, the QR text (`MT:...`) and its 21 rows of modules (from matter.js's own encoder) only while the owner's window is open and no controller is paired; `cause` says why it is failing; `network` holds the adapters the owner can pin, the pin, and whether it is missing.
- `echo.switches`: `{ choices: [{ id, label }], on }`, for automations' `choice` params.
- `echo.addSwitch { label }`, `echo.removeSwitch { switchId }`, `echo.setSwitch { switchId, on }`: writes, `may: ask`. `echo.setSwitch` sets the bridged plug so the controller's app shows it, and sends no `echo.switched`.
- `echo.pair`, `echo.forgetPairing` and `echo.setAdapter { adapter }` (the owner's buttons: no tool, not automatable, `may: never`). `echo.setAdapter` saves the pick (an adapter from `network.adapters`, or null for every adapter), then restarts the bridge; restarts run one at a time.

## Events and automations

- `echo.switched { switchId, on, at }` (not retained): a paired controller turned a switch on or off; at most one a second per switch, the last state winning.
- `echo.updated { switches, controllers }` (retained): counts, for the widget.
- `echo.switchAlert` (ships off): when the chosen switch turns on, a fixed-text alert.

## Forgetting a pairing

**Forget pairing** in the widget (it asks first) stops the bridge, deletes `echo.matter-state` (every controller, session and the passcode) and starts it again uncommissioned with a new passcode; press **Pair** to pair again. Remove the bridge's devices in the Echo's app too, or it keeps them as unresponsive. The owner's checks are in `docs/testing/echo-checklist.md`.
