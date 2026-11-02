# @widgetbutler/core

The headless TypeScript service that owns all of WidgetButler's behaviour and data. The design is in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md), and the decisions behind it in [docs/adr/](../../docs/adr/README.md).

## Run it in development

From the repo root, in PowerShell:

```powershell
$env:WIDGETBUTLER_HOME = "$PWD\.dev-home"   # never your real data home
$env:WIDGETBUTLER_KEY_PROVIDER = 'file'     # dev master key in .dev-home, not Credential Manager
$env:WIDGETBUTLER_BOOTSTRAP_TOKEN = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
pnpm --filter @widgetbutler/core dev        # node --watch src/main.ts
```

Core binds a free port on `127.0.0.1` and writes it to `<home>\core.json`. Only `/v1/health` is open; everything else needs a bearer token, such as the bootstrap token above:

```powershell
$port = (Get-Content .dev-home\core.json | ConvertFrom-Json).port
irm "http://127.0.0.1:$port/v1/health"
irm "http://127.0.0.1:$port/v1/auth/whoami" -Headers @{ Authorization = "Bearer $env:WIDGETBUTLER_BOOTSTRAP_TOKEN" }
```

## Environment

| Variable                       | Default                       | Meaning                                                                                                                                                                               |
| ------------------------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WIDGETBUTLER_HOME`            | `%LOCALAPPDATA%\WidgetButler` | Data home: database, logs, blobs, backups, `core.json`. Must be absolute.                                                                                                             |
| `WIDGETBUTLER_PORT`            | `0` (any free port)           | Port on `127.0.0.1`.                                                                                                                                                                  |
| `WIDGETBUTLER_LOG_LEVEL`       | `info`                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. Logs go to `<home>\logs\core.log` and stdout.                                                                                   |
| `WIDGETBUTLER_LIFELINE`        | `none`                        | `stdin`: exit when stdin closes. The shell sets it, so core dies with the shell.                                                                                                      |
| `WIDGETBUTLER_DEV_ORIGINS`     | none                          | Extra allowed browser origins, comma-separated, loopback only (for example the Vite dev server).                                                                                      |
| `WIDGETBUTLER_LEGACY_ROOT`     | none                          | The v0.1 checkout. Without it, importers and the forward bridge are off.                                                                                                              |
| `WIDGETBUTLER_KEY_PROVIDER`    | `keyring`                     | Where the master key lives: `keyring` (Windows Credential Manager, one entry per data home) or `file` (`<home>\dev-master.key`, dev and tests only).                                  |
| `WIDGETBUTLER_BOOTSTRAP_TOKEN` | none                          | An admin token, at least 32 characters, held in memory only. The shell generates one at each start. Core removes it from its environment once read, so nothing it spawns inherits it. |

## Secrets and tokens

- **Secrets** (ADR-0004):
  - each one is AES-256-GCM encrypted in the `secrets` table, with the master key in Credential Manager;
  - only core decrypts them, and every known value is masked in the logs;
  - `importLegacySecrets()` copies v0.1's Claude, Telegram and Hue secrets, and never the rotating Ring or WHOOP tokens.
- **Tokens** (ADR-0005):
  - `wb_…` tokens, stored as SHA-256 hashes in `tokens`, with scopes (`admin`, `plugin:<id>`, `plugin:*`);
  - admin tokens manage them at `/v1/auth/tokens`, and `/v1/auth/whoami` says who a token is.

## Layout

| Path                                 | What                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------ |
| `src/main.ts`                        | Process entry: config, start, signals, stdin lifeline                    |
| `src/core.ts`                        | `startCore()`: dirs, logger, HTTP server, `core.json`; used by tests too |
| `src/config.ts`                      | Environment parsing (zod)                                                |
| `src/paths.ts`                       | Every location, derived from the data home                               |
| `src/log.ts`                         | pino logger with redaction, startup log rotation                         |
| `src/core-file.ts`                   | Atomic `core.json` write, read and remove                                |
| `src/http/app.ts`                    | The Hono app and its routes                                              |
| `src/http/middleware/host-origin.ts` | Only our own Host and Origins get through                                |
| `src/db/client.ts`                   | Opens SQLite (`node:sqlite`, WAL) with Drizzle on top                    |
| `src/db/migrate.ts`                  | Applies migrations per owner, refuses newer or edited ones               |
| `src/db/backup.ts`                   | Online backups and retention                                             |
| `src/db/schema/core.ts`              | Core's own tables                                                        |
| `migrations/core/`                   | Generated SQL migrations (never edit a merged one)                       |
| `test/`                              | Vitest: unit tests, `app.request()` tests, and real-process tests        |

## Database

- One SQLite file, `<home>\widgetbutler.db`, in WAL mode. It is the source of truth (ADR-0003).
- **Changing the schema:**
  1. Edit `src/db/schema/core.ts`.
  2. Run `pnpm --filter @widgetbutler/core db:generate --name <what-changed>`.
  3. Commit the new folder under `migrations/core/`.
- **Applying migrations:** at startup, core applies pending migrations, each in its own transaction, and records it with a checksum in `_migrations`.
- **What core refuses:** a database that has migrations this version doesn't know (it was written by a newer app), and a merged migration that was edited afterwards.
- **Backups:**
  - core backs up an existing database before migrating it;
  - `runScheduledBackup()` keeps 7 daily, 4 weekly and 5 pre-migration copies in `<home>\backups\`, and never prunes manual backups;
  - the nightly schedule arrives with the job scheduler.
