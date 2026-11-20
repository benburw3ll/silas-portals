# 0002. Migrate incrementally beside v0.1 (strangler)

- Status: Accepted; completed at M8 (2026-11-05)
- Date: 2026-11-01
- Deciders: Benny

> **Superseded by M8 (2026-11-05).** The migration this describes is finished. v0.1 is retired and deleted from the repo (the tag `v0.1-final` keeps it), the forward bridge and shadow mode are gone, and there is one system. This record stays as the history of how the migration ran.

## Context

The owner uses v0.1 every day for the daily portals: meals, weight, the journal, the lights and the doorbell. A rewrite that leaves nothing working until it is finished, or that loses any history, is not acceptable. v0.1 is tagged `v0.1.0`.

## Decision

- **Two systems run side by side:**
  - The legacy hub stays on :8766 with its PowerShell widgets.
  - The new shell and core run on a port of their own, which core writes to `<data home>\core.json`.
  - Both live in this repo: the new code in `apps/`, `packages/` and `plugins/`; the legacy code stays in `hub/`, `widgets/` and `shared/` until M8.
- **Legacy is frozen.** Changes there are limited to:
  - bug fixes;
  - security fixes;
  - migration switches, such as turning off the legacy Telegram poller.

  No new features or widgets go into legacy. Legacy changes are verified from the main checkout, because `shared/paths.*` hard-code its root.

- **Forward bridge:** core reads the legacy `GET /api/actions` and exposes each action as a `legacy.<name>` proxy. Porting a plugin replaces its proxies with native actions, so legacy code never has to be edited for the bridge.
- **One plugin at a time**, in this order: usage, weight, gratitude, hue, meal, whoop, physique, ring. The assistant and Telegram move to core in M3.
- **Each port** follows `docs/migration/cutover-template.md`:
  1. **Shadow mode:** the new plugin is read-only, fed by idempotent re-imports, with a parity report.
  2. **Cutover:** final import, then the legacy widget is stopped, and writes and the Documents export are switched on.
  3. **Rollback:** possible for 7 days.
- **Single-owner resources get hard cutovers:**
  - the Telegram `getUpdates` poller (only one poller can run);
  - the Ring and WHOOP refresh tokens (they rotate);
  - the Win+Shift+W hotkey. The new shell uses Ctrl+Alt+Shift+W until M8.

## Consequences

- Every step leaves a working desktop.
- Two tray icons exist during the migration.
- Exclusive resources must be listed and handed over deliberately; the cutover checklist enforces this.
- `docs/migration/status.md` is the single place that says which system owns what.

## Alternatives considered

- **A fresh repository:** a clean start, but two histories, and the old code isn't at hand for importers and parity checks.
- **A big-bang rewrite on a branch:** nothing usable until everything is done, and the riskiest cutover possible.
- **A reverse bridge,** where legacy tools call core: it would mean editing legacy code for every port, which breaks the freeze.

## Implementation notes (M1.8, 2026-11-02)

- **Token:** the bridge uses v0.1's existing `cli` token from `secrets\hub-tokens.json`, read on each call, so v0.1 needs no new caller. The token is masked in core's logs.
- **Listing:** the hub's list is read at start and every 5 minutes (the `core.legacyActions` job). While the hub is down, the last list is kept, so calls get a clear 503 instead of "unknown action".
- **Not bridged:** `bot_rules`, which v0.1 keeps to its own admin callers.
- **Access:** legacy actions need the `plugin:legacy` scope, which for now only admin tokens hold.
- **Checks:** each action's JSON Schema is converted to zod (`z.fromJSONSchema`), so input is checked before it is forwarded and the actions work as strict Claude tools.
- **Errors:** v0.1's `{ ok: false, error }` answers become 422 `legacy_error`.
- **Verified** against the running hub: 22 of its 23 actions bridged, and `legacy.get_status` through core returned exactly what the hub returns directly.
