# 0019. One hub, many screens

- Status: Accepted; "the hub's own windows keep the UI built into its shell" superseded by [0027](0027-the-shell-loads-its-ui-from-core.md); refined by [0092](0092-the-mac-app-starts-as-its-own-small-shell.md) (the Mac app) and [0100](0100-the-hub-sets-up-the-private-network-itself.md) (the set-up and a device's life)
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude

## Context

The owner uses a Windows PC and a Mac, and wants the dashboard and the chat on a phone. Today everything runs on the one PC:

- Core listens on `127.0.0.1`, on a free port by default, which it writes to `core.json`. Its Host and Origin checks accept loopback and the app's own origins only.
- The shell starts core, and hands each window a token that ends when core does.
- The UI is built into the shell. Core serves no pages.
- A token has scopes such as `admin`, `plugin:<id>` or `plugin:*`, but no device, and only an admin can make one.

So nothing can reach core from another device, and the question is where core and the database live once there is more than one device. Four facts shape the answer:

- **The database is the only copy** of the owner's data (ADR-0013), and SQLite has one writer.
- **Several things can have only one holder:** Telegram's poller (a second one gets a conflict), the Ring and WHOOP tokens, which change on every refresh (ADR-0016, ADR-0017), the scheduled jobs, the AI ledger and its caps (ADR-0008), and later the automations and nudges (O4, O5).
- **Some portals only work at home:** the Hue bridge answers on the home network only.
- **Opening the hub to other devices is the biggest security change since the rebuild** (#103). Until now, "everything is local" was the whole network model.

## Decision

**One hub.** Core runs on one always-on machine per owner, the hub: today the owner's Windows PC. The hub holds the one database, the one Silas, and every job, automation, poller and rotating token.

**Everything else connects to it.**

- A **screen** is any device showing the UI: the hub PC's own windows, a desktop app on another machine, a phone's browser.
- A **door** is a way to reach Silas: Telegram, web chat, MCP and the screens (#123).
- A screen has no data home, no database and no secrets. It keeps only the hub's address and its own device token.

**Screens on other devices load the UI from the hub.** Core serves the built UI (#99), so they always run the hub's version, and a portal added on the hub shows on every screen with nothing rebuilt. A desktop app on another machine is a window frame in remote mode: it starts no core (#76). The hub's own windows keep the UI built into its shell.

**How a screen reaches the hub:**

- **Core listens on loopback only,** as today. It never binds a home-network or public address.
- **Other devices come in over a private network:** Tailscale, where `tailscale serve` serves HTTPS on the hub's private name and passes requests to a loopback port. No port is opened on the router and there is no public tunnel; Tailscale Funnel is never used.
- **Admin stays on the hub.** Screens get their own listener, a second loopback port, and the private network passes requests to that port only. Core tells screens from the hub's own apps by the port, not by an address or the Host. The screens listener refuses every token with `admin` and serves no admin route. Secrets, AI caps, tokens, pairing and Telegram's settings change only on the hub machine itself: in its own windows and the `cli`.
- **A token per device, from pairing.** On the hub, the owner makes a short one-time code for a named device, and the device trades it for its own token (#75). The hub lists the paired devices and can revoke any of them. A device token never has `admin`. A browser keeps it as an HttpOnly, SameSite=Strict cookie that only the screens listener accepts (#99).
- **Two locks, always.** The first is the private network: Funnel off, and an access rule that admits only the owner's devices (#103). The second is the device token. Without one, the screens listener answers only the pair page and its static files, the rate-limited exchange of a pairing code, and `/v1/health`.
- **The hub's private name is a per-home setting,** never in code. On the screens listener the Host must be exactly that name, and the only allowed Origin is `https://` plus that name. The first listener keeps refusing every Host but loopback, so pointing the private network at it by mistake fails closed.

**When the hub is down,** a screen keeps showing the last data it had, marked stale, turns its buttons off and reconnects by itself (#78). There are no offline writes, no queued actions and no copies of the data on a screen. Downtime isn't an emergency.

**The hub comes back by itself.** After a restart it runs again without anyone logging in (#77). A Mac hub (#73) will start at login instead, because its key store stays locked until then.

**One hub at a time.** Moving the hub to another machine is a restore from a backup (#68, #71), never a second core beside the first.

**The Mac in two steps (O7):**

1. **A Mac is a screen.** Its app has no core inside. It shows and uses the portals while the Windows hub stays on, over the same path as the phone.
2. **Later, a Mac can be the hub** (#73), so the product never requires a Windows PC. Until then, new hub code keeps Windows-only parts inside the shell and core's platform module (#81).

## Consequences

- **Easier:**
  - One copy of everything: no sync, no merge conflicts, one place to back up.
  - The phone and the Mac take the same path, so each new screen is mostly a page, not a port.
  - A stolen or lost device holds a token the hub can revoke, and no data.
- **Harder:**
  - The hub has to stay on and awake. `cli doctor` says so when the machine is set to sleep (#77).
  - Away from home, every device needs the private network running.
  - Some settings can only be changed sitting at the hub. That is the point, but a screen has to say "open this on the hub" instead of failing.
- **Watch:**
  - HTTPS on the private network puts the hub machine's private name in public certificate logs. Give the hub a name that says nothing about the owner (#75, #103).
  - The private network's account is now part of what protects the hub. The device token is the second lock for that reason.
  - Core's network model changes from "everything is local" to "local, plus paired devices on a private network". #103 reviews the whole path before the first outside screen ships.
- **Revisit if:**
  - the owner needs the portals while the hub is off for long stretches (O9 covers Telegram only);
  - a second person joins (O11). The data rules give each owner their own home and core (#67), so that means a second hub, not an account on this one;
  - Tailscale's free plan or `serve` changes. Core depends only on "a private network that serves HTTPS and passes requests to a loopback port", so another one can take its place.

## Alternatives considered

- **A core on every machine, kept in sync:** each machine would write its own database, which needs replication and conflict rules for every table. The single-holder resources break first: two pollers fight over Telegram, a rotating token used on one machine locks out the other, jobs and automations run twice, and the AI caps split across ledgers.
- **The database in a synced folder** (OneDrive, iCloud Drive): the database file and its write-ahead log upload at different moments, so the copy another machine opens can be a half-write. Two cores on one file corrupt it.
- **The hub on a free cloud machine:** health data, the journal and photos would live on someone else's computer, the home-only portals would need a tunnel back to the house anyway, and free tiers end. Core stays free of the shell so that a hosted hub remains possible later (O11).
- **Opening the hub to the internet** (a forwarded port, a public tunnel, Funnel): the login page of a home PC would face every scanner. A private network keeps the hub invisible to everyone but the owner's devices.
- **The home network only,** with core bound to the PC's address: no HTTPS without certificate warnings, any device on the Wi-Fi can probe it, and nothing works away from home.
- **A native app for each device:** an iOS and a Mac app that talk to the API would each need building for every new portal. Pages served by the hub need building once.
