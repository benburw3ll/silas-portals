# Echo

A Matter bridge on the home network that an Echo (or any Matter controller) pairs with once, and named switches the owner's voice turns on and off (ADR-0034). Each change a controller makes is an event an automation can start from; nothing else of the hub is reachable from Matter. No AI runs in it.

The portal ships `devOnly`: it stays off until the owner switches it on for the home, and only that switch starts the bridge (never a dev default), until every condition of `docs/security/echo-bridge.md` holds.

## What it listens on

- **UDP 5540** (Matter) and **UDP 5353** (mDNS), IPv6 only, on every adapter with an IPv6 address, while the portal is on and core runs. Nothing on IPv4 and nothing on TCP. A datagram on 5540 from a sender that is not this machine, link-local or inside one of the adapters' own prefixes is dropped.
- **The pairing window** opens only when the owner presses **Pair** in the widget: 15 minutes, closed by the hub's own timer, on success, or after 20 failed attempts. A bridge that starts, restarts or loses its last controller opens none by itself.
- At most 5 controllers. A new controller, or a pairing window a controller opened, sends the `echo.watch` alert (no code and no id in its text).
- Switching the portal off, or stopping core, stops the bridge: nothing listens afterwards.

## What it keeps

- **`echo_switches`** (class `general`): id (`sw-` and eight random letters), label (1 to 40 characters), on, `created_at`, `updated_at`. At most 20. Labels never appear in a log or an event.
- **The secret `echo.matter-state`**: matter.js's commissioning state (fabrics, sessions, counters, the passcode), base64-wrapped JSON, written whole with one `ctx.secrets.set()` at most once a second and once on stop. A failed write keeps the last good one. It is encrypted in the database and sealed by every backup; matter.js gets no files.

## Actions

- `echo.status` (widget only: no tool, `may: never`): `{ state, pairing?, controllers, paired, switches }`; `pairing` holds the manual code and the QR text (`MT:...`) only while the owner's window is open and no controller is paired.
- `echo.switches`: `{ choices: [{ id, label }], on }`, for automations' `choice` params.
- `echo.addSwitch { label }`, `echo.removeSwitch { switchId }`, `echo.setSwitch { switchId, on }`: writes, `may: ask`. `echo.setSwitch` sets the bridged plug so the controller's app shows it, and sends no `echo.switched`.
- `echo.pair` and `echo.forgetPairing` (the owner's buttons: no tool, not automatable, `may: never`).

## Events and automations

- `echo.switched { switchId, on, at }` (not retained): a paired controller turned a switch on or off; at most one a second per switch, the last state winning.
- `echo.updated { switches, controllers }` (retained): counts, for the widget.
- `echo.switchAlert` (ships off): when the chosen switch turns on, a fixed-text alert.

## Forgetting a pairing

**Forget pairing** in the widget (it asks first) stops the bridge, deletes `echo.matter-state` (every controller, session and the passcode) and starts it again uncommissioned with a new passcode; press **Pair** to pair again. Remove the bridge's devices in the Echo's app too, or it keeps them as unresponsive. The owner's checks are in `docs/testing/echo-checklist.md`.
