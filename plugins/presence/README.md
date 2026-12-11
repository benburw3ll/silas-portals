# Presence

Whether the owner is home, from the owner's phone seen on the home Wi-Fi (#508, redone as O46, [ADR-0087](../../docs/adr/0087-presence-home-or-away.md)). It is the first of Silas's senses and follows their rules ([ADR-0036](../../docs/adr/0036-what-silas-may-sense.md)): off until the owner switches it on, no AI at run time, raw readings kept a day at most, and every part of it can be seen, deleted and paused. Silas's one read is `presence.status`: home or away, since when, and the pause (the owner's yes in #1083).

Presence also lists the owner's own Apple devices when the owner looks, with Play sound on each. That list never decides home or away, and nothing of it is kept.

## Set-up: one button

1. Switch the portal on: the hub's Portals page, or `cli plugins enable presence`. It ships off in every home.
2. In the portal's body, press **Find my phone**, then switch the phone's Wi-Fi off, and on again when the body says so.
3. **Found it.** comes with a name already filled in ("Phone"): press **Keep**.

Until a device is kept, the portal's state is `needs-setup` with that step, and the check looks for nothing.

**The search** (`server/search.ts`, `presence.searchStart`, `presence.searchStatus`, `presence.searchKeep`) sweeps the hub's own network and remembers who answers, then sweeps again every 5 seconds, for three minutes at most. Windows lists a device that left until a sweep has asked it again and it didn't answer, so the reads of the first 10 seconds only settle who is there; after that a device has left when two sweeps in a row don't list it. The one device that leaves and comes back with the same hardware address is the phone. A search that can't finish says why in one line, with Try again:

- **rotating:** a new hardware address came back instead. In the phone's Wi-Fi settings for this network, set Private Wi-Fi Address to Fixed.
- **unclear:** more than one device left at once.
- **none:** the sweep sees no other device: the hub and the phone are not on one network.
- **expired:** three minutes passed.

Every other device's address lives in core's memory for the search only, and the found one's until it is kept or the three minutes end. An answer holds a step and nothing else: never an address or a count of devices.

**How long it takes** is reasoned from how Windows keeps its table, not measured on a real home network: tests run on a fake probe. Windows keeps a device it heard from as reachable for 15 to 45 seconds, then checks it again on the next datagram (about 5 seconds of delay and three one-second probes) before it drops it; two missed sweeps 5 seconds apart then mean gone. So "Turn Wi-Fi back on" should come about 20 to 65 seconds after the phone's Wi-Fi goes off, and "Found it." within a sweep or two of the phone joining again, well inside the three minutes.

**A Windows Firewall question** may come up the first time a search or the check sweeps, asking whether `node.exe` may use the network. This is reasoned, not seen: the sweep's UDP socket is bound to the hub's own network address (`server/probe.ts`, `sendEmpty`), Node starts receiving on it as soon as it is bound, and Windows asks the first time a program listens on such an address with no rule for it yet. It won't ask if `node.exe` already has a rule, such as from the Echo portal's bridge. Either answer leaves the sweep working, since its datagrams go out and the reading comes from Windows' own table; but the Echo's bridge runs in the same `node.exe`, so Cancel also keeps its inbound traffic out.

**Without the body** (a fallback): store the devices in the secret `presence.devices` with `cli secrets set presence.devices`, the value on stdin, a JSON list of 1 to 8: `[{ "id": "Phone", "mac": "02-00-5E-00-53-01", "ip": "192.0.2.10" }]`. `id` is a short name (letters, digits, spaces, `-` and `_`, up to 32); `mac` is the phone's Wi-Fi address for this network; `ip` is optional.

## The check and the sweep

`presence.check` runs every minute (quiet, no catch-up). It pings each kept device's stored address once, so Windows asks for its hardware address again, which a sleeping phone still answers, and reads Windows' table with `arp -a`. One sighting makes the owner **home**. No sighting for the away time (`awayAfterMinutes`, default 12, 1 to 180, set in the body) makes the owner **away**, which rides out a phone that sleeps its Wi-Fi. The away time counts only while it looks: a restart, a pause, a failed look or a gap of more than 3 minutes between looks (the hub slept) starts it again. A departure is dated at the last sighting.

When the usual look sees no kept device, the check sweeps the hub's own network once (at most one sweep a minute, never while paused): one UDP socket sends an empty datagram to each address of the hub's /24 (port 9, discard), which makes Windows resolve each hardware address, then one `arp -a` reads the table. A kept device found at a new address counts as seen, and its new address is stored. Every other device is dropped where it is read. The hub's own network is one adapter's: virtual, VPN and tunnel adapters, the PC's own Mobile Hotspot ("Local Area Connection\* N"), adapters with no hardware address, public or shared addresses and one-address links are skipped, and when two home-like networks are left, the one holding a kept device's stored address is swept, by the check and the search alike.

**The probe** (`server/probe.ts`) runs as the owner's user: no admin rights, no driver, no service, no shell. `PING.EXE` and `ARP.EXE` run from `%SystemRoot%\System32` with an argument array, and an address reaches a command line only after it reads as a plain IPv4 address. Windows only: elsewhere the check reports the portal as failing. ARP is unauthenticated: a device on the home network can answer for a kept hardware address, so `presence.arrived` must never unlock anything.

