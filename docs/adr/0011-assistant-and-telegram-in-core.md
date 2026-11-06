# 0011. The assistant and Telegram in core

- Status: Accepted; chat memory per channel replaced by [0022](0022-silas-one-assistant-many-doors.md); default model changed by [0023](0023-ai-budget-and-routing.md); the poller's stop on a conflict, the one-at-a-time queue, the update kinds and what core keeps superseded by [0024](0024-telegram-door-holds.md)
- Date: 2026-11-03
- Deciders: Benny, drafted by Claude

> **Since M8 (2026-11-05):** v0.1 is retired. The forward bridge's `legacy.*` tools, v0.1's areas, the importers, the hand-off of commands and buttons to v0.1's hub and the poller interlock are gone; tokens are stored with `cli secrets set`. `/usage` is the usage plugin's command, `/status`, `/restart`, `/show`, `/hide` and the widget-down alerts were dropped, and an unknown command gets a pointer to `/help`. The rest stands.

## Context

v0.1's hub runs the Telegram bot (`hub/bot.mjs`):

- a `getUpdates` poller;
- the commands;
- the alerts;
- an AI loop that routes plain-language messages to the widgets' tools.

Its settings live in `hub/rules.mjs` and `data\hub\bot.json`: the owner's name, their rules, tool switches, alerts and limits. M3 moves the assistant and the poller into core, so the assistant reaches every area through core's actions. These are the native plugins' actions and, through the forward bridge (ADR-0002), v0.1's as `legacy.*`.

What constrains the design:

- **One poller per bot token.** Only one `getUpdates` poller can run per bot token; a second one gets 409 conflicts. Both systems can still _send_ with the same token, so v0.1 can keep sending its alerts after the poller moves.
- **v0.1's buttons arrive at whoever polls.** v0.1's alert and command buttons (`hoff:`, `hsnz:`, `hkeep:`, `restart:`, `ring:`, `cmd:`, `hue:`) arrive at whichever system polls.
- **v0.1's AI settings:** `claude-sonnet-5-5` at effort `low` with 4,096 max tokens.
  - At most 7 calls per message; the 7th has `tool_choice: none`.
  - The system prompt and tools are cached, and the time goes in the user turn so the cached prefix stays stable.
  - It has server-side refusal fallbacks on (`fallbacks: "default"`).
- **Sonnet 5.5's API:**
  - It rejects forced `tool_choice` (`any` or `tool`); `auto` and `none` still work.
  - Its thinking blocks must be passed back unchanged within a turn.
  - A request that replays a thinking block after the history before it was edited is refused ("preserved thinking").
- **v0.1's chat memory:** the last `memory_turns` question-and-answer pairs per chat, as text, in memory only. A restart loses it.
- **The AI caps** (ADR-0008) apply to the assistant like any caller.

## Decision

**Where it lives**

- **In core, not in a plugin.** The assistant needs every action, the Telegram secret and its own state, which no plugin is given:
  - `apps/core/src/assistant/`: settings, prompt, import, tool loop, memory and its actions;
  - `apps/core/src/telegram/`: client, poller, formatting, dispatch and the hand-off to v0.1.
