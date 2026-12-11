# 0093. Presence is decommissioned, and the Find My helper with it

- Status: Accepted (2026-12-11: the owner asked for Presence to be decommissioned)
- Date: 2026-12-11
- Deciders: the owner ("presence can be decommed because it wasnt nicely working have to keep signing into apple id and i dont think it was actually tracking location"); drafted by Claude from that ask and the code as built
- Supersedes: [0084](0084-find-my-in-presence.md) and [0087](0087-presence-home-or-away.md). Supersedes in part [0088](0088-a-rule-can-ask-a-portal-about-now.md): Presence's check `presence.now` in decision 9; the other checks and the rest of 0088 stand. [0036](0036-what-silas-may-sense.md) and [0077](0077-consent-by-class.md) have no decision of Presence's alone and stand: the amendments 0087 made to 0036 for Presence end with it, and the rules for a sense hold for any sense to come.

## Context

The Presence portal (`plugins/presence`, #508 of O17, then O45 and O46) said whether the owner was home or away from the owner's phone seen on the home Wi-Fi. A search the owner started in its body found the phone's hardware address and kept it as a secret; a job looked for it every minute, swept the hub's own network when the router had moved it, and turned no sighting for the away time into `presence.left`. One Apple sign-in, through a pinned Python helper the desktop build staged as `findmy\` (pyicloud), listed the owner's own Apple devices with their battery, when each was located and a Play sound button, read only while the owner looked ([0084](0084-find-my-in-presence.md), [0087](0087-presence-home-or-away.md)). A daily job kept that session alive. Silas read `presence.status`, a rule could ask the check `presence.now` ([0088](0088-a-rule-can-ask-a-portal-about-now.md)), and Lights' rule builder offered "someone home or nobody" from it.

A check of the real home on 2026-12-11 found Presence switched on since 2026-12-03 with no arrival or departure recorded and no sighting of the phone kept, its Apple sign-in ended by Apple on 2026-12-08, and no automation, light rule, nudge or master value that named it.

The owner then asked for Presence to be decommissioned: the Apple sign-in kept asking to be done again, and they doubted it tracked where they were. Gone from the app, not only switched off.

## Decision

1. **The Presence portal is gone from the build.** Its plugin folder, its widget and body, its actions, events (`presence.updated`, `presence.arrived`, `presence.left` and the retained `presence.state`), jobs, its check `presence.now` and Silas's tool `presence.status` go, with its line in core's default clusters for the console, and Lights' rule builder loses "someone home or nobody".
2. **The Find My helper goes.** The Python program, its pins and lock, the scripts that lock and stage it, and the `findmy\` folder `pnpm desktop build` staged beside `node.exe`. The first build without it is a full install, since a file outside `core\` differs, so the install's swap takes `findmy\` out of the installed app; `<install>.prev` keeps it until the install after.
3. **What was stored stays.** Presence's tables (`presence_changes`, `presence_sightings`, `presence_settings`), its rows in the migration ledger, its switch, its master values, its `may` levels and its secrets stay in the data home, unread: `presence.devices`, the named phone's hardware address, and `presence.apple-phone`, the Apple session, where one is still stored (Presence deletes the session when Apple ends it, as Apple did on 2026-12-08). Deleting any of it is the owner's call. `cli secrets list` names the secrets; no `cli` command deletes one today (`cli secrets set` only replaces a value), so deleting them needs a command of its own first. [docs/install.md](../install.md) says what else stays on the machine.
4. **Core clears only its own rows that would still act**, as [0074](0074-retired-portals.md) and [0091](0091-amazon-is-decommissioned.md) did: a core migration deletes its jobs' scheduler rows (every `presence.*` job, the first Find My build's too) and takes its id out of the console's kept bodies, glance tiles and kept places.
5. **A rule that names Presence fails soft.** An automation that names one of its actions, events or its check stays saved, never runs and says why in the hub, as for any portal that is gone. A light rule that holds a `presence.now` condition stays saved, never runs and shows why in Lights, until the owner saves it again, which drops the condition.
6. **The general parts stay.** The `activity` class stays in the SDK and in the consent grid with no portal declaring it, as 0074 decision 8 kept it: it is about where the owner is and what the owner is doing, not about one portal. `ctx.dropRetained`, which Presence's "Delete everything" used, stays in the SDK and core with their tests ([0036](0036-what-silas-may-sense.md) decision 4).

## Consequences

- Silas can no longer say whether the owner is home, and no rule can run on leaving or coming home. The real-model eval drops Presence's scenarios.
- Less ships: no Python runtime and no packages in the stage, no program that holds an Apple session, and nothing that sweeps the home network.
- The hub holds no Apple sign-in. A stored session, if one were left, signs in to nothing until the owner deletes it.
- Presence back, or any other way to know whether the owner is home, would be a new portal and a new ADR; the search, the sweep and the helper are in this repository's history, and the old tables are there to read.

## Alternatives considered

- **Switch the portal off in the owner's home only.** Not taken: the owner asked for it gone, and an off portal still ships its code, its jobs, its check and, here, a Python runtime in every build.
- **Keep home or away from the Wi-Fi and drop only the Apple part.** Not taken: the owner asked for the portal gone and doubted it tracked them, and the real home recorded no arrival or departure in eight days of being on.
- **Drop the tables and delete the secrets in a migration.** Not taken: deleting the owner's data is the owner's call, and tables nobody reads cost nothing.
