# @widgetbutler/core

The headless TypeScript service that owns all of WidgetButler's behaviour and data. The design is in [docs/ARCHITECTURE.md](../../docs/ARCHITECTURE.md), and the decisions behind it in [docs/adr/](../../docs/adr/README.md).

## Run it in development

From the repo root, in PowerShell:

```powershell
$env:WIDGETBUTLER_HOME = "$PWD\.dev-home"   # never your real data home
pnpm --filter @widgetbutler/core dev        # node --watch src/main.ts
```

Core binds a free port on `127.0.0.1` and writes it to `<home>\core.json`:

```powershell
$port = (Get-Content .dev-home\core.json | ConvertFrom-Json).port
irm "http://127.0.0.1:$port/v1/health"
```

## Environment

| Variable                   | Default                       | Meaning                                                                                             |
| -------------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------- |
| `WIDGETBUTLER_HOME`        | `%LOCALAPPDATA%\WidgetButler` | Data home: database, logs, blobs, backups, `core.json`. Must be absolute.                           |
| `WIDGETBUTLER_PORT`        | `0` (any free port)           | Port on `127.0.0.1`.                                                                                |
| `WIDGETBUTLER_LOG_LEVEL`   | `info`                        | `fatal`, `error`, `warn`, `info`, `debug` or `trace`. Logs go to `<home>\logs\core.log` and stdout. |
| `WIDGETBUTLER_LIFELINE`    | `none`                        | `stdin`: exit when stdin closes. The shell sets it, so core dies with the shell.                    |
| `WIDGETBUTLER_DEV_ORIGINS` | none                          | Extra allowed browser origins, comma-separated, loopback only (for example the Vite dev server).    |
| `WIDGETBUTLER_LEGACY_ROOT` | none                          | The v0.1 checkout. Without it, importers and the forward bridge are off.                            |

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
| `test/`                              | Vitest: unit tests, `app.request()` tests, and real-process tests        |
