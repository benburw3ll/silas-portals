# PC activity

What the PC is used for: time in the owner's own app groups, lock and idle, as events. A sense ([ADR-0036](../../docs/adr/0036-what-silas-may-sense.md)): off in every home until the owner switches it on, and every table is class `activity`.

## What the shell sends

- A thread in the shell reads the PC every 15 seconds. It reads the foreground window's executable file name (no folder), whether the session is locked, and the seconds since the last input. While titles are on, it also reads the foreground window's title. It never reads keystrokes, input contents or the screen.
- It sends `PUT /v1/activity/sample` with `{ at, exe?, locked?, idleSeconds?, title? }`, when something changed (another app, a lock or an unlock, input back after idle), plus one full sample a minute so core knows it is alive, and every reading while there has been no input for a minute or more, so core sees idle start within one reading. Core works out when idle began from `idleSeconds`.
- Core answers `{ collect, titles }`. With `collect: false` (the portal off or paused) the shell reads nothing and sends only `{ at }`, once a minute. It reads titles only while `titles: true`.
- The token: the shell mints its own, `shell:activity`, with the `activity` scope alone. The route takes no other token, the admin's included. Core passes the sample to `activity.sample`, an internal action only core's own code may call (decision 6). No door, portal, automation, nudge or Silas reaches it.

## What is kept

| Table             | What                                                                                             | Kept                       |
| ----------------- | ------------------------------------------------------------------------------------------------ | -------------------------- |
| `activity_titles` | Raw: window titles, only while titles are on (switching them off deletes them)                   | 24 hours                   |
| `activity_spans`  | Derived: `app_id`, `group_id`, `from_at`, `to_at`, `day`, time in one app, unlocked and active   | 400 days                   |
| `activity_apps`   | The owner's apps: a label, a group or none, the executable names it matches                      | Until the owner removes it |
| `activity_groups` | The owner's groups, such as focus and drift                                                      | Until the owner removes it |
| `activity_state`  | The settings (`paused`, `titles`, `idleAfterMinutes`) and what the last sample left (ids, times) | One row                    |

- `activity.prune` runs hourly and deletes titles older than 24 hours and spans older than 400 days. A failed prune puts the portal in `failing`.
- No table of the executable names seen: no action may return a raw reading (decision 2), and a `may: never` read is still open to another portal's widget token that names it in `uses`, so the editor takes a typed name instead.
- Titles are never published, never shown to Silas and never in a span. Events, logs and errors carry ids, counts and times only: never an executable name, a label or a title.
- "Delete everything" (`activity.forget`) removes the spans and the titles. The app list, the groups and the settings stay.

## Actions

None is a tool until #112. Every one but `activity.sample` is the owner's alone (`may: never`, not automatable): the widget's, never another portal's, an automation's or Silas's.

- `activity.today`: today's minutes by group, the minutes in no group, and the app in front by its id and label.
- `activity.apps`: the apps, the groups, the settings, and what is kept by count and time.
- `activity.saveApp`, `activity.deleteApp`, `activity.saveGroup`, `activity.deleteGroup`: the app list.
- `activity.setPaused`: core stores and publishes nothing from then on, and the shell stops reading at its next sample (within a minute).
- `activity.setSettings`: `titles` (off by default) and `idleAfterMinutes` (5 by default).
- `activity.forget`: deletes everything kept.
- `activity.sample` (internal): one sample, turned into spans and events.

## Events

- `activity.updated` (retained), `{ at }`: for the widget.
- Named events (ADR-0026), not retained, ids and times only:
  - `activity.unlocked`, `{ at }`;
  - `activity.locked`, `{ at }`;
  - `activity.idle`, `{ at }`: no input for `idleAfterMinutes`, from the moment that passed;
  - `activity.active`, `{ at }`: input again after idle;
  - `activity.appChanged`, `{ appId, at }`: another app in front while the PC is in use. `appId` is an id from the owner's list, or `other`.

## Widget

`ui/index.tsx`, in the glass family. It shows today's time by group, the app in front, the pause switch, the app list editor (the owner types an app's executable name), the titles switch, what is kept, and "Delete everything" with a confirm step.
