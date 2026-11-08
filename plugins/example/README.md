# example

A fixture plugin that exercises every part of the plugin SDK. It is `devOnly`, so it loads only with `SILAS_DEV_PLUGINS=1` (dev runs and tests), never in the app.

- **Actions:**
  - `example.echo`: repeats text, refuses blank text with an `ActionError`, and emits `example.echoed`;
  - `example.convert`: kg ↔ lb;
  - `example.ask`: one short question to Claude Haiku, which spends real money within the caps.
- **Events:** two named events (ADR-0026): `example.echoed` (retained), `{ length, at }`, the echoed text's length and when; and `example.heartbeat` (not retained), `{ at }`.
- **Job:** `example.heartbeat`, every 10 minutes, not caught up after missed runs.
- **Telegram command** (ADR-0014): `/echo <text>` repeats the text with a "Ping" button, and the plain message "ping" is claimed from the assistant and answered "pong", without AI.
- **Glance views** (#388, `server/glance.ts`): one of each shape, `today` (line), `picture` (still, a 1 by 1 PNG once a test stores it), `week` (graph) and `next` (due), for core's tests.
- **Widget** (`ui/index.tsx`): sends an echo with `useAction` and shows the echoed event live with `useLatest`.
