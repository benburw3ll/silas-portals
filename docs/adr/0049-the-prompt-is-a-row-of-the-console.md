# 0049. The prompt is a row of the console, and what it plans waits for the owner's OK

- Status: Accepted for building (2026-11-21, from the owner's direction of that day; the security review of the standing token and the plan-first rule is in the pull request that builds it)
- Date: 2026-11-21
- Deciders: Benny (owner: the command bar is buggy as a floating window and should be a prompt that is always at the bottom of the desktop, where a day typed in one go becomes a list that is saved only after it was seen and approved); drafted by Claude from that conversation and the issues #973 to #977
- Narrows: [0038](0038-the-console-and-pinned-bodies.md) (decision 4 and "the command bar opens focused and on top from its hotkey") and #504 (plain Enter never spends AI). For a turn from the prompt it narrows [0025](0025-portal-masters.md): an `auto` write waits too.
- Extended by: [0050](0050-a-conversation-keeps-one-plan-open.md), which keeps one plan open across the turns of a chat (decision 5) and gives the `commands` scope one read, the desktop chat itself (decision 7).

## Context

The command bar (#504) is a window that exists only while it is open. Its hotkey opens it in the middle of the monitor under the pointer, focused and on top, and it closes when it loses the focus. The owner finds it buggy (in their capture of 2026-11-21 it sits near the top of the monitor, far from the console) and asked for something else: a prompt that is always on the desktop, where free text goes to Silas, Silas shows what it would save before it saves, and later rounds let the prompt change the desktop and the hub.

Three accepted decisions say otherwise today:

- **The bar is a window per open** (ADR-0038). `bar.rs` mints a token with only the `commands` scope for each open and revokes it when the window closes.
- **Plain Enter never spends AI** (#504). Only Ctrl+Enter reaches Silas; Enter runs the picked command, and a word that matches a command's description picks it.
- **A message the owner sends runs `auto` writes at once** (ADR-0025). Only an old message (#86) or a turn Silas started holds a call for the owner's Run button. From the bar, Silas has no way to be given an OK at all: `/v1/commands/ask` answers a count of questions "which the bar can't give".

What else is true today:

- The `commands` scope serves three routes: `GET /v1/commands`, `POST /v1/commands/run` and `POST /v1/commands/ask`. `/ask` shares the hub's chat memory.
- The scene page runs under a read-only `scene` token and draws every portal's glance data. It is the one window that is always there.
- The bar's capability file grants no shell command: the page asks for room through its title, which the shell watches.
- A held call (`HeldCall`) is the tool's action, its label and Claude's exact input, checked against the action's contract when it is held and again when it runs (`confirm/held.ts`).

## Decision

1. **The prompt is the bar's own window, docked at the console's foot.** The shell places the window (label `bar`, `bar.html`) at a new `prompt` rect of `place_console`: the console's full width, 44 px tall, the lowest part of the console; the strip, the body and the tiles sit 8 px above it. It belongs to the scene's windows: shown, hidden (Win+Shift+W) and closed with them, back when core is back. It is never a part of the scene page, so the scene's token stays read-only. A result (the command list, a reply, a plan) grows the window upward to at most 480 px, through the title ask that exists. **Note, 2026-11-22 (#1004):** a result never covers the strip, and never the rail while the console is open. On the installed build a one-line answer covered a closed console's strip whole, and the owner took the console for gone. Closed, a result opens over the tiles above the strip; open, in the pane beside the rail; the window's region is the row and the result, with the strip left between them. The 480 px is gone: the console and the work area decide the height. It is on top only while it is grown or has the keyboard, so a prompt the owner focused from another app is never hidden under it; as the row without the keyboard it sits at the bottom with the scene's windows.
2. **One standing token with only the `commands` scope.** It is minted when the scene's windows open and revoked when they close or core goes. What changes against a token per open: a token with that scope now exists for as long as the console does, not for the seconds the bar was open. That is acceptable because the token is kept in core's memory and injected into the one window by an init script (never a URL or the HTML), core listens on the loopback address only, the page's CSP allows `connect-src` to core alone, the window's capability grants no shell command, and decision 5 means the scope can no longer change anything without the owner's press in that window.
3. **The keyboard is the owner's.** The prompt takes the focus only on the owner's click in it, its hotkey or the strip's control (`scene_bar`, still refused unless the scene window is the foreground window). No page and nothing Silas does can give it the focus. The hotkey again gives the focus back to the window that had it. Losing the focus leaves the prompt as it is: nothing closes and nothing typed is lost.
4. **Enter.** A line that starts with `/` is a command and never spends AI: the list shows the commands whose name or description matches, and Enter runs the picked one. Any other line goes to Silas on Enter, under the caps, one turn per Enter; Shift+Enter is a new line. This replaces "only Ctrl+Enter reaches Silas" (#504). Commands are found only after a slash: a word that happens to be in a command's description runs nothing.
5. **Plan first.** A turn from the prompt holds every call of an action that changes something (its contract's `mutates`), whatever `may` says: `auto` too. `never` stays never: it is not offered and not run. Reads run. The owner sees each held call's portal, label and exact input, can leave any out, and one press runs the rest with no AI. What is shown is what runs: the list is built from the held calls, never from Silas's words. A plan runs once, within 30 minutes; each call is checked again when it runs (its contract, its portal still on, `may` not `never`). Nothing is written before the press. Since [ADR-0050](0050-a-conversation-keeps-one-plan-open.md) the plan stays open across turns: later turns add to it and take from it, and each such turn renews its 30 minutes.
6. **The prompt has its own chat.** `Channel` gains `desktop` ("the desktop" in `DOORS`) with one chat and its own chat memory, so a day typed on the desktop is not in the hub's "Try it" chat. The daily limit of questions counts it like every channel.
7. **The routes of the `commands` scope.** It gains `POST /v1/commands/plan` (the turn of decision 5), `POST /v1/commands/plan/:id/run` (the owner's press, with the items kept) and `POST /v1/commands/plan/:id/cancel`. None reads a portal's data by itself, and none changes a setting: a plan runs only declared actions that are Silas's tools. `POST /v1/commands/ask` goes once the prompt asks for a plan, so no route of the scope runs a write without the owner's press. [ADR-0050](0050-a-conversation-keeps-one-plan-open.md) adds the one read the scope has: the desktop chat's own turns and its open plan.
8. **How the prompt grows.** Everything the prompt changes is a declared action with a contract: a portal's, core's layout (the console's tiles, in this outcome), later a theme's (O8). It never writes or runs code. It never changes a setting that is the owner's own command: the AI caps, secrets, the backup folder, `may`. Each new kind of change is a new action with its own review, never a wider scope for the prompt's token.

## Consequences

- The owner can type at any time without a hotkey and without losing a draft to a click elsewhere, and can tell Silas about a whole day in one message.
- A write from the desktop always costs one more press, even one the owner set to `auto`. Telegram and the hub's "Try it" keep ADR-0025 as it is.
- Free text on Enter spends AI where it did not before. The caps bound it (ADR-0023), each answer shows its cost, and a slash line never spends.
- One more renderer is always open with the console (about a widget window's, ADR-0010), under a token that lives as long as the console.
- A page that could run code in the bar's window could ask Silas for a plan and press Save. It runs no portal's code and loads only from core, a plan runs only Silas's tools as the masters allow them, and each press is logged with the plan's id and the actions' names. It could not raise a cap, read a secret or change `may`.
- The shell loses the bar's blur handling (`close_on_blur`, the settling time) and gains a window to reconcile with the scene's.
- The Project's draft about running a command by a word in its description is answered: no.
- **Revisit when** the prompt should change something that is not an action (a theme file, a layout Silas designs), or when a second window wants the `commands` scope.

## Alternatives considered

- **A field inside the scene page.** One window fewer, and no docking. But the scene page is always there and draws every portal's data; a field in it needs a writing scope in that window. The scene's token stays read-only.
- **Keep a token per open.** There is no "open" any more: the prompt is always there. A token per focus would make every click a round trip to core before the first key.
- **Keep Ctrl+Enter for Silas.** The owner asked for a prompt to type a day into; a chord for the main action and a plain Enter that says "No command matches" is the wrong way round. The slash keeps commands free of AI.
- **Let `auto` writes run from the prompt, as in Telegram.** A long, loose message that touches several portals is where a wrong guess costs most, and the owner asked to see the list first. One rule for every write is also simpler to explain than "some ran, some wait".
- **Show Silas's own summary as the plan.** What is shown must be what runs; a summary can differ from the calls. The list is built by core from the held calls.
- **Use the hub's chat memory.** The hub's "Try it" box is for trying the assistant; a day's notes typed on the desktop would follow the owner into it, and its turns into the desktop.
- **Let the prompt write the layout directly** (a route under `commands` that patches the scene). That would widen the scope with a setting's route. An action Silas calls, held and shown like any other, keeps one path.
