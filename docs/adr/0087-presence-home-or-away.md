# 0087. Presence after the owner's redo: home or away, and the owner's Apple devices

- Status: Superseded by [0093](0093-presence-is-decommissioned.md) (Presence decommissioned, 2026-12-11); before that: Accepted 2026-12-03 (the owner used the first Find My build for a day, redid it in their own words that day, and picked "Home/away + device list" and "Remove both for good")
- Date: 2026-12-03
- Deciders: Benny (owner), drafted by Claude
- Amends: [0084](0084-find-my-in-presence.md) (decisions 1, 2, 3, 5, 6, 8, 9 and 10) and [0036](0036-what-silas-may-sense.md) (decisions 2, 3, 6 and 7, for Presence)
- Builds on: [0068](0068-light-rules-and-signals.md) (the portal ships no rule), [0059](0059-outside-content-is-data.md) (a device's name is outside text)
- Records: #1404, the first issue of O46 "Presence: home or away, and the owner's Apple devices".

## Context

O45 (ADR-0084) gave Presence two Apple sign-ins, a pull of the phone's location every few minutes, named places, and tags brought in from an export. The owner lived with it for a day and said what was wrong:

- the screen should read like the Find My app's list, not a stack of settings cards;
- nothing should be typed that the app can find itself: not a hardware address, not a device to pick;
- no warning box, and no minutes setting for a location pull;
- places will not be used, and a tag cannot list itself from a sign-in: only from keys exported by hand, through a library that cannot sign in.

What the owner wants Presence for is two things. A rule of their own on leaving home, such as the lights going off once they have been away a while. And a list of their Apple devices with a Play sound button, without opening Apple's site.

The first needs a signal that keeps working with no one tending it. The second needs Apple only while the owner is looking.

## Decision

**1. Home or away comes only from a named device seen on the home network.** No call to Apple ever decides it, sets it or delays it. A rule the owner depends on must not hang on a sign-in Apple can end. Replaces ADR-0084's use of a pulled location to set home through a place marked home.

**2. Set-up is a search the owner starts in the body.**

- The owner presses one button, switches the phone's Wi-Fi off and on, and Presence finds the device that left and came back. The owner names it and keeps it.
- The search may read the hub's own IPv4 network: which addresses answer, and each one's hardware address, from the PC's own table.
- The other devices' addresses live in memory for that search only, three minutes at most. They are never returned, logged, stored or sent in an event: a search's answers hold a step and nothing else. Only the kept device is written, into the secret `presence.devices`.
- Nothing searches before the owner presses the button.
- This amends ADR-0036 decision 3 for the search alone: a reading about a device the owner did not name is still never kept, but the search holds it in memory until it ends, where the check drops it as it reads. The `cli secrets set presence.devices` path stays as a fallback.

**3. A named device that is not seen may be looked for at a new address.**

- When no named device answered the usual look, the check makes the addresses of the hub's own network answer once (a sweep) and looks again. A named hardware address found at a new address counts as a sighting, and the stored address is updated in the secret.
- Replaces the check's look at the stored address alone (#508), which never saw again a phone the router had moved.
- Its limits: the hub's own IPv4 network only, never wider than 254 addresses; at most one sweep a minute; none while paused or before a device is named; no process per address, no shell and no admin rights; and the table it reads is filtered to the named hardware addresses as before.

**4. Apple devices are read only when the owner looks.**

- The list is read when the body opens and when the owner presses Refresh. No timer reads a device or a location.
- Nothing of a device is kept: not in the database, a log or an event. The answer goes to the owner's own body and nowhere else. It holds each device's name, kind, battery, when it was located, and its coordinates for the body's Map link, which opens Apple's map site in the owner's browser on a press.
- Whether a device is near home is not said yet: a portal cannot read a home point (the profile's location is rounded and closed to portals), so the answer's `here` is empty until the owner decides how Presence may learn one.
- Only the owner's own devices: never a family member's.
- This amends ADR-0036 decision 2 for that one answer: it holds a raw reading, a device's coordinates, and it is closed to every caller but the owner's body (`may: 'never'`, not a tool, not automatable).
- Reading the list asks Apple to locate the devices once. Replaces ADR-0084 decisions 1 (read-only, never asks a device to locate itself), 5 (a pulled location kept as the fix row), 6 (no coordinate or map link on any screen) and 9 (the timed pulls).

**5. Play sound runs only from the owner's press in the body.** It is never a tool of Silas's, never automatable, and `never` in the charter. A device that is not one of the account's own is refused before Apple is asked. Replaces the rest of ADR-0084 decision 1 (never plays a sound).

**6. One Apple sign-in.**

- One session, in the secret `presence.apple-phone`. The password and the code are still used for one attempt and never kept.
- The kept session is refreshed once a day by a job that reads no device and no location. The body says since when the sign-in has held and, once Apple has ended it, when.
- Any Apple Account the owner chooses: the list holds that account's own devices.
- Replaces ADR-0084 decisions 2 (two sign-ins) and 3 (three secrets).

**7. Places, locations shared on Telegram and tags are removed.**

- Their actions, events, tables, settings and secrets go, with the second Apple library (FindMy.py) and its packages. A migration drops the tables; it cannot be undone.
- Why: the owner's words above. Places answered a question the owner does not ask, and a tag cannot list itself from a sign-in.
- A location shared on the Telegram door goes to no portal. ADR-0036 decision 7 has no sense left to hand it to, so it gets the line every unread kind gets. Decision 6's core-only field stays in the host with no user.
- Replaces ADR-0084 decisions 8 (item keys) and 10 (the items' sign-in waiting on a pin), and the items' half of 1, 3, 5 and 9.

**8. Silas reads `presence.status` only,** as before (#1083): home or away, since when, the pause, the named devices' short names and last sightings, and the Apple sign-in's state and times. Silas never answers where something is.

What stands from both ADRs: off until the owner switches it on, no AI at run time, everything seen, deleted and paused (ADR-0036 decisions 1, 2, 4 and 5); the helper, how it ships and runs, and its error kinds (ADR-0084 decisions 4 and 7).

## Consequences

- **Easier:** set-up is one button. A phone the router moves is found again. The helper stages one library fewer. The owner's rule on leaving depends on nothing outside the home.
- **Harder:** a phone with a rotating private Wi-Fi address can't be named until the owner sets that network's address to fixed on the phone; the search says so.
- **The wait before an "away" rule is Presence's own away time.** Automations have no delay step, so "lights off after 30 minutes away" is an automation on `presence.left` with the away time set to 30.
- **The portal ships no automation, nudge or alert** (ADR-0068). The owner makes a rule by asking Silas, or in Lights.
- **Apple can still end the session.** Then the device list and Play sound wait for a new sign-in; home or away does not notice.
- **How long Apple lets a session live is not measured.** The body's two dates will show it.
- **Revisit** if the owner wants a map in the body, a device's location in a rule, or the Apple password kept so a sign-in renews itself.

## Alternatives considered

- **Home or away from the phone's Find My location.** Lost: it stops the day Apple ends the session, and the owner's rule with it.
- **Typing the phone's hardware address,** as before. Lost: the owner asked for nothing typed that the app can find.
- **Reading the router's device list.** Lost: every router differs, and it needs the router's password.
- **A device list refreshed on a timer.** Lost: nothing uses it between looks, and each read asks Apple to locate the devices.
- **Keeping places for a later use.** Lost: the owner said "I won't need that at all", and unused code that holds coordinates is a cost with no benefit.
- **Keeping the Apple password so the sign-in renews itself.** Not picked: Apple would likely still ask for a code each time, and the password is the one thing of Apple's the hub has never held.
