# 0002. Migrate incrementally beside v0.1 (strangler)

- Status: Accepted
- Date: 2026-11-01
- Deciders: Benny

## Context

Benny uses v0.1 every day for meals and medications, weight, the journal, lights and the doorbell. A rewrite that leaves nothing working until it is finished, or that loses any history, is not acceptable. v0.1 is tagged `v0.1.0`.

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
