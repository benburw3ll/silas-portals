# Trying the Telegram door in dev

There are two ways to try a portal's Telegram side (its commands, buttons, alerts and photos) before it is installed (#199). Both are developer tools, run from a checkout. Neither is a step in installing or running the real app.

Neither ever runs on the real data home (`%LOCALAPPDATA%\SilasPortals`, or its folder from before the rename). Both refuse it and anything inside it, and they check the user's own `AppData\Local` too when `LOCALAPPDATA` is unset. Any `cli` command they pass on gets their dev home and its file key, never the real home or Credential Manager.

Each runs through pnpm (`pnpm dev:chat`, `pnpm dev:bot`) or through plain Node from the checkout (`node scripts\dev-chat.ts`, `node scripts\dev-bot.ts`), with the same arguments. The checkout needs its dependencies installed once (`pnpm install`, done by a developer).

## The terminal chat: `pnpm dev:chat`

The terminal chat starts a dev core on the worktree's dev home, `.dev-home`, the one `pnpm dev` uses (`SILAS_HOME` picks another). The core answers in the terminal through core's real Telegram dispatcher and the fake client. Nothing reaches Telegram, whatever the environment says.

The AI is the fake client, which spends nothing. With `--real-ai`, it uses the dev key instead, under the home's caps. Store the dev key in that home with `pnpm dev:chat secrets set anthropic.dev-api-key`: paste the key, then press Enter, Ctrl+Z and Enter.

```text
you › /echo hi
◂ Echo: hi
  [1] Ping (wb:/echo ping)
you › :p 1
◂ Echo: ping
  [2] Ping (wb:/echo ping)
you › :action example.nudge {"key":"plants"}
◂ 🔔 Reminder "plants"
  [3] Snooze (wa:1:snooze)   [4] Done (wa:1:done)
→ {"status":"sent"}
you › :p 4
◂ ✎ (edited) ✅ Reminder "plants" done.
```

