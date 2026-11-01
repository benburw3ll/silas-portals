# WidgetHub target architecture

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
- **Tray icon**: show/hide, start/stop/restart per widget, hide all, today's AI spend.
- **Local API**: 127.0.0.1 only, token from `secrets/hub-token`; `/widgets`, `/data/<domain>`, `/ai/chat`, `/search`, `/alert`.
- **Data store**: SQLite `data/life.db` (WAL): `events` (domain, ts, kind, value, text, json), `timeseries`, `docs_fts` (FTS5), later `embeddings` (sqlite-vec).
- **Importers**: one per widget, read existing JSON/CSV read-only so widgets keep working.
- **AI gateway**: single `/ai/chat` with the Claude API key, model config, cost log and daily caps (done in Phase 2; moved from xAI to Claude on 2026-11-01). The `*-ai.ps1` helpers still build prompts but only call the gateway.
- **Context builder**: live snapshot + relevant history (FTS now, semantic later) within a token budget.
- **Secrets**: `secrets/`, ACL-locked, only the hub reads them.

## How widgets talk to the hub
1. Keep the PowerShell UIs at first.
2. Show/hide via named pipe `\\.\pipe\widgethub-<name>` (or HTTP poll) using a small shared `hub-lib.ps1`.
3. AI calls go to `POST /ai/chat`.
4. Data moves to the hub API gradually; local files stay as fallback.

## Phases
1. Hub + tray + supervisor (low risk)
2. AI gateway (low)
3. Data store + importers (low)
4. Search + /ask over history (medium)
5. Optional single UI app - Tauri/WebView2 or Electron (high)

## Open decisions
- Keep PowerShell UIs long-term or move to one app?
- Show/hide from Telegram too?
- Which data domains the AI may see by default.
- One daily AI budget across everything.
- Retention for Ring/Hue events.
