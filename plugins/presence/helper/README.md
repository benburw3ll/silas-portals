# The Find My helper

The Python program that does Presence's Apple part (ADR-0084 decision 4, #1373). Presence starts it on the first request (`server/apple/process.ts`) and speaks JSON lines with it: a request per line on stdin, an answer per line on stdout. The answers' shapes and the error kinds are in `server/apple/helper.ts`.

- **Ops:** `version` and `selfTest` (both offline), `signIn`, `submitCode`, `devices` (the phone account, through pyicloud), `itemReports` (the items account, through FindMy.py).
- **Read-only:** it only reads the last location Apple already has. It never asks a device to locate itself, play a sound, show a message or enter lost mode.
- **Keeps nothing:** a session is opaque text it makes and reads (the Apple ID and the library's state, never the password). A cookie folder is a fresh temp folder, deleted after the request and at exit. A sign-in waiting for its code stays in the helper's memory for 10 minutes at most, without the password: pyicloud holds it as a live connection, which can't be rebuilt from text.
- **The items' sign-in is off** (`ITEMS_SIGN_IN = False`): FindMy.py 0.10.2 can't sign a new account in (its issue 286, fix unreleased), and nothing stages Apple's anisette libraries yet. `signIn` for `items` answers `unsupported` before anything reaches Apple. Turning it on is a pin bump, the libraries staged by hash, and the flag.
- **Quiet:** stdout carries protocol lines only, logging is off, and core drops stderr unread.

## Files

- `main.py`: the helper.
- `requirements.in`: the direct pins. `requirements.lock`: every package with its hash, written by `node scripts/findmy-lock.ts` (by hand, when a pin changes; it refuses a file uploaded under 3 days ago).
- `pins.json`: the Windows embeddable Python and the pip wheel that installs the lock, each with its URL and SHA-256.

## Build and run

`pnpm desktop build` stages `apps/desktop/dist/findmy/` (`python\`, `site-packages\`, `helper\`) and fails unless the staged helper answers `version` and `selfTest` with the network off. To stage it alone:

```powershell
node scripts/findmy-stage.ts <folder>
```

Downloads come only from python.org and PyPI, into `%LOCALAPPDATA%\silas-portals-build\findmy` (or `SILAS_FINDMY_CACHE`), checked against their pins each time. The installed app finds `findmy\` beside the `node.exe` that runs core. In dev, set `SILAS_FINDMY_PYTHON` to a staged `findmy\python\python.exe`: core then runs this folder's `main.py` with it.
