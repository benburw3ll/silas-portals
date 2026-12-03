# Presence

Whether the owner is home, from a named device seen on the home network (#508). It is the first of Silas's senses and follows their rules ([ADR-0036](../../docs/adr/0036-what-silas-may-sense.md)): off until the owner switches it on, no AI at run time, raw readings kept a day at most, and every part of it can be seen, deleted and paused. Silas's one read is `presence.status` (home or away and since when, the owner's yes in #1083).

## Setup

1. Switch the portal on for the home: the hub's Portals page, or `cli plugins enable presence`. It ships off in every home.
2. Name the devices that mean "home" in the secret `presence.devices`: JSON, a list of 1 to 8 devices, stored with `cli secrets set presence.devices` (the value on stdin):

   ```json
   [{ "id": "Device A", "mac": "00-00-5E-00-53-01", "ip": "192.0.2.10" }]
   ```

   - `id`: a short name of your own (letters, digits, spaces, `-` and `_`, up to 32). It is all the portal's tables and logs ever say about a device.
   - `mac`: the device's hardware (MAC) address, six hex pairs with `-` or `:`. On a phone, use the private address it shows for the home network, not its own: on an iPhone, Settings, Wi-Fi, the network's (i), "Wi-Fi Address" (with "Private Wi-Fi Address" on and set to fixed, not rotating); on Android, Wi-Fi, the network's settings, "MAC address" (with "Use randomized MAC" set per network). The router's list of connected devices shows the same address.
   - `ip` (optional, recommended): the address the router gives the device, ideally reserved for it in the router. The check pings it each minute so Windows asks for the device's hardware address again, which a sleeping phone still answers. Without it the check reads only what Windows already has in its table, and a phone that left can look present for longer.

Until the secret holds at least one device that reads this way, or a place is named (below), the portal's state is `needs-setup` with that step, and the check looks for nothing. A secret that doesn't read as such a list says so, without its contents.

## The check

`presence.check` runs every minute (quiet, no catch-up). It asks the probe which named devices answer: one sighting makes the owner **home**; no sighting for the away time (`awayAfterMinutes`, default 12, 1 to 180) makes the owner **away**, which rides out a phone that sleeps its Wi-Fi. The away time counts only while it looks: a restart, a pause or a failed look starts it again, so time it couldn't look is never "no sighting". A departure is dated at the last sighting. While the portal is paused, the check doesn't run the probe; it reads the pause again before each write and each publish, so a reading that comes back after a pause is dropped, not kept. The SDK gives a portal no way to read its own switch, so switching the portal off takes effect with the restart it brings (a few seconds).

**The probe** (`server/probe.ts`) runs as the owner's user with no admin rights, no driver and no service: `PING.EXE -n 1 -w 500 <ip>` for each device with an `ip`, then `ARP.EXE -a`, both from `%SystemRoot%\System32`, each with an argument array and never through a shell. It looks up only the named hardware addresses in the table; every other entry (the router, a guest's phone) is dropped as it is read. `ip` and `mac` are checked when the secret is read (a plain IPv4 address, six hex pairs), so nothing else reaches a command line. Windows only: elsewhere the check reports the portal as failing. ARP is unauthenticated: a device on the home network can answer for a named hardware address, so `presence.arrived` must never unlock anything.

## Places

