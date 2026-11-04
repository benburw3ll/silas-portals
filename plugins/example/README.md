# example

A fixture plugin that exercises every part of the plugin SDK. It is `devOnly`, so it loads only with `WIDGETBUTLER_DEV_PLUGINS=1` (dev runs and tests), never in the app.

- **Actions:**
  - `example.echo`: repeats text, refuses blank text with an `ActionError`, and emits `example.echoed`;
  - `example.convert`: kg ↔ lb;
  - `example.ask`: one short question to Claude Haiku, which spends real money within the caps.
- **Events:** `example.echoed` (retained) and `example.heartbeat` (not retained).
- **Job:** `example.heartbeat`, every 10 minutes, not caught up after missed runs.
- **Telegram command** (ADR-0014): `/echo <text>` repeats the text with a "Ping" button, and the plain message "ping" is claimed from the assistant and answered "pong", without AI.
- **Widget** (`ui/index.tsx`): sends an echo with `useAction` and shows the echoed event live with `useLatest`.
