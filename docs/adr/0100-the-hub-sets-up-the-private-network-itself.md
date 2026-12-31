# 0100. The hub sets up its side of the private network, and a device in use stays paired

- Status: Accepted; refines [0019](0019-one-hub-many-screens.md)
- Date: 2026-12-30
- Deciders: Benny (asked for pairing that takes a minute and no second sign-in), drafted by Claude

## Context

ADR-0019 puts Tailscale in front of core's screens listener. Getting there took six steps on the hub: install Tailscale, switch on its certificates, `cli screens set`, restart the shell, `tailscale serve`, make a code. Settings → Devices named none of them. The first time the owner opened the Mac app it showed an empty form, and nothing on either machine said what to do next.

Two of the six need the owner: an account with Tailscale, and its certificates switched on. The hub can do or check the rest. A device's token also ended 90 days after pairing even when it was used every day, so each device had to be paired again four times a year.

The portals' sign-ins were never the problem. They live on the hub (ADR-0019), so no device ever asks for one.

## Decision

1. **The hub says the one step that is missing.** `GET /v1/devices/setup` reads Tailscale's own command line and answers `install`, `signIn`, `certificates`, `serve` or `ready`. Settings → Devices shows that step with one button and looks again by itself.
2. **The hub takes the last step itself.** `POST /v1/devices/setup` opens the screens listener on the running core, saves its two settings, and runs `tailscale serve --bg --https=443` to it. **Add a Mac** does this and shows a pairing code.
3. **It never takes anything over.** Something else served on 443, or Funnel on any port, is refused with the reason and left as it was.
4. **It installs nothing, signs in to nothing and accepts no terms.** Those steps are links the owner opens; a sign-in link is passed on only when it is on Tailscale's own site.
5. **Only the installed app does it.** A dev or test home reads Tailscale's state and never changes it, since the machine's Tailscale belongs to the real hub.
6. **A device in use stays paired.** Its token's end moves to 90 days from each use, a browser's cookie with it. 30 days unused still ends it, and Revoke still ends it at once.

What stays from ADR-0019: core listens on loopback only, the screens listener refuses every admin token, and Funnel is never used. Both new routes are admin only, so no screen reaches them, and neither takes anything from the request.

## Consequences

- Adding a Mac is Tailscale on both machines, one button and one code. Nothing restarts.
- Core now runs a command that changes another program's settings. Its arguments are fixed but for core's own port, and `cli screens off` does not undo it: `tailscale serve --https=443 off` does.
- A stolen token that is used stays good until it is revoked, where it used to end within 90 days. The device list shows each device's last use, and Revoke is one button.
- What Tailscale's command line prints is a contract we don't own. A changed field shows as a step that never finishes, not as an open door. Revisit if that happens.

## Alternatives considered

- **A listener on the home network with a certificate the app pins:** no account needed, but it opens a port on the network, works only at home, and ADR-0019 already refused it.
- **A peer-to-peer library (iroh) inside core and the app:** no Tailscale at all, but a large new dependency, other people's relays, and nothing for a browser.
- **Keep the 90 days and warn before they end:** safer against a stolen token, but it is the chore the owner asked to lose; 30 idle days and Revoke cover a lost device.
