# @silas/app

The Silas Portals web UI. Core serves its build (`apps/core/src/http/ui.ts`) and the desktop shell's windows load it from there (#204, ADR-0027), so a change here installs with core, with no Rust build:

- **`hub.html`:** the hub window: a rail of its pages on the left (docs/design/v1-screens.md, section 7), each page on a hash route:
  - `#/portals`: every portal on shelves by cluster, with its switch, a filter and (from twelve portals) a search;
  - `#/portals/<id>`: a portal's own page: its goals, nudges, automations, what Silas may do, slot views, and its widget's cluster, compact choice and belt place;
  - `#/desktop`: the mode, the gate, the belt, the glance slots, the dock, and whether widgets are compact by default;
  - `#/automations`: the inbox of proposals, then every automation by cluster and portal and the owner's own, with its switch, params, dry run and run history (#159);
  - `#/silas`: Silas (ADR-0011): its rules, limits and model, Telegram's state, alerts, the nudge settings for every portal, a portal gone quiet, the days, the exact prompt and a "Try it" box (real AI calls through core);
  - `#/usage`: AI spend against the caps;
  - `#/settings`: the owner profile and the hotkeys, with Connections still a stub;
  - `#/system`: the plugins and scheduled jobs core has loaded, and findings;
  - `#/gallery`: the design system, in a dev build only.

  The old `#/widgets` and `#/assistant` land on Portals and Silas.

- **`bar.html`:** the command bar (#504): the portals' commands by typing, Silas on Ctrl+Enter.
- **`widget.html#/<plugin>`:** every widget window. It loads only that plugin's `plugins/<id>/ui/index.tsx`, from the generated `src/widgets.gen.ts` (`pnpm gen:plugins`).

## Boot

A window needs core's address and its own token:

- **In the app,** the shell injects `window.__WB__ = { coreUrl, token, apiVersion }` with an init script before any page script runs. The token is never in a URL or the HTML, and each widget's token covers only its plugin.
- **In dev,** there is no shell, so the Vite server answers `/__wb/boot` from the dev core's `core.json` and `SILAS_BOOTSTRAP_TOKEN` (`vite.config.ts`).
- **Either way,** `src/boot.ts` checks the shape and that core speaks this UI's API version, and a window shows why when it can't start.

## The shell's side

`src/shell.ts` is all the UI knows of the desktop shell (`apps/desktop`); outside the app, it does nothing.

- **Window size:** a widget window takes its widget's size. `widget.html` lets the widget be as wide as it wants (`#root { width: max-content }`), and `fitWindowTo()` reports the root's size to the shell (`widget_fit`) whenever it changes, so a widget never wraps to its window or scrolls.
- **Shown again:** when the shell shows hidden widgets, it dispatches `wb:shown` on the window, and `Booted` refetches every query.
- **Moving:** `ShellChrome` (`src/widget/ShellChrome.tsx`) gives the widget's `WidgetFrame` its pin and dragging.
  - `watchLayout()` asks the shell whether edit mode is on and the widget is locked (`widget_layout`), then follows `wb:layout` events.
  - The pin calls `setLocked()` (`widget_lock`), and a mouse-down where the widget can be dragged calls `startDrag()` (`widget_drag`). Windows runs the drag, and the shell saves where it ends.

Pages have another origin than core's (the app's `http://tauri.localhost`, or Vite's in dev), so core answers CORS preflights, but only for its allowed origins (the app's, plus `SILAS_DEV_ORIGINS`).

Every page runs under core's content security policy: scripts and styles from the page's origin only (its own `<style>` blocks by their hashes), connections to core only. Inline scripts and style attributes in markup don't run.

## Run it

From the repo root, `pnpm dev` starts a dev core on `.dev-home` (file master key, dev plugins, fake AI client) and this UI on http://127.0.0.1:5173, wired together with a token made fresh for the run. Then open:

- http://127.0.0.1:5173/hub.html
- http://127.0.0.1:5173/widget.html#/example
- http://127.0.0.1:5173/scene.html: the desktop scene (#390), placed by itself since a browser has no shell
- http://127.0.0.1:5173/prototype.html: the desktop scene prototype (#385), dev only and never in the build

Open them on 127.0.0.1, not localhost: only that origin is allowed.

## Tests

- **Unit:** `pnpm test` runs `src/**/*.test.ts` with the rest of the repo.
- **Smoke:** `pnpm --filter @silas/app e2e` runs Playwright (`e2e/`) against the built UI as core serves it (`scripts/dev.ts` with `SILAS_DEV_UI=served`, core on port 5199, a fresh `.e2e-home`). `e2e/fixtures.ts` injects `window.__WB__` as the shell does, and fails a test on any content security policy violation. Locally it uses the installed Edge; CI installs Chromium (the "UI smoke" job).
