# 0014. Plugins own Telegram commands

- Status: Accepted
- Date: 2026-11-04
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** v0.1 is retired: nothing is handed to its hub any more, and there is no shadow mode. Plugins own their commands as below.
>
> **Since ADR-0023 (2026-11-05):** the lifetime cap named under "Cost" is gone, and the caps are per-home settings. Free paths stay the rule: what needs no AI answers without it.
>
> **Since #211 (2026-11-06):** a command may also claim a photo, by its caption and under the same rules (exact matches, 2 seconds, a failing claim is no claim): `defineCommand({ ..., photo: { claim(photo, ctx), run(arg, photo, ctx) } })`. Core fetches the photo first and holds it in memory only; the command keeps it with `ctx.blobs` if it wants it. An unclaimed photo goes to Silas as an image.
>
> **Since #746 (2026-11-19):** a photo with no caption is an exact match too. Physique, the only photo portal, claims it as a check-in photo, because a progress photo is sent bare. A photo with words still goes to Silas unless a keyword claims it.
>
> **Since #686 (2026-11-19):** a photo claim may also decide by the portal's own open request, an ask it sent that is still open, still within 2 seconds and with no AI: while Physique's appearance check waits for its photo, any photo but one captioned "physique" is the answer.

## Context

Since the Telegram cutover (ADR-0011), core answers the bot.

- Plain messages go to the assistant, which calls Claude every time.
- Core answers its own commands (`/start`, `/help`, `/ask`, `/reset`, `/rules`).
- Everything else goes to v0.1's hub.

A plugin had no way to answer a message itself.

Two needs made that a gap:

- **Cost.** The AI caps include **$5 for all time**. A feature used many times a day through Telegram, such as a quick check-in, costs 1–3¢ per message through the assistant's tool loop. At that rate it would use up the cap in weeks, although its answer needs no AI at all.
- **Ports.** v0.1's commands (`/meal`, `/check`, `/endday`, `/hue`…) must move with their widgets, and `docs/ARCHITECTURE.md` already promised actions "as a Telegram command where useful".

## Decision

- **A plugin declares commands:** `definePlugin({ commands: [defineCommand({ command, description, run, claim? })] })`, from `@widgetbutler/sdk`.
  - `command` follows Telegram's rule: `[a-z][a-z0-9_]{0,31}`, without the slash.
  - It is unique across plugins, and never one of core's own (`start`, `help`, `ask`, `reset` and `rules`). The registry refuses a clash at startup.
  - A plugin may take a v0.1 command; that is how a port takes it over.
- **`run(arg, ctx)`** answers `/<command> <arg>` with the plugin's own context, so its database access and AI spend are the plugin's own. It runs under a time limit (30 seconds by default).
- **The reply** is `{ text, buttons? }`.
  - The text is the light Markdown the assistant uses; core escapes it and turns it into Telegram HTML.
  - Each button carries a command (`/quit had 3`), which core sends as `wb:` plus that command. That must fit Telegram's 64 bytes.
  - A press runs the command like a typed one.
- **`claim(text, ctx)`** may take a whole plain message away from the assistant. It returns the argument to run with, or `null`.
  - Claims are for exact matches only (a name or a keyword), never for sentences.
  - Core tries them before the assistant, in plugin order. The first claim wins.
  - A claim that fails, or takes more than 2 seconds, counts as no claim, so the message still reaches the assistant.
- **Shadow mode:** a plugin in shadow mode (ADR-0012) answers no commands; v0.1 keeps answering them until the cutover.
- **`/help`** lists the plugins' commands under "Widgets".
- **Logs** record the command's name and how it came (`text`, `slash`, `button` or `claim`), never the message, its argument or the reply.

## Consequences

- **Easier:**
  - Features used often from a phone cost no AI.
  - A port can take over its v0.1 commands and buttons in core.
- **Harder:**
  - Every plain message waits for the plugins' claims.
  - A plugin that claims too broadly would hide messages from the assistant.
  - Both are kept small by the "exact matches only" rule and the 2-second limit. Review each `claim` with that in mind.
- **Watch:** if many plugins claim keywords, two could want the same word. Then the first plugin wins silently; revisit with a check across plugins if that happens.

## Alternatives considered

- **Route check-ins through the assistant with a cheaper model.** It still costs every message, the tool loop's prompt is large, and the answer needs no AI.
- **A keyword list in the assistant's settings.** It keeps no plugin logic, so it can't build the reply, and it adds a second place to configure each plugin.
- **Commands as actions with a formatter.** Actions return JSON for widgets and Claude. A Telegram reply has its own wording and buttons, so a separate, small `run` is clearer than a formatter bolted onto every action.
