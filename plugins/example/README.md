# example

A fixture plugin that exercises every part of the plugin SDK. It is `devOnly`, so it is off in a home until switched on there, and on while `SILAS_DEV_PLUGINS=1` is set (dev runs and tests) unless switched off there.

- **Actions:**
  - `example.echo`: repeats text, refuses blank text with an `ActionError`, and emits `example.echoed`;
  - `example.convert`: kg ↔ lb;
  - `example.ask`: one short question to Claude Haiku, which spends real money within the caps;
  - `example.addNote` and `example.notes`: save a short note in its table and list them, for testing plugin storage;
  - `example.nudge`: raises the alert `example.reminder` for a key, or resolves it with `done`;
  - `example.fakeCue`, `example.fakeLock` and `example.fakeUnlock`: stand-ins for a lights portal that record a call and change nothing, for core's nudge tests.
- **Events:** two named events (ADR-0026): `example.echoed` (retained), `{ length, at }`, the echoed text's length and when; and `example.heartbeat` (not retained), `{ at }`.
- **Job:** `example.heartbeat`, every 10 minutes, not caught up after missed runs.
- **Telegram command** (ADR-0014): `/echo <text>` repeats the text with a "Ping" button, and the plain message "ping" is claimed from the assistant and answered "pong", without AI.
- **Glance views** (#388, `server/glance.ts`): one of each shape but `rings`: `today` (line), `picture` (still, a 1 by 1 PNG once a test stores it), `week` (graph), `next` (due) and `tally` (card, ADR-0032: no payload, the widget's own `cards.tally` draws it), for core's tests.
- **Widget** (`ui/index.tsx`): sends an echo with `useAction` and shows the echoed event live with `useLatest`.
