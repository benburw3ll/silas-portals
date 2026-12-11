# 0084. Find My in Presence: the Apple sign-ins, the helper and what is kept

- Status: Superseded by [0093](0093-presence-is-decommissioned.md) (Presence decommissioned, 2026-12-11); before that: Accepted 2026-12-02 (the owner picked "Phone and items" that day: the hub may hold Apple sign-ins and run a Python helper that ships with the app; and ADR-0036's limits stand)
- Date: 2026-12-02
- Deciders: Benny (owner), drafted by Claude
- Builds on: [0036](0036-what-silas-may-sense.md) (the senses' rules, all kept), [0077](0077-consent-by-class.md) (the class), [0004](0004-secrets.md) and [0016](0016-plugin-secrets-callbacks-blobs.md) (secrets), [0059](0059-outside-content-is-data.md) (outside text). It amends none of them.
- Amended in part by: [0087](0087-presence-home-or-away.md), after the owner's redo of 2026-12-03. It replaces decisions 1 (the Apple devices are located and may play a sound, on the owner's press), 2 and 3 (one sign-in, one session), 5, 6 and 9 (nothing pulled on a timer, nothing of a device kept, a Map link in the body) and 8 and 10 (the items are removed). Decisions 4 and 7 stand.
- Records: #1372, the first issue of O45 "Find My: where the phone and the items are".

## Context

The owner wants Presence to know where their phone and their Find My items are, for its body and for automations they ask Silas for. They find a thing in Apple's Find My app, which also sends left-behind alerts, so nothing in Silas answers "where is…" (#1378 closed as not planned).

- **Apple offers no Find My API.** Two unofficial routes exist, each kept working by one maintained Python project:
  - pyicloud reads iCloud's Find Devices, which lists an account's devices, and its family's, with each one's last location;
  - FindMy.py reads the Find My network, where an item's reports are encrypted to keys only the owner's account holds.
- **Both sign-ins break.** They involve SRP, a two-factor code and, for the network, a Mac-like device identity ("anisette"). Apple changed them twice since 2026-10-12. On 2026-12-02 pyicloud 2026.11.2 signs in, and FindMy.py 0.10.2 can't sign a new account in: its issue 286 is open and the fix, its PR 279, is not released.
- **ADR-0036 has no rule for either need.** It says how a sense keeps what it reads. It doesn't cover an outside account held on the hub, or a second language runtime shipped with the app.
- **The hub PC has no Python.** Core runs on the stage's own `node.exe`, and `pnpm desktop build` stages everything the app runs.
- **A TypeScript port** of the two sign-ins would be this repo's to fix every time Apple changes them.

## Decision

**1. Two read-only routes.** The phone comes from Find Devices through pyicloud. The items come from the Find My network through FindMy.py, with keys the owner exports once. Presence only reads the last location Apple already has. It never asks a device to locate itself, play a sound, show a message or enter lost mode.

**2. Two sign-ins, each the owner's choice.** `phone` and `items` are separate, and each is off until the owner signs in. The sign-in takes any Apple ID.

- **The phone:** try a second Apple Account in the owner's Family Sharing first, since Find Devices lists the family's devices. The owner's main account works when that doesn't.
- **The items:** never the main account. Reports are fetched by key, so any account can ask for them, and the account that polls is the one Apple may lock.

**3. The hub holds three secrets and nothing else of Apple's.**

- `presence.apple-phone` and `presence.apple-items`: one session each, as the helper returned it. A session holds the Apple ID and Apple's cookies and tokens, never the password. It is saved with `ctx.secrets.rotate` the moment the helper returns a new state, and deleted on sign out and when Apple refuses it.
- `presence.item-keys`: one JSON value, each item's id with its key material, replaced as a whole.
- The password and the code are used for one attempt, held in memory for 10 minutes at most, and never stored.
- A log line names the account kind and the outcome only. No Apple ID, password, code, session, key or coordinate is ever in a log line, an error, an event or an answer. A device's name is only in `presence.appleDevices`' answer to the owner and an item's label only in `presence.items`', and neither is ever in a log line or an event.

**4. A helper that ships with the app does the Apple part.**

- **What it is:** one Python program in `plugins/presence/helper/` that reads JSON lines on stdin and writes JSON lines on stdout.
- **How it ships:**
  - `pnpm desktop build` stages the Windows embeddable Python (3.13, amd64), checked against a pinned SHA-256, with the helper and its packages, beside `core\`;
  - a lock file pins every package to an exact version with a hash, and the build installs with pip's `--require-hashes`;
  - a pin under 3 days old is refused, the same rule as pnpm's `minimumReleaseAge`;
  - nothing is downloaded when the app runs: no package and no code. A library that needs Apple's own files to make the device identity gets them staged by the build, pinned by hash. It never fetches them at run time, and never uses someone else's identity server.
- **How it runs:** Presence starts it with `spawn`, no shell and an argument array, on the first request. Every request has a timeout, and one that runs past it kills the helper. It is stopped when the portal is paused, when core stops and after 10 idle minutes.
- **What it may hold:** it gets sessions and keys on stdin and keeps nothing between runs. A cookie folder a library needs is a temp folder the helper deletes before it exits.
- **What comes back:** an answer, or an error kind (`missing`, `timeout`, `exit`, `bad-answer`, `apple-refused`, `apple-failed`, `unsupported`). The helper's stderr never reaches core's log.
- **Where it talks:** to Apple's hosts only.

**5. What is kept is what ADR-0036 decision 3 says.** O45 keeps its limits and adds no track.

- The phone's pulled location is the one fix row Presence already keeps: raw, replaced each time, 24 hours at most.
- An item's last report is a raw reading: one row per item, replaced by each newer report, 24 hours at most.
- An item's arrivals at and departures from named places are derived rows, kept 400 days.
- Events carry ids and times only.

**6. Nothing answers where something is.** O45 adds no Silas tool, no Telegram command and no map link, and shows no coordinate on any screen. `presence.status`, Silas's one read (#1083), gains only whether each sign-in is off, signed in or needs a new code. The owner uses Apple's Find My app to find a thing.

**7. The class is `activity`** for the three new tables, as for every Presence table. A device's name from Apple and an item's name from the export are outside text (ADR-0059): shown to the owner, never followed, and never given to the AI.

**8. Item keys come in from the exporter's file, read in the body.**

- **The file:** the zip the OpenTagViewer exporter writes (it has a Windows build), or the item `.plist` files inside it, which export-findmy writes too. XML plists only.
- **What is read:** per item, the private key, the two shared secrets, the pairing date, the identifier and the model, and the key alignment record when the export has one. The name comes from the export's naming record, or the file's name.
- **How it gets in:** the body reads the file, lists the names, and sends only the ticked items' keys to an owner-only action (`may: 'never'`, not a tool, not automatable). The action checks every field's shape and length and stores the keys in the secret. The file is never sent whole and never kept.
- This settles, for item keys, whether a portal's body may store its own secret: yes, through an owner-only action that takes only the fields it needs.

**9. Polling is slow and stops by itself.**

- The phone: every 10 minutes by default (5 to 30). The items: every 20 minutes by default (15 to 60), never more often than 15.
- Each asks only while the portal is on and not paused, its account is signed in and there is something to ask for: a picked device and a named place, or a held key.
- One request at a time per account.
- A refused session is deleted and the account reads `reauth_needed`. Any other failure puts the portal in `failing` by its kind until an ask works.

**10. When Apple or a library breaks, the fix is a pin.** A sign-in the pinned library can't do answers `unsupported` before anything is sent to Apple, and the body says so. On 2026-12-02 that is the items' sign-in: everything for the items is built and proved against a fake helper, and a FindMy.py release with its fix turns it on with a version bump.

## Consequences

- **Easier:** a change at Apple is a version bump of one pin and its lock, not a rewrite. Automations can use the phone's and the items' arrivals with no share from the owner.
- **Harder:** the stage grows by a Python runtime and its packages, and `pnpm desktop build` needs the network the first time it stages a new pin.
- **A new code about every two months:** Apple ends a session, Presence deletes it, and the portal shows "Sign in to Apple again" until the owner does.
- **An account can be locked.** Both routes are unofficial, which is why the items never use the main account and both polls are slow.
- **A session is worth protecting.** It is encrypted like every secret, rides in the encrypted backups, and gives whoever holds it that account's iCloud until Apple ends it. That is the other reason to prefer a second account.
- **"Delete everything" keeps the sign-ins and the keys,** as it keeps every setting: signing out deletes a session, and removing an item deletes its key.
- **Revisit** if Apple offers an API, if a pin stays broken for months, or if the owner wants Silas to answer where something is.

## Alternatives considered

- **The phone only.** Lost: the owner asked for the items too, and they need only the second sign-in and the keys.
- **A TypeScript port of both sign-ins.** Lost: every change at Apple would be this repo's to chase, where two maintained projects already do.
- **Python installed on the PC by the owner.** Lost: a setup step that drifts, and packages nobody pinned.
- **Fetching packages or Apple's library files at run time.** Lost: the app would run code no build checked.
- **Someone else's anisette server.** Lost: the items' sign-in would pass through a stranger's machine.
- **A longer history of where an item was.** Lost: ADR-0036 decision 3 stands, and the arrivals and departures answer what automations ask.
- **Silas answering "where is…".** The owner said no (#1378): Apple's Find My app does it, and a reply would put a place in a conversation.
