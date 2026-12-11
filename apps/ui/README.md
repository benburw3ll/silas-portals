# @silas/app

The Silas Portals web UI. Core serves its build (`apps/core/src/http/ui.ts`) and the desktop shell's windows load it from there (#204, ADR-0027), so a change here installs with core, with no Rust build:

- **`hub.html`:** the hub window: a rail of its pages on the left (docs/design/v1-screens.md, section 7), each page on a hash route:
  - `#/portals`: every portal on shelves by cluster, with its switch, a filter and (from twelve portals) a search;
  - `#/portals/<id>`: a portal's own page: its goals, nudges, automations, what Silas may do, and, on the desktop, its widget's cluster and whether its body is kept open;
  - `#/alerts`: what Silas sends on Telegram (#937): the delivery settings, the owner's own alerts, then each portal's with its switch and options, removed and restored;
  - `#/desktop`: "On the desktop": one table of every portal, each Off, Glance or Full and in its order, and the console's screen (ADR-0040);
  - `#/automations`: the inbox of proposals, then every automation by cluster and portal and the owner's own, with its switch, params, dry run and run history (#159);
  - `#/silas`: Silas (ADR-0011): a band of four tiles (its name and tone, how many rules are on, the last 14 days, the tools its prompt loads) over a "Try it" box (real AI calls through core), and one section open at a time below them: each tile opens its own (the name and voice, the rules, the days, the exact prompt), and a quiet row under "Try it" opens the rest (limits and model, Telegram's state, the nudge settings for every portal, a portal gone quiet);
  - `#/memory`: the facts Silas keeps long term, per portal, which the owner sees, edits, pins, exports and forgets (ADR-0076);
  - `#/usage`: AI spend against the caps;
  - `#/settings`: the owner profile, the hotkeys, the consent grid and the paired devices;
  - `#/system`: what core has loaded (portals by name), its scheduled jobs, and findings;
  - `#/gallery`: the design system, in a dev build only.

  The old `#/widgets` and `#/assistant` land on Portals and Silas.

- **`scene.html`:** the desktop console (ADR-0039, `docs/design/desktop-console.md`): the strip, the tiles, the rail and the pane, placed by the shell; in a browser it places itself.
- **`bar.html`:** the prompt (#974, ADR-0049; #504's command bar): the row at the console's foot. A line after `/` runs a portal's command; any other line goes to Silas on Enter, and Shift+Enter is a new line. The line leaves the field as it joins the thread, and a turn that fails puts it back in the field (#1350); a command's line stays in the field until the command worked. A free line opens the chat (#1001, ADR-0050): a thread above the row, read from core when the window opens (`GET /v1/commands/chat`), with the chat's one open plan pinned at its foot as core answers it after each turn. It stays open until its close control or Escape, and comes back from the row's Chat control. While a turn runs the thread's foot says "Silas is working…" until the answer takes its place (#1069). "New chat" forgets it in core and leaves the chat open and empty, with one quiet line that a new chat started, so the next line lands in the same place (#1069). A command's reply shows in its place and never joins it. Nothing is kept in the browser's storage. It asks its window for room through its title: `Prompt` is the row, `Prompt (<row>+<above>)` the row's height and how much the page shows above it (a list, a reply, the chat), `Prompt (close)` gives the keyboard back. Where the upper part goes is the shell's to say: never over the console's strip, nor its rail while the console is open (#1004). The shell answers with two CSS variables, `--prompt-hole` (the room to leave between the two plates) and `--prompt-left` (where the upper one starts). The chat has a place, not its text's size (#1028): it asks for at least 320 px above the row (`CHAT_MIN`), growing with its thread, and for the whole room while the console is open, as the shell says with two more variables on the page's root, `--prompt-open` (`1` while the console is open) and `--prompt-room` (the most the upper part can get, in px). Without them the page reads the console as closed and the shell caps what is asked. A list and a command's reply keep their content's height.
- **`finding.html`:** the finding box (#505): one line that saves a finding with the shell's capture of its windows.
- **`widget.html#/<plugin>`:** every widget page (a body in the console's pane, in the grown console, kept open, under its glance slot before the console is placed, or a card in a slot). It loads only that plugin's `plugins/<id>/ui/index.tsx`, from the generated `src/widgets.gen.ts` (`pnpm gen:plugins`).

## Boot

A window needs core's address and its own token:

- **In the app,** the shell injects `window.__WB__ = { coreUrl, token, apiVersion }` with an init script before any page script runs. The token is never in a URL or the HTML, and each widget's token covers only its plugin.
- **In dev,** there is no shell, so the Vite server answers `/__wb/boot?page=<path and hash>` from the dev core's `core.json` and `SILAS_BOOTSTRAP_TOKEN` (`vite.config.ts`). A widget page gets what the shell gives its window, a token with the one scope `plugin:<id>` minted with that token (#851); the other pages get the admin token.
- **Either way,** `src/boot.ts` checks the shape and that core speaks this UI's API version, and a window shows why when it can't start.

## The shell's side

`src/shell.ts` is all the UI knows of the desktop shell (`apps/desktop`); outside the app, it does nothing.

- **Window size:** the shell sizes and places a body's window (ADR-0069). In the console's pane and the grown console the body fills its window's width, wraps to it and scrolls inside it: its compact layout in the pane, its wide one grown (`useWidgetPage()`, at its manifest's `sizes.wide`). `fitWindowTo()` reports the body's narrowest width and its height to the shell (`widget_fit`) whenever they change; a body wider than its window scrolls sideways there and is logged, never moved out of the console. A plain body, with no place in its hash, is as wide as it wants (`#root { width: max-content }`), and its window takes its size.
- **Shown again:** when the shell shows the scene's windows again, it dispatches `wb:shown` on the window, and `Booted` refetches every query.
- **Moving:** only a kept body moves: its header's lock unlocks it (`lockKept`), a press on the header drags it (`dragKept`), "Put back" returns it to the grid (`unplaceKept`), and the shell saves its place (ADR-0046); the console places every other window.

Pages have another origin than core's (the app's `http://tauri.localhost`, or Vite's in dev), so core answers CORS preflights, but only for its allowed origins (the app's, plus `SILAS_DEV_ORIGINS`).

Every page runs under core's content security policy: scripts and styles from the page's origin only (its own `<style>` blocks by their hashes), connections to core only. Inline scripts and style attributes in markup don't run.

## Run it

From the repo root, `pnpm dev` starts a dev core on `.dev-home` (file master key, dev plugins, fake AI client) and this UI on http://127.0.0.1:5173, wired together with a token made fresh for the run. Then open:

- http://127.0.0.1:5173/hub.html
- http://127.0.0.1:5173/widget.html#/example
- http://127.0.0.1:5173/scene.html: the desktop console (#390, ADR-0039), placed by itself since a browser has no shell

Open them on 127.0.0.1, not localhost: only that origin is allowed.

## Tests

- **Unit:** `pnpm test` runs `src/**/*.test.ts` with the rest of the repo.
- **Smoke:** `pnpm --filter @silas/app e2e` runs Playwright (`e2e/`) against the built UI as core serves it (`scripts/dev.ts` with `SILAS_DEV_UI=served`, core on port 5199, a fresh `.e2e-home`). `e2e/fixtures.ts` injects `window.__WB__` as the shell does, and fails a test on any content security policy violation. `e2e/wide.spec.ts` is the room check (#1271): every portal that is on, grown at its `sizes.wide` on invented data (`seedRoom`) and in the pane at 655, in one table. Locally it uses the installed Edge; CI installs Chromium (the "UI smoke" job).