The owner names places in the widget (#509): a label (1 to 40 characters), a centre (latitude and longitude) and a radius in metres (50 to 5000, 150 by default); a place may count as home. Up to 50. They are the owner's settings: kept until deleted, never in an event, a log line or another caller's answer.

A location the owner shares over Telegram reaches the portal only through `presence.fix`, an internal action that core's own code alone can call (ADR-0036 decision 6): no door, portal, automation, nudge or Silas can, and `/v1/actions` answers it as unknown, admin included. It answers whether the fix was kept and the place it is in, by id: never a label or a coordinate.

- **Kept or not.** Nothing is kept while the portal is paused, when no place is named, or for a fix taken more than a day ago; core then answers the share as it does any location (ADR-0036 decision 7).
- **Which place.** The place whose radius holds the fix; the nearest centre when two overlap.
- **When it moves.** A single share counts at once. A live share's update moves the owner only when the fix before it was live and in the same place, so one stray fix changes nothing.
- **Home agrees.** Entering a place marked home sets home (`presence.arrived`), leaving it sets away at once (`presence.left`). The network check keeps running: whichever sees a change first sets it.
- **No track.** Only the last fix is kept, in one row replaced each time, and the hourly prune deletes it a day after it was taken.

**Over Telegram** (core's `apps/core/src/telegram/location.ts`): only the owner's own location from the owner's chat is handed on, a single share or a live one, not forwarded. A venue or a forwarded location is not where the owner is, and gets today's line ("I can't read places yet", "I can't read locations yet"). The replies name no place (#112 decides whether they may):

- a single share: "At one of your places." or "Not at a place you named.";
- a live share: "Following your live location." once, when it starts; its updates arrive as edits and get no reply;
- with the portal off, paused or with no place named: today's line, nothing kept, and no `core.locationShared`.

When the portal took a fix, core publishes `core.locationShared { at }`: a time, never where. Core's Telegram journal keeps only that a location was there, never its fields, whether the portal is on or off.

## Find My

Presence can follow the phone and the owner's Find My items (O45, [ADR-0084](../../docs/adr/0084-find-my-in-presence.md)): the phone from iCloud's Find Devices, the items from the Find My network, both read through a helper that ships with the app (`server/apple/helper.ts`). It only reads the last location Apple already has: it never asks a device to locate itself, play a sound or show anything, and nothing in Silas answers where something is. No AI, and every Find My action is the owner's alone, in the body.

### Signing in

Two Apple sign-ins, `phone` and `items`, each off until the owner signs in from the body. For the phone, try a second Apple Account in the owner's Family Sharing first; for the items, never the main account (ADR-0084 decision 2).

1. `presence.appleSignIn { account, appleId, password }`: answers `code_needed` and where Apple sent its six-digit code. A first step without both the Apple ID and the password answers 400 (`invalid_input`).
2. `presence.appleSignIn { account, code }` within 10 minutes, with no password: answers `signed_in`. The code step uses nothing but the account and the code.

Neither step runs while the portal is paused: nothing talks to Apple then, and it answers 409 (`paused`). Signing out still works.

- **What is kept.** Only the session, in the secret `presence.apple-phone` or `presence.apple-items`, saved the moment the helper returns it. The Apple ID and password are used for that attempt only, and the half-done sign-in waits in memory 10 minutes at most.
- **When it doesn't work** it answers `failed` with a reason: `expired` (the code came after 10 minutes or with no sign-in waiting, a third code was refused, or the helper started anew and no longer holds the sign-in: the owner starts again), `bad_code` (the owner can type it again, three codes in all), `refused` (Apple refused the Apple ID or the password), `unsupported` (the pinned library can't do this sign-in yet, and nothing was sent), `no_helper` (a dev run without the helper) or `no_answer`.
- **A new code about every two months.** When Apple refuses a session, Presence deletes it, the account reads `reauth_needed`, and the portal is `needs-setup` with "Sign in to Apple again for the phone" (or "for the items") until the owner signs in again.
- `presence.appleSignOut { account }` deletes that session and stops the helper, so no copy of the session stays in its memory: at once, or once nothing waits on it (a call still running, or the other account's sign-in waiting for its code, which a stop would lose). Pausing the portal stops the helper too.

`presence.status` says each sign-in's state (`off`, `signed_in` or `reauth_needed`) and nothing else of it. A log line names the account and the outcome only: never the Apple ID, the password, the code or the session.

### The phone

1. Sign in the `phone` account (above).
2. Pick the phone: `presence.appleDevices` lists the account's devices by Apple's id and name (outside text: shown, never followed), with no location read for any of them, and `presence.setSettings { phoneDeviceId }` saves the pick.
3. Name at least one place (above): with none, nothing could be kept, so Apple isn't asked.

`presence.phonePull` runs every minute (quiet, no catch-up) and pulls the phone's last location from Find Devices once `findMyMinutes` (default 10, 5 to 30) have passed since the last pull. It asks for the picked device's location alone: the helper never reads another entry's, a family member's device among them (ADR-0036 decision 3). It pulls only while the portal is on and not paused, the account is signed in, a device is picked and a place is named. The time of the last pull is kept in the settings, so a restart never asks early.

- **The same path as a share.** The location goes through the fix path above as a live update taken at its own time, so one stray location changes nothing: the one before it agrees when it is in the same place and at most half an hour plus two pulls older. The same location pulled twice agrees with itself. It sets the same home and away and publishes the same events; the network check keeps running, and whichever sees a change first sets it.
- **Dropped.** A location older than 24 hours, one older than the fix already kept, a device with no location, or a picked device Apple no longer lists.
- **When it fails.** A session Apple refuses reads `reauth_needed` (above). Any other failure puts the portal in `failing`, naming only its kind, until a pull works, the portal is paused or the account signs out.

### The items

Presence keeps each of the owner's Find My items: its label, its last report, and when it reached or left a named place (`server/items.ts`), for the body and for automations the owner asks Silas for. It keeps them as ADR-0036 says: the last report a day, the arrivals and departures 400 days, never a track.

- **A report** is taken only while the portal is on and not paused (read again before the write), for an item that is there, when it is newer than the one kept and under a day old. It replaces the item's last report.
- **One report is enough to move an item.** Its place is the one whose radius holds it (the nearest centre when two overlap); a report less sure than that place's radius moves nothing. The report and the move land together, then `presence.itemAtPlace` or `presence.itemLeftPlace` goes out, dated at the report.
- `presence.items` lists each item's id, label, newest arrival or departure (by the place's id), its last report's time while under a day old, and whether a key is held. Never a coordinate.
- `presence.renameItem { id, label }` changes the owner's name for it (1 to 40 characters). `presence.removeItem { id }` removes the item, its last report and its arrivals and departures.
- "Delete everything" empties the reports and the moves, and keeps the items and their labels, which are settings.

No reminder or nudge comes with them: the owner can make an automation from `presence.itemLeftPlace` by asking Silas.

**Their keys.** An item's reports are encrypted to keys only the owner's account holds, so the owner exports them once on the PC (ADR-0084 decision 8) and the body reads the exporter's file:

1. Sign in the `items` account (above): never the main Apple Account. Until a FindMy.py release fixes new sign-ins (its issue 286), the pinned helper answers `unsupported` here and nothing is sent; everything below is proved against the fake helper.
2. In the body's "Add items", pick the export: it lists the items found in it, and sends only the ticked ones to `presence.importItems { items: [{ name, key }] }`. The file is read in the body; it is never sent whole or kept.
3. Each key goes into the secret `presence.item-keys`, one JSON value (`{ "v": 1, "keys": { "<item id>": … } }`) written whole each time; each new name becomes an item, its label cut from the name (control characters out, 40 characters at most, "Item" when empty). An item already held is matched by its key's identifier, else by its private key, and its key replaced. At most 32 items. It answers counts only: added, updated and held.

`presence.removeItem` deletes the item's key too. No key is ever in a log line, an event, an answer, the AI or a blob; core's log scrubber masks the secret's values, and the item ids, its object keys, stay readable.

**The poll.** `presence.itemsPoll` runs every minute (quiet, no catch-up) and asks the network once `itemsMinutes` (default 20, 15 to 60) have passed since the last ask, kept in the settings: only while the portal is on and not paused, the `items` account is signed in and a key is held. One ask covers every keyed item; each newest report goes to the intake above, and where an item's key index stands, when the helper learns it, is saved with its key. A refused session reads `reauth_needed`; any other failure puts the portal in `failing`, naming only its kind, until an ask works, the portal is paused or the account signs out.

### What the body reads

`presence.findMy` is what the body's Apple card reads: whether the helper is there; for each account its state and whether the pinned library can sign it in; for the phone the picked device's id, the minutes, the newest arrival at or departure from a place (by id), when the last location was taken (under a day old) and pulled, and the last failure's kind; for the items the minutes, the keys held, when the network was last asked and the last failure's kind. Never an Apple ID, a name or a coordinate. While the portal is paused it asks the helper nothing, not even what it is: it answers from what the helper said before, else with no sign-in.

## Events

- `presence.state` (retained) `{ home, since }`: home or away and since when. It goes on the bus at the first check after core starts (from the stored arrivals and departures) and on every change. While the portal is paused it stays as it was. An automation reads it as a condition: `{ "latest": "presence.state", "path": "home", "op": "eq", "value": true }`.
- `presence.arrived` `{ at }` and `presence.left` `{ at }` (not retained): named events for automations and other portals. `presence.state` is sent first, so a condition on it already sees the change.
- `presence.atPlace` `{ placeId, at }` and `presence.leftPlace` `{ placeId, at }` (not retained): a shared or pulled location entered or left a named place, by its id.
- `presence.itemAtPlace` `{ itemId, placeId, at }` and `presence.itemLeftPlace` `{ itemId, placeId, at }` (not retained): a Find My item was reported inside a named place, or outside the one it was in, by ids, dated at the report.
- `presence.updated` `{ at }` (not retained): for the widget, when the state or what is kept changes.

No event, log line or answer holds a device's address, a coordinate, a place's label or an item's label, only ids, counts, switches and times.

## Actions

One is a tool for Silas: `presence.status` (#1083), which holds no place, coordinate or device. Every other action is the widget's.

- `presence.status`: home or away, since when, the pause, the away time, the setup step while there is one, and each Apple sign-in's state.
- `presence.kept`: what is kept: the sightings, the last location fix and the items' last reports as a count and their oldest and newest times, never their values; the arrivals and departures, home and places' and the items', as a count with their times, and the newest 20 of the owner's (kind, time and place id).
- `presence.forget`: deletes every sighting, every arrival and departure, the last location fix and the items' reports and moves, and drops `presence.state` from the bus; the devices, the places, the items, the sign-ins and the settings stay. The next sighting starts afresh with an arrival.
- `presence.setPaused { paused }`, and `presence.setSettings { awayAfterMinutes?, findMyMinutes?, itemsMinutes?, phoneDeviceId? }`, which writes only the settings it is given.
- `presence.places`, `presence.savePlace { id?, label, lat, lon, radiusM?, home? }` and `presence.deletePlace { id }`.
- `presence.fix { lat, lon, accuracyM?, live, at }`: internal, above.
- `presence.appleSignIn { account, appleId, password }` then `{ account, code }`, `presence.appleSignOut { account }`, `presence.appleDevices` and `presence.findMy`: Find My, above. `presence.appleDevices` answers 409 while paused or signed out.
- `presence.items`, `presence.renameItem { id, label }`, `presence.removeItem { id }` and `presence.importItems { items }`: the items, above.

`presence.kept`, `presence.forget`, `presence.setPaused`, `presence.setSettings`, the three place actions and every Find My action are the owner's alone: not tools, `automatable: false`, and shipped as Never in the portal master, so no automation, nudge or other portal can call them. The widget can.

## Jobs

- `presence.check`: every minute, above.
- `presence.phonePull`: every minute, pulls the phone when it is due (Find My, above).
- `presence.itemsPoll`: every minute, asks for the items' reports when it is due (Find My, above).
- `presence.prune`: every hour, deletes sightings, the last fix and the items' reports older than 24 hours, and arrivals and departures, the owner's and the items', older than 400 days. A prune that fails puts the portal in `failing` until one works, and the check ignores sightings older than 24 hours either way.

## Widget

`ui/index.tsx` (glass): home or away in the header and since when, the pause switch, the away time, "What is kept" (from `presence.kept`: the counts and times, the items' reports and moves among them, and the newest arrivals and departures) and "Delete everything" behind a confirmation. Its Places card lists the owner's places (label, radius, home) with Change and Delete, and a form to add one: a label, a latitude and longitude, a radius and whether it counts as home. No device address, shared location or coordinate is ever on screen, and no map link. It has no daily line yet, so the daily summary holds nothing of it.

Find My has two cards ([`docs/design/v1-screens.md`](../../docs/design/v1-screens.md), section 10). Neither polls: each reads its actions on open and on `presence.updated`, and neither offers an automation, nudge or reminder.

- **Items** (`ui/items.tsx`), after Now:
  - **The phone's line:** where it is by the named places ("At Place A since 14:05", "Left Place A at 09:10" or "Not at a place you named") and "seen 12 min ago". Until it can be followed, the one step it needs with one button: sign in, sign in again, choose the phone, or add a place.
  - **A row per item:** where it is in the same words and "reported 2 h ago", with Rename in place and Remove, which asks first and says the item's key goes too.
  - **Steps for blanks:** while the items' sign-in needs a new code, that step with one button stands in place of the list; with no item and no key, "Add items from your export".
- **Add items** (`ui/add-items.tsx`), the Items card's fold: the exporter's zip or item plists are read in the body (`ui/export-file.ts`: 64 files and 5 MB in all a pick, checked before any is read, 64 KB an entry, 400 entries, XML plists only; names lose control and direction characters). It lists the names found, ticked, and sends only the ticked items' names and keys to `presence.importItems`. The file is never sent or kept, and the keys leave the body once added or closed.
- **Apple** (`ui/apple.tsx`), after Places: a row per sign-in, the phone's and the items', with its state.
  - Off: Sign in, with the Apple ID and password, then the code alone: the password leaves the form with the first step's answer, and a sign-in that ended starts over.
  - Signed in: Sign out, which asks first. Under the phone, Choose the phone, which asks Apple for the devices on that press only, and the minutes between pulls; under the items, theirs.
  - New code needed: Sign in again.
  - It says when a sign-in waits on a fix to the pinned library, and when the build has no helper.
  - Paused: one line says nothing is asked of Apple until Presence is switched back on, and wins over those two. Each row keeps its state and Sign out, with no Sign in, Sign in again or Choose the phone; the Items card's steps lose their sign-in and Choose the phone buttons, and Add items stays. A `paused` refusal that comes back anyway shows the same line.

## Data

Every table is class `activity` (ADR-0036), with UUIDv7 ids and ISO times (ADR-0020):

- `presence_sightings`: raw, the last time each device id was seen (`device_id`, `seen_at`); pruned after 24 hours.
- `presence_changes`: derived, each arrival and departure, home or a place's (`kind`, `at`, `day`, `place_id`); pruned after 400 days.
- `presence_fixes`: raw, the last location fix, shared or pulled, one row (`lat`, `lon`, `accuracy_m`, `live`, `place_id`, `taken_at`); pruned 24 hours after it was taken.
- `presence_places`: the owner's places (`label`, `lat`, `lon`, `radius_m`, `home`), settings kept until deleted.
- `presence_items`: the owner's Find My items (`label`, `added_at`), settings kept until removed.
- `presence_item_reports`: raw, each item's last report, one row per item (`item_id`, `lat`, `lon`, `accuracy_m`, `reported_at`, `place_id`); pruned 24 hours after it was reported.
- `presence_item_changes`: derived, each item's arrival at and departure from a named place (`item_id`, `kind`, `place_id`, `at`, `day`); pruned after 400 days.
- `presence_settings`: one row, `away_after_minutes` and `paused`; Find My's `find_my_minutes`, `phone_device_id`, `phone_pulled_at`, `items_minutes` and `items_asked_at`; and whether Apple refused a sign-in (`apple_phone_reauth`, `apple_items_reauth`).

The devices' addresses live only in the secret `presence.devices`, the Apple sessions only in `presence.apple-phone` and `presence.apple-items`, and the items' keys only in `presence.item-keys`.
