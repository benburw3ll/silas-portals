# 0015. Alerts in core

- Status: Accepted
- Superseded in part by: [0066](0066-no-quiet-hours.md) (alerts have no quiet hours and no quiet mode, and the ceiling per hour exempts no alert)
- Date: 2026-11-04
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** v0.1 is retired, so core sends every alert, and the shadow-mode rule below no longer applies. The rest stands.
>
> **Since #209 (2026-11-06):** alerts keep the owner's quiet hours (each alert sends, holds or drops in them; only the newest held key of each alert waits, and at most three go when they end), a ceiling per hour across all alerts folds the rest into one silent summary (an alert set to send breaks it), and a send that surely did not land is retried once, until the alert expires. A held alert or a waiting retry that is resolved never goes. "A send that fails records nothing" below still holds: core retries once, and the next raise tries again too. `apps/core/README.md` ("Alerts", "Delivery") has the settings.

## Context

v0.1's hub sends every Telegram alert itself, with the shared bot token:

- Hue's "room has been on for N hours", with Turn off, Snooze and Keep buttons;
- Ring's doorbell, person and motion alerts, with a snapshot;
- "Ring server down" and "widget stopped running".

Each has its own code in `hub/bot.mjs`, and its own way of not repeating itself:

- an `alerted` flag per room until a button is pressed;
- `snoozeUntil` and `keep` after a press;
- a set of seen event ids;
- a down/up flag that alerts once per change.

The switches and numbers live in the Bot tab (`data\hub\bot.json` → `alerts`). Since the Telegram cutover (ADR-0011), core polls the bot, so presses of v0.1's alert buttons reach core first, which hands them back to v0.1.

Porting Hue (M5), Ring (M7) and the health checks (M8) each needs the same pieces: send a message, with or without a photo, with buttons; route a press back to the code that owns it; edit the message to say what happened; hold repeats back across restarts; and let the owner switch the alert off or tune it.

## Decision

- **Declaring:** a plugin declares its alerts: `definePlugin({ alerts: [defineAlert({ name, title, description, options?, defaultOn?, cooldownMs?, onButton })] })`, from `@widgetbutler/sdk`.
  - `name` is `<plugin>.<name>`. The registry refuses a name outside the plugin's prefix, and a name defined twice.
  - `options` is a zod object of numbers and switches, each with a default: the alert's settings, such as Hue's hours. `defineAlert` refuses anything else.
  - Core can declare alerts of its own, named `core.<name>` (M8's health alerts).
- **Raising:** `ctx.alerts.raise(alert, key, { text, buttons?, photo? })`.
  - The text is the light Markdown commands use; core turns it into Telegram HTML.
  - Each button is `{ text, id }`. Core sends it as `wa:<alert row id>:<button id>`, within Telegram's 64 bytes.
  - A photo (JPEG or PNG) is sent with the text as its caption.
  - It answers what happened: `sent`, or why not (`open`, `snoozed`, `muted`, `cooldown`, `off`, `shadow`, `no-telegram`, `failed`).
- **Holding repeats back:** core keeps one row per alert name and key in the `alerts` table, so this survives restarts.
  - While an alert is open (sent, no press, no resolve), raising it again sends nothing.
  - `ctx.alerts.resolve(alert, key, { text? })` ends it. With a text, core also sends that text, but only if an alert was open or held back ("the server is reachable again").
  - An alert's `cooldownMs` is the shortest gap between two messages for one key, even after a resolve.
  - A send that fails records nothing, so the next raise tries again.
  - Rows untouched for 30 days are dropped.
- **Buttons:** core answers the press, then calls the alert's `onButton({ key, button }, ctx)` with the plugin's context, under a time limit (30 s by default).
  - The answer's text replaces the message (its caption, for a photo), which drops the buttons, as v0.1 does.
  - The answer can snooze the key for some minutes, mute it until it's resolved, or resolve it. Those are v0.1's Snooze, Keep and Turn off.
  - A refusal (`ActionError`) or a failure is sent as a message of its own, so the buttons stay and the owner can try again.
  - A press on a row that no longer exists answers "That alert has expired."
- **Settings:** each alert has an on/off switch and its options, as `settings` rows (owner `alerts`), read on every use.
  - `GET /v1/alerts` and `PATCH /v1/alerts/<name>` (admins only), `cli alerts list|on|off|set`, and an Alerts card on the hub's Assistant page.
  - A stored option that no longer fits falls back to its default; a change that doesn't fit is refused.
- **Shadow mode:** a plugin in shadow mode (ADR-0012) sends no alerts, because v0.1 still sends them. Each alert moves at its plugin's cutover.
- **Sending:** through core's bot to its one chat. While core's Telegram is off or has no chat, `raise` answers `no-telegram`.
- **Logs** record the alert's name, what happened and timings, never the text or the key.

## Consequences

- **Easier:**
  - Each port brings its alerts with it, without its own send, dedupe or button code. Ring (M7) needs only its raises: doorbell, person and motion as three alerts keyed by event id, and "server down", resolved when the server comes back. M8's widget-down alert is a `core.` alert keyed by widget.
  - The owner switches and tunes every alert in one place.
- **Harder:**
  - Keys must be stable ids. A plugin that keys an alert by something that changes would alert again.
  - Ring's per-event rows stay open until they're pruned after 30 days. That's what keeps an event from alerting twice, and an event that old never comes back.
- **Watch:** raises and presses run one at a time. That's fine at a few alerts an hour; revisit if a plugin raises in bulk.

## Alternatives considered

- **Each plugin sends its own messages through a `ctx.telegram`.** Every plugin would rebuild dedupe, holds and button routing, and the owner would have no one place to switch alerts off.
- **Buttons as commands (`wb:/hue off 3`), as ADR-0014 does.** A command can't edit the message it came from or know which alert it answers, and a plain command would act even on a stale alert. Commands stay for things the owner asks for; alerts are things core tells them.
- **Keep v0.1 sending its alerts until M8.** Hue's alert reads the lights through v0.1's hub, which would keep the hub and its bridge code alive after Hue's cutover, and Ring's port would have nowhere to put its alerts.
