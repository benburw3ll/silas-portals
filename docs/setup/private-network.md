# Reach the hub from another device

Another device, a laptop or a Mac, is a screen of the hub (ADR-0019). It reaches the hub over a private network, Tailscale, and only after it is paired. This page is the setup, once per hub and once per device. It needs the owner's hands at three points: installing Tailscale, signing in to it, and typing a pairing code. No portal's sign-in is ever asked for again: those stay on the hub.

## The short way

1. On the hub, open **Settings → Devices**. It names the one step that is missing, with a button for it: get Tailscale, sign in, then its certificates.
2. On the Mac, install Tailscale and sign in with the same account.
3. On the hub, press **Add a Mac**. It does the rest of the hub's side and shows a code.
4. On the Mac, open Silas Portals and type the code.

The rest of this page is what those steps do, and the same thing by hand.

How it fits together:

- Core listens on `127.0.0.1` only. Besides its usual port, it opens a second one for screens, the **screens listener**, when the home's `config.json` sets both `privateHost` and `screensPort`.
- `tailscale serve` gives the hub an HTTPS address on the private network, `https://<hub>.<tailnet>.ts.net`, and passes its requests to the screens port.
- The screens listener answers only that name, takes only tokens of paired devices, and refuses every admin token. Settings, secrets, AI caps, Telegram and pairing stay on the hub's own windows and the `cli`.
- A device pairs with a one-time code made on the hub. A browser keeps its token as a cookie that only the screens listener takes; the Mac app keeps it in the Mac's key store.

## 1. Tailscale on the hub

1. Install Tailscale on the hub (the Windows PC) and sign in.
2. In the Tailscale admin console, under DNS, switch on **MagicDNS** and **HTTPS certificates**.
3. Give the hub a machine name that says nothing about the owner, such as `hub`. **The HTTPS certificate publishes the machine's name in public certificate logs**, where anyone can read it.
4. Check the hub's private name: `tailscale status` shows it, like `hub.example-tail.ts.net`.

## 2. The screens listener

**Add a Mac** does this step and the next one, with no restart (ADR-0100). By hand, in the owner's own PowerShell on the hub (from a dev checkout, `pnpm silas screens set`):

```powershell
$app = "$env:LOCALAPPDATA\Programs\SilasPortals"
& "$app\node.exe" "$app\core\cli.mjs" screens set
```

It reads the private name from Tailscale and picks port 47100. To choose them yourself: `screens set --host hub.example-tail.ts.net --port 47100`. The name is a host name only, never `https://` or a path, and a port only when Tailscale serves the hub on one other than 443: `:443` is dropped as the name is saved, and `:80` is refused. Then restart the shell (the tray's Quit, then start it again): core opens the listener at its start. `cli screens status` shows the settings, `cli screens off` removes them, and `cli doctor` reports them.

## 3. Point Tailscale at it

On the hub, once:

```powershell
tailscale serve --bg --https=443 http://127.0.0.1:47100
```

Use the port `cli screens status` shows. **Add a Mac** never replaces something else Tailscale already serves on 443: it says so and changes nothing. `tailscale serve --https=443 off` frees it. `--bg` keeps it after a restart. If Tailscale refuses, run it in a terminal opened as administrator. **Never turn on Funnel**: it would put the hub on the public internet. `cli doctor` warns when `tailscale serve status` shows Funnel on.

If a device gets `forbidden_host`, the name the device asked for isn't the one in `config.json`: run `cli screens set` again with the name the device uses.

## 4. Tailscale on each device

Install Tailscale on the device and sign in with the same account. Only the owner's devices should be in the tailnet; an access rule that admits only them is the first lock, the device token is the second.

## 5. Pair the device

On the hub, make a code: **Settings → Devices**, press **Add a Mac**, or for any other device type its name and press **Pair a device**, or `cli devices pair "Laptop"`. The code works once, for 5 minutes.

- **A browser:** open the link the hub shows, `https://<hub>/pair#<code>`, on the device, or open `https://<hub>/pair` and type the code. Press **Pair this browser**. The hub page opens.
- **The Mac app** finds the hub by itself; type the code. **Type the address instead** takes the hub's name when it finds none.

A paired device reaches every portal and the desktop's layout. It never reaches a portal's sign-in or connect (Ring's sign-in, WHOOP's connect), nor Silas, its rules and memory, or the hub's settings: those stay on the hub.

To leave portals out, name the ones the device may reach: `cli devices pair "Kitchen tablet" --portals hue,todo` gives it the lights portal (its id is `hue`), the To-do list and the layout. Beyond them it gets only what their own pages use: the lights portal's light rules, and Red Light's lock rules with the lights portal's rooms and bulbs to pick from. A press on a portal's own button still runs what that portal's server does with other portals, as on the hub (To-do's price look-up asks Deals to hunt, within its budget and the AI caps); the device itself reaches no other portal's actions or events. The command lists those extras under the code. `cli plugins list` shows the ids; a name it doesn't know is refused.

## Paired devices

- **Settings → Devices** or `cli devices list` shows each device: when it was paired, when it was last used, and whether it still works.
- A device in use stays paired. One left unused for 30 days has to be paired again.
- **Revoke** (or `cli devices revoke <id>`) ends a device at once, its window tokens with it, and closes its open connections. From the command line, a running core catches up within seconds.
- The Mac app can also end its own token (**Unpair this device** in its menu), its window tokens with it; the hub then no longer lists it. A browser has no such button: revoke it on the hub.
- A lost device: revoke it, then remove it from the tailnet in the Tailscale admin console.