- **Its actions:** `assistant.rules` (v0.1's `bot_rules` tool), `assistant.ask` and `assistant.reset`.
  - They come from an action source beside the bridge, under the scope `plugin:assistant`, which only admin tokens hold.
  - `ask` and `reset` are not Claude tools.
  - `assistant` and `telegram` are reserved plugin ids.
- **Routes:** admin-only `GET` and `PATCH /v1/assistant`, which carry the settings, the built-in rules, the tool groups, and the exact system prompt and tools; and `GET /v1/telegram`, the Telegram status.

**Settings** (ported from `hub/rules.mjs`, in zod)

- **Kept as v0.1 has them:**
  - rules: at most 50, each one line of at most 300 characters, with ids, on/off, source and date;
  - tool switches, stored only when off;
  - `asks_per_day` (1–500, default 50) and `memory_turns` (0–20, default 6), clamped rather than refused, as in v0.1.
- **Two schemas:** stored rows and imports are read leniently, cleaned the way v0.1's `clean()` does. A `PATCH` is checked strictly and refused with the issues.
- **Taken from the owner profile:** the owner's name, time zone and units. The built-in rules can't name units or a time zone, so the prompt gets one line generated from the profile.
- **Import:** `data\hub\bot.json` is imported once, on the first start with a legacy root, and again with `cli assistant import-legacy --overwrite` at the cutover. Names change as follows:
  - tool switches become `legacy.<tool>`, and `bot_rules` becomes `assistant.rules`;
  - the rule source `panel` becomes `hub`.
- **Alerts stay in v0.1** until M5's alerts framework.

**Tools and the prompt**

- **Which actions are tools:** every action with `tool: true` is offered as a strict tool through `toClaudeTool()`, unless it is switched off. Inputs are re-checked by `PluginHost.call()`.
- **Grouping:** the prompt lists tools by area, as v0.1 does:
  - native plugins come from their manifests;
  - v0.1's areas come from its `GET /api/bot` (name, about, labels).
- **An area both systems have** (same key) appears once. A setting says which side the assistant uses: v0.1 until that plugin's cutover switches it to core.
- **Order:** tools are listed in a fixed order, so the cached prefix only changes when settings are saved.

**The tool loop** (one message)

- **Built once per message:** the system prompt and tools, used for every round of that message. The user turn starts with the owner's date and time.
- **Rounds:**
  - Up to 6 rounds use `tool_choice: auto`. A 7th round, if the model still wants tools, uses `none`.
  - Each response's content goes back unchanged, thinking blocks included. Within a message the conversation is append-only.
- **Tool calls:**
  - The calls in one response run in parallel through `PluginHost.call()`, and all their results go back in one user message.
  - Failures are marked `is_error`, and results are cut at 8,000 characters.
  - A switched-off or unknown tool gets an error result.
- **Stop reasons:**
  - A refusal gets v0.1's reply.
  - A reached cap answers with the cap's message.
  - `pause_turn` continues the loop.
  - `max_tokens` returns the text, marked as cut short.
- **Model:** the model, effort and max tokens are settings, defaulting to v0.1's: Sonnet 5.5, `low`, 4,096. Thinking is adaptive.
- **No refusal fallbacks in M3.**
  - On Sonnet 5.5 the server-side fallback only retries `cyber` and `frontier_llm` declines.
  - Its extra attempt is billed separately (`usage.iterations`), which core doesn't price yet.
  - Adding fallbacks later means pricing every attempt and reserving the cost of two.
- **Spend:** charged as `core:assistant`, under the per-caller cap.
- **Calls go through `AiService.converse()`,** core's tool-use call. It shares the count–reserve–call–settle path with `ask()`. Counting includes the tools, and the cache covers tools and system, plus the conversation tail.

**Chat memory**

- **Where:** in SQLite (`assistant_messages`), per channel (`telegram`, `hub`) and chat, so it survives restarts.
- **What:** the last `memory_turns` pairs, text only, stored without the time line. `/reset` clears a chat.
- **Why text only:** tool calls and thinking blocks are never kept between messages, so no edited history ever sits under a thinking block.
- **Logs** record names, counts, durations and costs, never message or tool text.

**Telegram**

- **Default:** the mode is stored in the database and is `off` by default. While it is off core neither polls nor sends.
  - It is turned on only with `cli telegram enable`, and off with `cli telegram disable`.
- **Poller:**
  - A long poll of `message` and `callback_query`, with the offset saved after each batch.
  - Updates are handled one at a time in arrival order, off the polling loop.
  - One allowed chat, captured from the first private `/start` only while none is set, as in v0.1.
- **What core keeps:** plain text, `/ask`, `/reset`, `/rules`, `/start`, `/help`, and buttons whose data starts with `wb:`.
- **The hand-off to v0.1:** every other command and button goes to v0.1.
  - Core answers a button press itself, then posts the raw update to a new admin-only `POST /api/telegram/update` on v0.1's hub, which runs it through its existing handlers.
  - v0.1 replies with its own sends.
  - A plugin's port claims its command in core.
- **v0.1's migration switch:** `poller: false` in `data\hub\config.json` stops v0.1's poller, and `/api/health` reports `telegramPoller`.
- **Interlocks:**
  - With the live token and a legacy root, core polls only after v0.1 says its poller is off. That is checked at `enable` and again at every start, through the hub or, while it is down, through its `config.json`.
  - A 409 conflict backs off (5, 10, 20 and 40 seconds), then stops the poller in a `conflict` state. Core never fights another poller.
- **Keys:**
  - `WIDGETBUTLER_TELEGRAM_KEY=dev` uses `telegram.dev-bot-token`: a separate dev bot, which dev core can poll freely.
  - `WIDGETBUTLER_TELEGRAM_CLIENT=fake` answers locally for dev runs. Tests always use the fake.
  - `cli secrets import-legacy` copies the live token only with `--with-telegram`.
- **The cutover** follows `docs/migration/cutover-template.md`, with the owner's explicit OK.
  - The chat id and offset are copied from v0.1, then v0.1's poller is switched off and core's is switched on.
  - Rollback is the same steps in reverse, for 7 days.

## Consequences

- **v0.1 keeps working** for everything not yet ported: its commands, buttons and alerts work through the hand-off, and the assistant reaches its actions through the bridge.
- **The hub window shows the exact prompt and tools,** and its "Try it" box runs the same loop over the `hub` channel. So the assistant can be checked on real data before Telegram moves, at real (capped) AI cost.
- **Core now holds chat text,** bounded to `memory_turns` per chat, in the database and its backups, like the other personal data there.
- **Core lives and dies with the shell.** If the new shell isn't running, Telegram goes quiet; v0.1's hub always ran. Autostart (M2.7), core's restart by the shell and the doctor's Telegram line cover it.
- **Two systems send with one token** until v0.1's alerts move (M5).
- **To revisit:**
  - refusal fallbacks, once attempts are priced;
  - photos and inline edits from core, once a plugin needs them;
  - an events topic for the hub, if refetching on focus isn't enough.

## Alternatives considered

- **The assistant as a plugin:** plugins can't call other plugins' actions or read secrets, and giving one those rights would undo the plugin boundary.
- **Forwarding only buttons, and leaving v0.1's commands unanswered:** this would break `/status`, `/hue`, `/meal` and the rest until each port.
- **Running both pollers and splitting by chat:** Telegram allows only one, and the second gets 409s.
- **Keeping memory in RAM, as v0.1 does:** simpler, but every core restart would forget the conversation, and the shell restarts core when it crashes.
- **Keeping tool calls and thinking blocks in memory:** this gives richer context, but trimming old turns would then edit history under thinking blocks, which the API refuses.