While the portal is paused the check asks nothing; it reads the pause again before each write and each publish, so a reading that comes back after a pause is dropped.

## Events

- `presence.state` (retained) `{ home, since }`: home or away and since when. It goes on the bus at the first check after core starts and on every change, and leaves it when the last kept device is removed. An automation reads it as a condition: `{ "latest": "presence.state", "path": "home", "op": "eq", "value": true }`.
- `presence.arrived` `{ at }` and `presence.left` `{ at }` (not retained): for automations and other portals. `presence.state` goes first, so a condition on it already sees the change.
- `presence.updated` `{ at }` (not retained): for the body, when the state or what is kept changes.

No event, log line or answer holds a device's address or hardware address: only names, counts, switches and times.

## A rule on leaving home

Presence ships no automation, nudge or alert, on or off (ADR-0068). The owner makes one by asking Silas, for example "turn all the lights off once I've been away a while". Silas proposes an automation on `presence.left` whose action turns the lights off, and it waits for the owner's one-button OK (#148).

The wait is Presence's away time, not a step of the automation: `presence.left` goes out once no kept device has been seen for that long. To change "a while", change "Away after N min off Wi-Fi" in the body. Because the check runs once a minute and Windows can still list a phone for up to a minute after it leaves, the rule runs about the away time plus a minute or two after the owner goes. An automation on `presence.arrived` works the same way for coming home, and a condition on `presence.state` limits any other rule to home or away. `apps/core/test/presence-away.test.ts` proves the lights-off rule runs once when the check declares away, and never while home.

## The Apple devices

One Apple sign-in, the owner's own Apple Account, from the body's Apple row (`presence.appleSignIn`): the Apple ID and password first, then the six-digit code Apple sent. Only the session is kept, in the secret `presence.apple-phone`; the password is used for that step only. `presence.appleSignOut` deletes it. When Apple ends the session, the row reads that a new sign-in is needed; home and away never depend on it.

- **The list** (`presence.appleDevices`): the account's own devices, never a family member's, each with its name, battery, and when Apple last located it. Whether that is near home is not shown yet: a portal has no home point (ADR-0087 decision 4), so every located row has a Map link. Asked only when the body opens or on Refresh, never on a timer. It asks Apple to locate the devices once each time. The last answer is reused for a minute; nothing of a device is kept, logged or sent anywhere but the body.
- **Play sound** (`presence.playSound`): Apple's Find My sound on one device, by the id the last list gave, one at a time, on the owner's press.
- **The daily touch** (`presence.appleTouch`, once a day: `23 4 * * *`): restores the session so it stays fresh. It reads no device and no location.

The helper that talks to Apple is a Python program that ships with the app (`helper/`, ADR-0084 decision 4). A dev run has none unless `SILAS_FINDMY_PYTHON` names a staged one.

## What is kept

Every table is class `activity` (ADR-0036), with UUIDv7 ids and ISO times (ADR-0020):

- `presence_sightings`: raw, when each kept device was last seen (`device_id`, `seen_at`); pruned after 24 hours.
- `presence_changes`: derived, each arrival home and departure (`kind`, `at`, `day`); pruned after 400 days. A home that lasts longer keeps one arrival dated at the 400-day edge, moved on by each prune, so the state holds and no arrival is made up.
- `presence_settings`: one row: the away time, the pause, and the Apple sign-in's state (`apple_phone_reauth`, `apple_since`, `apple_ended_at`).

The devices' addresses live only in the secret `presence.devices`, the Apple session only in `presence.apple-phone`. `presence.prune` runs every hour; one that fails puts the portal in `failing` until one works.

The body's "What is kept" fold (`presence.kept`) shows the counts with their oldest and newest times, the newest 20 arrivals and departures, each kept device with Remove (`presence.removeDevice`), and **Delete everything** (`presence.forget`) behind a confirmation: it deletes every sighting and every arrival and departure and drops `presence.state` from the bus, and keeps the kept devices, the Apple sign-in and the settings.

## Actions

One is a tool for Silas: `presence.status`. One is a check a rule asks about now (#1419): `presence.now {}` answers `{ known, home, paused }` from the stored state, as `presence.status` reads it: `known` is false until Presence has seen a named device once (an empty home, after **Delete everything**, or while no device is kept), and `home` is false while away or not known. It holds switches only, no time, device or place; it is not a tool, and Auto in the portal master. Every other action is the owner's alone, in the body: not a tool, `automatable: false`, and Never in the portal master, so no automation, nudge or other portal can call them.

## The body

`ui/index.tsx`, one column close to the Find My app's list: **Now** (HOME or AWAY and since when, "Away after N min off Wi-Fi" with N changed in place, the kept device's last sighting, the Pause switch; "Find my phone" while no device is kept), **Devices** (the Apple devices with Sound and Map), **Apple** (the sign-in row) and **What is kept**. It offers no automation, nudge, reminder or alert, and it has no daily line yet.
