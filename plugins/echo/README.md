# Echo

The Echo portal (ADR-0034, #493): named switches the owner's voice will turn on and off through a Matter bridge on the home network. This part keeps the switches; the bridge (the portal's service) and the full widget come in the next parts of #493, and until then the bridge reports `stopped`. No AI runs in it.

The portal ships `devOnly`: it stays off until the owner switches it on for the home.

## What it keeps

- **`echo_switches`** (class `general`): id (`sw-` and eight random letters), label (1 to 40 characters), on, `created_at`, `updated_at`. At most 20. Labels never appear in a log or an event.

## Actions

- `echo.status` (widget only: no tool, `may: never`): `{ state, controllers, paired, switches }`.
- `echo.switches`: `{ choices: [{ id, label }], on }`, for automations' `choice` params.
- `echo.addSwitch { label }`, `echo.removeSwitch { switchId }`, `echo.setSwitch { switchId, on }`: writes, `may: ask`. `echo.setSwitch` sends no `echo.switched`.

## Events and automations

- `echo.switched { switchId, on, at }` (not retained): a paired controller turned a switch on or off (sent by the bridge, next part).
- `echo.updated { switches, controllers }` (retained): counts, for the widget.
- `echo.switchAlert` (ships off): when the chosen switch turns on, a fixed-text alert.
