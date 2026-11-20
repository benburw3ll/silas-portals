# WidgetButler target architecture

> **History.** This is v0.1's design, kept for reference. v0.1 was retired at M8 (2026-11-05) and its code deleted; the tag `v0.1-final` keeps it. The current design is [docs/ARCHITECTURE.md](../ARCHITECTURE.md).

Maintained with Claude (Claude Code); agent instructions are in `AGENTS.md`.

## Goal

One local hub runs all widgets, owns all their data, holds the single AI gateway and makes the whole history searchable. The Telegram bot and every widget become clients of the hub.

```mermaid
flowchart LR
  Tray & Telegram & Widgets --> Hub
  Hub --> Supervisor --> Widgets
  Hub --> AIGateway --> Claude[Claude API]
  Hub --> Importers --> SQLite[(life.db)]
  AIGateway --> ContextBuilder --> SQLite
```

## Components

- **Hub service** (Node, `hub/`): one process started by one Startup shortcut.
- **Supervisor**: launches widgets hidden, restarts on crash, keeps a pid table (replaces the per-widget Startup shortcuts).
- **Tray icon**: left-click opens the hub window; menu: show/hide, start/stop/restart per widget, hide all, today's AI spend.
- **Local API**: 127.0.0.1 only, token from `secrets/hub-token`; `/widgets`, `/data/<domain>`, `/ai/chat`, `/search`, `/alert`.
- **Data store**: SQLite `data/life.db` (WAL): `events` (domain, ts, kind, value, text, json), `timeseries`, `docs_fts` (FTS5), later `embeddings` (sqlite-vec).
- **Importers**: one per widget, read existing JSON/CSV read-only so widgets keep working.
- **AI gateway**: single `/ai/chat` with the Claude API key, model config, cost log and daily caps (done in Phase 2; moved from xAI to Claude on 2026-11-01). The `*-ai.ps1` helpers still build prompts but only call the gateway.
- **Context builder**: live snapshot + relevant history (FTS now, semantic later) within a token budget.
- **Secrets**: `secrets/`, ACL-locked, only the hub reads them.

## How widgets talk to the hub

1. Keep the PowerShell UIs at first.
2. Show/hide via named pipe `\\.\pipe\widgetbutler-<name>` (or HTTP poll) using a small shared `hub-lib.ps1`.
3. AI calls go to `POST /ai/chat`.
4. Data moves to the hub API gradually; local files stay as fallback.

## Phases

1. Hub + tray + supervisor (low risk)
2. AI gateway (low)
3. Data store + importers (low)
4. Search + /ask over history (medium)
5. Optional single UI app - Tauri/WebView2 or Electron (high)

## Product roadmap

The goal is to grow WidgetButler into an app other people download, then possibly a SaaS. It ships one feature at a time.

1. **Hub window + Bot tab** (done 2026-11-01): the tray opens a window (WebView2) with Widgets / Bot / Usage. The Bot tab shows every rule the bot follows, lets you edit your own rules, switch its tools per widget, and set alerts and limits. "From now on ..." in Telegram teaches it a rule.
2. **Connections + onboarding**: a Connections tab with status and guided setup for each account: Telegram wizard (paste the BotFather token, check it with `getMe`, "send /start", linked), Claude key paste + test, Hue link-button pairing, Ring 2FA form, WHOOP OAuth. Make it run for someone who isn't the owner: `paths.*` under `%LOCALAPPDATA%\WidgetButler` instead of `<user folder>`, owner and timezone settings, secrets in DPAPI / Credential Manager.
3. **Widget manifests** (first part done 2026-11-01): each widget has `widgets/<key>/widget.json` (name, order, entry, about, AI callers, daemons) and `widgets/<key>/tools.mjs` (its bot tools and labels). `hub/registry.mjs` builds `WIDGETS`, `GROUPS`, the widget tools, the Bot-tab labels and the caller tokens from them; `hub/check-widgets.mjs` checks the wiring, and the `create-widget` skill scaffolds a new one. Still to do: connections it needs and data files in the manifest, and a per-user on/off for each widget.
4. **Create a widget from a prompt**: new widgets are HTML/JS shown in WebView2, not PowerShell. Claude writes them more reliably, they are easier to sandbox (only the hub API, with a scoped token and the connections they declare), and the user previews before installing. Existing widgets keep running.
5. **Packaging**: installer (Inno Setup or MSIX), bundled Node (or a Node single-file executable), code signing so SmartScreen doesn't block it, auto-update.
6. **SaaS**: a hosted AI proxy, so users don't need their own Claude key; the gateway's caps and cost log become per-user metering on the server. OAuth apps (WHOOP etc.) registered under one account with server-side token exchange, since client secrets can't ship inside a desktop app. Messaging: one shared Telegram bot with deep-link account linking (free), or SMS via Twilio (needs A2P 10DLC registration and costs per message, so a paid tier). Free tier = own key or a small allowance; paid = hosted AI + SMS.

## Open decisions

- Keep PowerShell UIs long-term or move to one app?
- Show/hide from Telegram too?
- Which data domains the AI may see by default.
- One daily AI budget across everything.
- Retention for Ring/Hue events.
