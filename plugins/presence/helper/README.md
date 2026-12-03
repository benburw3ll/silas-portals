# The Find My helper

The Python program that does Presence's Apple part (ADR-0084 decision 4, #1373). Presence starts it on the first request (`server/apple/process.ts`) and speaks JSON lines with it: a request per line on stdin, an answer per line on stdout. The answers' shapes and the error kinds are in `server/apple/helper.ts`.

- **Ops:** `version` and `selfTest` (both offline), `signIn`, `submitCode`, `devices` (every device of the signed-in account's own, with its name, kind, battery and last location, through pyicloud), `playSound` (Apple's sound on one of them), `touch` (restores the session and answers it refreshed, reading no device), `itemReports` (the items account, through FindMy.py, until #1409 removes it).
- **The owner's own devices only** (ADR-0086 decisions 4 and 5): Find My is asked without the family (`with_family=False`), so a family member's device is never listed or played. `devices` asks Apple to locate the devices once, when the owner looks; `playSound` refuses an id that isn't one of the account's own (`bad-answer`) and a device that can't play a sound (`unsupported`) before Apple is asked to play. It never shows a message, enters lost mode or erases.
- **Keeps nothing:** a session is opaque text it makes and reads (the Apple ID and the library's state, never the password). Core gives each helper a temp folder of its own and removes it once the helper has ended, however it ended; a cookie folder inside it is deleted after the request too, and one core couldn't remove goes at a later helper's start. A sign-in waiting for its code stays in the helper's memory for 10 minutes at most, without the password: pyicloud holds it as a live connection, which can't be rebuilt from text.
- **A mistyped code:** a refused code answers `apple-refused` and keeps the sign-in for another, three refused codes in all; an outage (`apple-failed`) keeps it without counting. A code for a sign-in the helper no longer holds answers `gone`: the owner starts again.
- **The items' sign-in is off** (`ITEMS_SIGN_IN = False`): FindMy.py 0.10.2 can't sign a new account in (its issue 286, fix unreleased), and nothing stages Apple's anisette libraries yet. `signIn` for `items` answers `unsupported` before anything reaches Apple. Turning it on is a pin bump, the libraries staged by hash, and the flag.
- **Quiet:** stdout carries protocol lines only, logging is off, and core drops stderr unread.

## Files

- `main.py`: the helper.
- `requirements.in`: the direct pins. `requirements.lock`: every package with its hash, written by `node scripts/findmy-lock.ts` (by hand, when a pin changes; it refuses a wheel uploaded, or a Python published, under 3 days ago).
- `pins.json`: the Windows embeddable Python and the pip wheel that installs the lock, each with its URL and SHA-256.

## Build and run

`pnpm desktop build` stages `apps/desktop/dist/findmy/` (`python\`, `site-packages\`, `helper\`) and fails unless the staged helper answers `version` and `selfTest` with the network off. `selfTest` runs only with the network off: it proves the pinned pyicloud's errors still read as the right kinds, that `devices`, `playSound` and `touch` with a synthetic session answer `apple-failed` (an outage, never `apple-refused`, which would delete the owner's session), and, against a stub in place of Apple, that the list asks without the family and locates once and that `playSound` refuses an id outside the list. To stage it alone:

```powershell
node scripts/findmy-stage.ts <folder>
```

Downloads come only from python.org and PyPI, into `%LOCALAPPDATA%\silas-portals-build\findmy` (or `SILAS_FINDMY_CACHE`), checked against their pins each time. The installed app finds `findmy\` beside the `node.exe` that runs core, and uses it whenever it is there: no variable picks another Python. Only where there is none, as in dev, set `SILAS_FINDMY_PYTHON` to a staged `findmy\python\python.exe`: core then runs this folder's `main.py` with it.
