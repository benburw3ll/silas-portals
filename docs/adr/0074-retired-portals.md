# 0074. The PC activity portal is retired

- Status: Accepted (2026-11-27: the owner asked for it to be decommissioned)
- Date: 2026-11-27
- Deciders: the owner (asked to decommission PC activity); drafted by Claude from that ask and the code as built
- Supersedes in part: [0036](0036-what-silas-may-sense.md): the PC activity sense (#510) and, in decision 6, the core route the shell posted PC samples to. The rest of 0036 stands.

## Context

The PC activity portal (`plugins/activity`, #510) was a sense under [0036](0036-what-silas-may-sense.md). A thread of the shell read the foreground app's executable name, the session lock and the time since the last input every 15 seconds, and sent them to core's `PUT /v1/activity/sample` under a token of its own (scope `activity`). Core handed each sample to the portal through its internal `activity.sample`, the one place besides the Telegram location handler that calls as `core`. Silas read one summary from it: the day's minutes by the owner's app groups.

On 2026-11-27 the owner asked for it to be decommissioned: gone from the app, not only switched off in one home.

The console's own focus check (`show_bar` in `scene.rs`) reads the time since the last input through the same Win32 call the sampler used.

## Decision

1. **The portal is gone from the build.** Its plugin folder and widget, the shell's sampler thread, core's sample route and the `activity` token scope are removed. A token that still names the scope reaches no route.
2. **What it stored stays.** Its tables, their rows in the migration ledger, its switch and its master values stay in the data home, unread. Deleting them is the owner's call. Core applies only the migrations of the portals it ships and reads no switch, `may` level or master row of a portal it doesn't run, so a home that holds them boots as before.
3. **The console keeps its idle check.** `win/idle.rs` keeps the one Win32 read it needs, the time since the last input. The reads of the foreground app, its title and the session lock are gone.
4. **The `activity` class stays.** The presence portal's tables are `activity` (0036 decision 2): the class is about where the owner is and what the owner is doing, not about this portal.

## Consequences

- Silas can no longer say how long the PC was used today, and the real-model eval drops its scenario.
- The `core` caller kind (0036 decision 6) has one user left: the Telegram location handler.
- PC time back would be a new portal and a new ADR. The old tables are there to read if the owner wants their history.

## Alternatives considered

- **Switch it off in the owner's home only.** Not taken: the owner asked for it gone, and an off portal still ships its code, its route and its token scope.
- **Drop its tables in a migration.** Not taken: deleting the owner's data is the owner's call, and tables nobody reads cost nothing.