- **Type as on the phone.** Words go to Silas (or to a portal's `claim`), and `/command` goes to its command.
- **What core sends** shows after `◂`:
  - messages as text;
  - a photo as `[photo: PNG, 12.3 KB] caption`;
  - `(silent)` before a quiet one;
  - `✎ (edited)` before an edit.

  Every button is numbered, with its data.

- **A list to save** (#1002, ADR-0050): `/hold <your day>` holds every change Silas asks for and shows them as one message, numbered, with `[n] 💾 Save` and `[n] ✖ Cancel`; a plain line that asks for two or more changes runs the first and lists the rest, the first marked "already done". While the list waits, the next lines change it ("leave out 2") and it shows again as `✎ (edited)` with new buttons; `:p <n>` on Save runs what waits and the message becomes each item's result. The fake AI answers one fixed line and asks for no change, so the list needs `--real-ai`; `apps/core/test/telegram-plan.test.ts` drives the same dispatcher and this client with scripted answers.
- **`:p <n>`** presses button `[n]`. **`:p <data>`** presses by data, as an old button would.
- **`:action <name> [json]`** calls an action as a widget does, and **`:job <name>`** runs a job now, so the alerts they raise show up.
- **`:photo <file> [caption]`** sends a JPEG or PNG file as a photo, as the phone would, so a portal's photo claim can be tried. Use a made-up picture, and a path with no spaces.
- **`:voice <seconds> <text>`** sends a voice note that says `<text>` (#212): the fake transcriber reads it back. Turn voice notes on for the dev home first with `pnpm dev:chat ai voice set transcriber=groq` (the fake needs no key).
- **`:help`** lists these commands, and **`:q`** quits. Lines can be piped in. The chat exits with 1 if anything printed a `✗`.
- **`pnpm dev:chat <command>`** runs a `cli` command on the same dev home, such as `secrets set` or `doctor`.
- **The first run** pairs the chat with `/start` and a pairing code it makes itself (#297). Each run switches the home's bot on for itself, then back off afterwards.
- **A dev home runs one core at a time.** Stop `pnpm dev` on it first, or give the chat its own `SILAS_HOME`.

### A fixture home to ask across portals: `pnpm dev:fixture`

`pnpm dev:fixture` loads the fixture home from the proof of the brain (#207, `apps/core/test/fixtures/brain-home.ts`) into a dev home: two weeks of synthetic data in Meal, Quit That, Weight and Gratitude, moved so its last day is today, with their daily lines. It prints the question the proof asks.

- **Where:** `SILAS_HOME`, or `.dev-fixture-home` in the checkout. It refuses the real data home, a database no dev core made, and a home that already has data in those portals.
- **Ask with the fake AI:** set `SILAS_HOME` to that folder, run `pnpm dev:chat`, and type the question. `/day` shows the lines.
- **The one live check with the dev key** costs real money, under the home's caps. In the same terminal, with `SILAS_HOME` still set: `pnpm dev:chat secrets set anthropic.dev-api-key`, then `pnpm dev:chat --real-ai`, and ask the question once. Expect one call, then one more after the tools.

## The dev bot: `pnpm dev:bot`

This runs a dev core on a second bot (the dev bot), beside the installed app and its real bot.

- **Only the dev bot's token.** It uses `telegram.dev-bot-token`, never the real bot's token. It refuses to start without that token, and refuses `SILAS_TELEGRAM_KEY=live`.
- **The bot's name, first.** It prints the bot's @username before it polls. Check that this is the dev bot.
- **One shared home.** Every worktree shares one home for it, `.dev-bot-home` in the main checkout (`SILAS_HOME` picks another). The token and the `/start <code>` pairing are set up once.
- **No polling conflict.** That home's lock lets only one dev core at a time poll the dev bot. The installed app polls another bot from another home, so no two pollers meet.

Its commands:

- **`pnpm dev:bot`** runs the dev core on the dev bot until Ctrl+C, with the fake AI (`--real-ai` for the dev key).
- **`pnpm dev:bot setup`** is the one-time setup below. Running it again replaces the token.
- **`pnpm dev:bot <command>`** runs any `cli` command on that home, such as `doctor`, `telegram status` or `telegram profile` (the dev bot's name and command menu).

### The owner's one-time setup

These steps use plain Node, so they work in a PowerShell with no pnpm. They were checked in PowerShell with `node` from Node 26 on the PATH, with a made-up token on a scratch home: setup stored the token, and Telegram's refusal of it was reported. Run them in the main checkout (`cd` into it first).

If `node` isn't on the PATH, the installed app's own Node runs the same scripts: `& "$env:LOCALAPPDATA\Programs\SilasPortals\node.exe" scripts\dev-bot.ts setup`. This is a copy of the Node that built the app. This form wasn't run in the check above.

1. **Make the dev bot.** In Telegram, ask @BotFather for a new bot (`/newbot`), and copy its token. Keep it apart from the real bot.
2. **Store its token.** Run `Get-Clipboard | node scripts\dev-bot.ts setup`. The command makes the dev bot's home and stores the token there, encrypted with the home's own key. It then switches the dev bot on and prints the bot's @username: check that this is the dev bot. A token that Telegram refuses is reported, so run the step again with the right one.
3. **Pair your phone.** Run `node scripts\dev-bot.ts`. On a home with no chat yet it prints a one-time code (#297). Within 5 minutes, send `/start <code>` to the dev bot from your phone, in a private chat. That chat becomes the only one the dev bot answers. Any other `/start` gets "This bot is private.", and five wrong ones spend the code: stop the dev core and run it again for a new one. Ctrl+C stops it. On the installed app, the code comes from the hub: Silas page, Pair a chat.
4. **Optional: name it.** `node scripts\dev-bot.ts telegram profile` gives the dev bot its name and command menu.

After that, `pnpm dev:bot` (or `node scripts\dev-bot.ts`) from any worktree runs that worktree's code on the dev bot.
