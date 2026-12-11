# 0036. What Silas may sense, and how it is kept

- Status: Accepted 2026-11-22 (the owner said yes that day to the first thing Silas reads from a sense, home or away and the day's PC time as summaries (#1083), and left the rest of this call to the session; proposed 2026-11-16, from the owner's wish that Silas knows where the owner is and what the owner is doing; it moves to Accepted on the owner's OK, before the first sense is built); superseded in part by [0074](0074-retired-portals.md) (the PC activity sense and its sample route)
- Date: 2026-11-16
- Deciders: Benny (owner: Silas should know where the owner is and what the owner is doing, so it can suggest automations and act on them); drafted by Claude from #507 and the O17 design
- Amends: [0020](0020-data-and-database-rules.md) (the class list, rule 8) and [0024](0024-telegram-door-holds.md) (a shared location gets an answer)
- Amended in part by: [0087](0087-presence-home-or-away.md), for Presence. Decision 2: one owner-only answer holds a device's coordinates, for the body's Map link, and nothing keeps them. Decision 3: the set-up search holds other devices' addresses in memory until it ends, and keeps none. Decisions 6 and 7: places are removed, so no sense reads a location shared on Telegram and the core-only action has no user. Presence is decommissioned ([0093](0093-presence-is-decommissioned.md), 2026-12-11): the amendments to decisions 2 and 3 end with it, decisions 6 and 7 still have no user, and the rest of this record stands for any sense to come.
- Records: #507, the first issue of O17 "Silas's senses". The senses after it are presence (#508), places from a shared location (#509), PC activity (#510) and the lights portal's motion sensors and buttons (#511).

## Context

The owner wants Silas to notice where the owner is and what the owner is doing: home or away (a phone seen on the home network), a place reached (a location shared over Telegram), the PC in use or idle and which app is in front, and motion or a button in a room. This is the most personal data the hub will hold. A store of coordinates, device addresses and window titles describes a life hour by hour, and says when the home is empty. None of the rules for it exist yet:

- **Classes.** [0020](0020-data-and-database-rules.md) rule 8 has five sensitivity classes: `general`, `health`, `finance`, `media` and `secret`. None of them is about where the owner is or what the owner is doing. The catalog has no `class` field yet (#106), and #112 will decide, per class, what may go to the AI and to which door.
- **The daily summary.** `mayGoToAi()` in `apps/core/src/daily/summary.ts` lets a daily line go to the AI only while its `class` is null. Core's own nudges line (#146, `apps/core/src/daily/nudges.ts`) carries `health`, so it already stays out; no portal declares a class yet.
- **Events.** [0026](0026-portals-talk-through-core.md), "Events are contracts": a named event carries ids, kinds, counts, times and state, never personal values. The bus keeps the latest event of each retained topic in memory (`apps/core/src/events/bus.ts`), and `/v1/events` streams events to the widgets.
- **Calls.** `PluginHost.call()` (`apps/core/src/plugins/host.ts`) knows six caller kinds: `plugin`, `automation`, `nudge`, `http`, `assistant` and `telegram`. No action is closed to all of them. `call_audit` keeps metadata only, never a call's input or output.
- **Telegram.** [0024](0024-telegram-door-holds.md), "Every update gets an answer": a location gets "type it out instead" (`unreadLine()` in `apps/core/src/telegram/kinds.ts`), and an edit without words, such as a live location moving, gets nothing. Core's Telegram journal (`apps/core/src/telegram/journal.ts`) writes each update's whole payload, a location's coordinates included, before handling it, and clears the payload once the update is done.
- **Location today.** `OwnerLocation` (`packages/sdk/src/profile.ts`) is rounded to one decimal place, is admin-only, and only automations' sun triggers use it. No places, presence or PC activity exist.
- **Setup.** `needsSetup()` and `PORTAL_STATES` (`ready`, `needs-setup`, `failing`) in `packages/sdk/src/status.ts` give a portal the step it shows until the owner sets it up.
- **Keeping.** `core.auditTrim` (`apps/core/src/jobs/core-jobs.ts`) keeps call audit rows and automation runs 30 days and tracked nudge runs 400 days; `core.proposals` keeps proposal history 400 days. #105 plans 400 days for timeline events.
- **Copies.** `core.backup` snapshots the whole database, encrypted, hourly when something changed, into the backup folder the owner picks, which may be a synced cloud folder ([0021](0021-encrypted-backups-recovery-key.md)). A folder keeps 24 hourly, 7 daily, 4 weekly and 5 pre-migration snapshots; manual and pre-restore snapshots stay until deleted (`apps/core/src/backup/snapshot.ts`). Plain copies (`apps/core/src/db/backup.ts`) stay in the data home.
- **Switches.** A portal's per-home switch takes effect when core restarts, a few seconds after the change (`apps/core/src/http/routes/plugins.ts`).

The lights portal's motion and button events (#511, `plugins/hue/contract.ts`) have merged: `hue.motion { sensorId, at }` and `hue.buttonPressed { sensorId, button, at }`, from the bridge's own sensor state, with no reading kept.

## Decision

**1. A sense is a portal, or part of one, that is off until the owner sets it up.**

- A sense reads where the owner is or what the owner is doing. It has its own per-home switch, off in every home, and shows the `needs-setup` step until the owner has set it up and switched it on.
- Nothing is collected while the sense is off or paused. Every job, service and listener of the sense, and the core-only action in decision 6, reads the sense's current on and pause state before each write and each publish, not only when a run starts, so neither waits for the restart a portal switch brings. A reading that arrives while the sense is off or paused is dropped unread, not queued.
- Switching a sense on and resuming it after a pause are the owner's alone: the hub's Settings or the owner's `cli`. No door, automation, nudge, portal or Silas tool can switch one on or resume it, and the pause is no setting or action they can write.
- No sense uses AI at run time, and no context of a sense is given AI. Rules decide: a radius, a time without a sighting, the owner's own list of apps and groups.

Why: the owner has not agreed to any collection until the owner switches it on, and data that was never collected can't leak. A rule can be read and checked; asking the AI would send the raw reading to it.

Motion sensors and buttons (#511) are derived signals that fit decision 3 as they are: the bridge reduces them to a sensor id and a time, and the lights portal keeps no reading. When #112 gives events a class, theirs is `activity`. Whether they need a switch and a pause of their own, apart from the lights portal's, is open for the owner; until then they ride the lights portal's switch.

**2. A sixth class, `activity`: where the owner is and what the owner is doing.**

- `activity` joins [0020](0020-data-and-database-rules.md) rule 8's list. Every table a sense keeps, its events, its daily line and its tool results are `activity`.
- #112's default for it is the opposite of the other classes: an `activity` line or tool result never goes to the AI until the owner allows that class. Today `mayGoToAi()` already keeps any classed line out, so a sense's daily line, marked `activity`, stays out with no change to core. Until #112 lands, a sense offers Silas no tool.
- **Raw readings never leave the sense's own tables,** for any destination: not to the AI, a log, an event (`<id>.updated` included), an alert, a door, another portal, an automation, a nudge, `ctx.exports` or an export folder ([0013](0013-database-is-the-only-copy.md)). No action returns a raw reading's value, since actions are open to other callers ([0026](0026-portals-talk-through-core.md)). Logs name ids, counts and times only, and an error by its kind.
- The only copies of a raw reading are core's encrypted backups (see Consequences) and an export the owner asks for ([0020](0020-data-and-database-rules.md) rule 12).

Why: location and app use are neither `health` nor `general`. They show routines and when the home is empty, and the harm of a leak is of its own kind. A class lets #112, the catalog (#106) and every door treat them as one thing.

**3. Raw readings are kept a day at most; derived rows 400 days.**

- **Raw readings** are kept only as long as the sense needs them to derive an event, and never longer than 24 hours. A raw reading is what the sense saw: a coordinate, a device address seen on the network, an executable name, a window title. A sense keeps no track: no history of coordinates, no list of every app in front. A reading about anything the owner did not name (another device on the network, a guest's phone) is dropped unread.
- **Derived events** carry ids, times, numbers, switches and enums only ([0026](0026-portals-talk-through-core.md)'s rule), never a coordinate, a place's label, an app's name or a window title. An id names a row in the sense's own tables (`placeId`, `appId`); the label stays in that row, as the owner's setting.
- **Derived rows** (arrivals, departures, spans of app use by group) are kept 400 days, then pruned.
- **How a prune runs.** Each sense ships a scheduled job, as `core.auditTrim` does, that runs at least hourly and deletes raw rows older than 24 hours and derived rows older than 400 days. A late or failed prune never stretches the limit: the sense's reads ignore raw rows older than 24 hours, and a prune that fails puts the sense in `failing`.

Why: every question the senses exist for (home or away, at a place or not, how long in focus apps today, when the owner usually leaves) is answered by derived rows. A day of raw readings is enough to settle a jittery fix or a sleeping phone. 400 days matches nudge history and #105's timeline, so a routine can be compared with the same time last year.

**4. Every sense can be seen, deleted and paused.**

- **Show what is kept:** the sense's widget or the hub shows its derived rows, and its raw readings by count and oldest and newest time, never their values (decision 2).
- **Delete everything** removes the sense's raw and derived rows, any blob it holds, its retained events on the bus and its lines in `daily_summary`. It does not touch the sense's settings (device addresses, places, app lists) or its switch. It is the owner's alone, in the hub, with a confirm. It does not reach the copies core keeps on its own clocks, which hold no raw reading: `call_audit` and `automation_runs` (metadata, 30 days), proposals (400 days) and backups (see Consequences).
- **Pause** stops collection at once, by the switch check in decision 1. It keeps what is already kept; delete is separate. A paused sense publishes no new event.

Why: the owner should never have to trust a description of what is held. Seeing it, wiping it and stopping it are each one step, and settings survive a delete so the owner doesn't set the sense up again.

**5. Nothing personal in code.** Device addresses, place labels, coordinates and app lists are the owner's settings or secrets (a device address is a secret), kept in the data home. Code, tests, docs and examples use invented values only: `Place A`, `Device A`, `App A`, latitude 0 and longitude 0.

Why: the repository is to be public, and the senses' settings are the owner's life.

**6. Core hands raw readings to a sense by a core-only action, never by event.**

- **What makes an action core-only:** it is declared `internal: true`, and `PluginHost.call()` refuses it unless a caller is given and its kind is `core`, a kind added with it (a call with no caller is refused too). It is refused before its input is read, and answered as an unknown action. So no door (the hub's action route, the command bar, Telegram), no portal's `ctx.call`, no automation, no nudge and no Silas tool can call it. It is never a tool, never an automation's action choice and never listed by `/v1/actions` or in the hub.
- Only core's own code calls it, with caller kind `core`: the Telegram door's location handler, and the core route the shell posts PC samples to, behind a token only the shell's own process holds, never a window's or a widget's. A check fails on any other use of the `core` kind.
- An event beside the call may say that something came in (a time), never what.
- #509 or #510, whichever merges first, builds the field and the check; this ADR builds nothing.

Why: an event fans out to every listener, every automation's condition and the widgets' stream, and a retained one stays in memory. A coordinate there is a coordinate everywhere. A call reaches one portal, and its input is never audited.

**7. Telegram: a shared location gets an answer when the sense that reads it is on.**

- In the owner's chat only, the owner's own location (static or a live share, not forwarded) goes to the sense that reads it (places, #509) by the core-only action in decision 6, and gets that sense's answer. The answer names no coordinate. Whether it may name a place's label is #112's call for `activity` on the Telegram door; until then it names none. A live share gets one answer when it starts, never one per update.
- A forwarded location or a venue is not where the owner is: it gets today's line.
- With that sense off or paused, today's line stays ("type it out instead"), and the location is dropped unread: nothing is stored and nothing is passed on.
- Core's Telegram journal keeps only that a location or venue was there, never its fields, whether the sense is on or off. #509 builds this.

Why: a message the owner sends deserves an answer ([0024](0024-telegram-door-holds.md)), and sharing a location must not switch a sense on.

## Consequences

- **Easier:** each sense issue (#508 to #511) starts from fixed rules for its switch, its tables' class, its events' fields and its prunes, and the reviews check against them.
- **Harder:** a sense needs a prune job, a "show what is kept" view, a delete and a pause before it ships, and its widget can't take labels from its events.
- **Backups.** A raw reading under 24 hours old is in the next hourly snapshot, encrypted, and can carry on into a daily and a weekly one, so it lives as long as those snapshots: about five weeks for the rotating kinds, and until deleted for a manual or pre-restore snapshot. Delete everything does not reach into backups. Open for the owner: keeping `activity` tables out of snapshots, or delete saying which snapshots still hold them.
- **The daily summary.** `daily_summary` keeps a finished day's lines with no prune today; delete everything reaches a sense's lines there (decision 4), built with the first sense that has a daily line.
- **To build with the first sense:** the `internal` field and the `core` caller kind (#509 or #510), the journal keeping no location's fields (#509), a way to drop a retained event from the bus (#508, the first sense that retains one), and the `activity` class in the catalog (#106) and in #112's choices.
- **Revisit** if the owner wants a location history, if a sense truly needs a raw reading for more than a day, or if #112 lands with a different shape for class defaults.

## Alternatives considered

- **Keeping raw readings longer** (a week, or for good, to derive new things later). Lost: a store of coordinates and window titles is the most valuable thing the hub could leak, it rides in every backup for weeks, and derived rows already answer what the senses are for. A new kind of derived row starts from the day it is built.
- **A location as an event payload** (`presence.fix { lat, lon }` on the bus). Lost: every listener, automation and widget stream would see it, the bus would retain it, and an automation could forward it. The core-only action carries it to the one portal that needs it.
- **Senses on by default,** collecting from install so the first suggestions come sooner. Lost: the owner has not agreed to any collection, a reading taken before consent can't be untaken, and other features that hear or see the owner are off by default too ([0028](0028-voice-notes-become-text.md)'s transcriber).
