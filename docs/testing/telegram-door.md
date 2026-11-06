# Trying the Telegram door in dev

Two ways to try a portal's Telegram side (its commands, buttons, alerts and photos) before it is installed (#199). Both are developer tools, run from a checkout with pnpm. Neither is a step in installing or running the real app, and neither ever runs on the real data home (`%LOCALAPPDATA%\SilasPortals`): both refuse it, and anything inside it.

## The terminal chat: `pnpm dev:chat`

A dev core on the worktree's dev home (`.dev-home`, the one `pnpm dev` uses; `SILAS_HOME` picks another), answering in the terminal through core's real Telegram dispatcher and the fake client. Nothing reaches Telegram, whatever the environment says. The AI is the fake client, which spends nothing; `pnpm dev:chat --real-ai` uses the dev key (`anthropic.dev-api-key`, stored in that home with `pnpm silas secrets set`), under the home's caps.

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

- **Type as on the phone:** words go to Silas (or a portal's `claim`), `/command` to its command.
- **What core sends** shows after `◂`: messages as text, a photo as `[photo: PNG, 12.3 KB] caption`, `(silent)` for a quiet one, `✎ (edited)` for an edit. Every button is numbered, with its data.
- **`:p <n>`** presses button `[n]`; `:p <data>` presses by data, as an old button would.
- **`:action <name> [json]`** calls an action as a widget does, and **`:job <name>`** runs a job now, so the alerts they raise show up. `:help` lists these, `:q` quits.
- The first run pairs the chat with `/start`. Each run switches the home's bot on for itself and back off after.
- Core's dev home holds one core at a time, so stop `pnpm dev` on it first, or give the chat its own `SILAS_HOME`.

## The dev bot: `pnpm dev:bot`

A dev core on a second bot (the dev bot), beside the installed app and its real bot. It uses only `telegram.dev-bot-token`, never the real bot's token: it refuses to start without that token, and refuses `SILAS_TELEGRAM_KEY=live`. Every worktree shares one home for it, `.dev-bot-home` in the main checkout (`SILAS_HOME` picks another), so the token and the `/start` pairing are set up once. That home's lock lets one dev core at a time poll the dev bot, and the installed app polls another bot from another home, so no two pollers meet.

- `pnpm dev:bot`: runs the dev core on the dev bot until Ctrl+C, with the fake AI (`--real-ai` for the dev key).
- `pnpm dev:bot setup`: the one-time setup below. Running it again replaces the token.
- `pnpm dev:bot <command>`: any `cli` command on that home, such as `doctor`, `telegram status` or `telegram profile` (the dev bot's name and command menu).

### The owner's one-time setup

1. In Telegram, ask @BotFather for a new bot (`/newbot`), and copy its token. Keep it apart from the real bot.
2. In a terminal in the checkout: `pnpm dev:bot setup`, paste the token, then press Enter, Ctrl+Z and Enter. It makes the dev bot's home, stores the token there (encrypted, with the home's own key) and switches its bot on.
3. `pnpm dev:bot`, then send `/start` to the dev bot from your phone. That chat becomes the only one it answers.
4. Optional: `pnpm dev:bot telegram profile` gives the dev bot its name and command menu.

After that, `pnpm dev:bot` from any worktree runs that worktree's code on the dev bot.
