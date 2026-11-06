# 0006. Plugins are compiled in at build time

- Status: Accepted; permissions filled by [0026](0026-portals-talk-through-core.md)
- Date: 2026-11-01
- Deciders: Benny

> **Since M8 (2026-11-05):** v0.1 is retired, so plugins no longer have a legacy importer. The rest stands.

## Context

In v0.1 a widget's code is spread across `widgets\<key>\` (UI and helpers), `tools.mjs` (bot tools), the panel and the hub. The manifests added on 2026-11-01 (`widget.json` + `hub/registry.mjs`) started gathering it together. The product needs a unit that adds a widget, its data, its integrations and its assistant tools in one place, and that a user can turn on or off.

## Decision

- **The plugin is the product unit.** Each one is a workspace package, `plugins/<id>/`, containing:
  - `manifest.ts`: id, name, version, `apiVersion`, widgets (UI entry, default size, design family `glass` or `panel`), connections it needs, permissions, settings schema, jobs.
  - `contract.ts`: zod schemas for its actions, events and settings (ADR-0005).
  - `server/`: actions, jobs and the legacy importer, run inside core.
  - `ui/`: widget components, rendered by `apps/ui`.
  - `migrations/`, `fixtures/` (synthetic only) and `test/`.
- **No runtime loading of code.**
  - `scripts/gen-plugins.mjs` generates `plugins.gen.ts` for core and `plugins.ui.gen.ts` for the UI, which import every plugin.
  - Turning a plugin on or off is a setting.
  - `scripts/check-plugins.mjs` checks the wiring, much like `hub/check-widgets.mjs` does for legacy.
- **Versioning:** manifests carry an `apiVersion`, which core checks at startup.
- **AI-made and third-party plugins** come later and will not use this path. They will run in a sandboxed iframe with a postMessage bridge and a permission manifest, under their own ADR.

## Consequences

- Full type checking across plugins, one bundle, and no code-loading attack surface.
- Adding a plugin means rebuilding the app, which is fine while the owner is the only one building it.

## Alternatives considered

- **Runtime plugin loading:** dynamic `import()` of plugin folders. It's flexible, but untyped across boundaries, harder to package, and a security risk before a sandbox exists.
- **Keeping PowerShell widgets as plugins:** no path to sandboxing or a shared design system.
