# 0074. PC activity and Gratitude are retired

- Status: Accepted (2026-11-27: the owner asked for both to be decommissioned)
- Date: 2026-11-27
- Deciders: the owner (asked to decommission PC activity, then Gratitude); drafted by Claude from those asks and the code as built
- Supersedes in part: [0036](0036-what-silas-may-sense.md): the PC activity sense (#510) and, in decision 6, the core route the shell posted PC samples to. The rest of 0036 stands.

## Context

The PC activity portal (`plugins/activity`, #510) was a sense under [0036](0036-what-silas-may-sense.md). A thread of the shell read the foreground app's executable name, the session lock and the time since the last input every 15 seconds, and sent them to core's `PUT /v1/activity/sample` under a token of its own (scope `activity`). Core handed each sample to the portal through its internal `activity.sample`, the one place besides the Telegram location handler that calls as `core`. Silas read one summary from it: the day's minutes by the owner's app groups.

The Gratitude portal (`plugins/gratitude`) was a journal of three entries a day, with AI-written prompts and a reflection. Its master shipped the want `entryBy` and the lock nudge `gratitude.entry`, one of the two goals a light rule could use ([0037](0037-rules-from-a-portals-body.md) decision 4). The fixture home the brain tests and the real-model eval run on had its entries and its light rule.

On 2026-11-27 the owner asked for both to be decommissioned: gone from the app, not only switched off in one home.

The console's own focus check (`show_bar` in `scene.rs`) reads the time since the last input through the same Win32 call the sampler used.

## Decision

1. **Both portals are gone from the build.** Their plugin folders and widgets go, and with PC activity the shell's sampler thread, core's sample route and the `activity` token scope. A token that still names the scope reaches no route.
2. **What they stored stays.** Their tables, their rows in the migration ledger, their switches, their `may` levels and their master values stay in the data home, unread. Deleting them is the owner's call. Core applies only the migrations of the portals it ships and runs nothing of a portal it doesn't ship, so a home that holds them boots as before.
3. **Core clears only its own rows that would still act** (the core migration `retired_portals`): their jobs' scheduler rows; their ids in the console's kept bodies and glance tiles, where each would hold a place the owner can't see or let go, and a kept body's saved place; and the bulbs on the gratitude entry's light rule, which nobody could see or delete any more and which core would refuse to every other rule ("that light already has a rule"). The rule's time and switches stay with the rest of Gratitude's master values.
4. **A run of `gratitude.entry` still open ends at the next tick** as dismissed, and a light it holds is released: the nudge engine already ends a run whose nudge no running portal declares.
5. **An automation that names one of their actions, events or nudges fails soft.** It stays saved, never runs, and says why in the hub ("no action … runs here"), as any automation does whose portal is gone.
6. **The weigh-in is the light rule's goal in the fixture home.** Red Light's rule there is `weight.weighIn` by 08:00, the only other shipped lock nudge, and its runs follow the fixture's weigh-ins.
7. **The console keeps its idle check.** `win/idle.rs` keeps the one Win32 read it needs, the time since the last input. The reads of the foreground app, its title and the session lock are gone.
8. **The `activity` class stays.** The presence portal's tables are `activity` (0036 decision 2): the class is about where the owner is and what the owner is doing, not about this portal.

## Consequences

- Silas can no longer say how long the PC was used or what the journal holds, and the real-model eval drops their scenarios.
- The weigh-in is the one goal that ships a lock nudge, so it is the one goal a new light rule can use until another portal ships one.
- The `core` caller kind (0036 decision 6) has one user left: the Telegram location handler.
- Either portal back would be a new portal and a new ADR. The old tables are there to read if the owner wants their history.

## Alternatives considered

- **Switch them off in the owner's home only.** Not taken: the owner asked for them gone, and an off portal still ships its code, its jobs, its route and its token scope.
- **Drop their tables in a migration.** Not taken: deleting the owner's data is the owner's call, and tables nobody reads cost nothing.
- **Leave core's rows as they are.** Not taken: a kept place, a tile or a bulb held by a portal that no longer exists can't be freed from the hub.
