# The Mac app (`apps/screen`)

A small menu-bar app that shows Silas Portals on a Mac. It is a **screen** (ADR-0019, ADR-0092): the hub, core and every portal stay on the Windows PC, and the Mac reaches them over the private network (Tailscale: `https://<the hub's private name>` → `tailscale serve` → core's screens listener). The app has no core, no Node and no data of its own: only the hub's address and the device's name in its settings, and the device token in the Keychain.

What it has:

- **The pair window**, which finds the hub by itself on the private network and asks for one thing: a code made on the hub.
- **The hub window**, the hub's own pages (`hub.html`), with a window token of its own that ends when the window closes. It is never blank: while the hub can't be reached, or its page doesn't come up, a page of the app's own says so, with **Try again**, and the hub's page comes back by itself.
- **The menu-bar icon**: the hub's status (Hub: connected, Hub: unreachable, Not paired), Open hub, Pair… or Unpair this device, Open at login, Quit. No Dock icon.
- **A hotkey**, Control+Option+H (Ctrl+Alt+H on Windows), that shows or hides the hub window.

If the hub unpairs the device, the app closes the hub window, forgets the token, says "This device was unpaired" and opens the pair window.

## Develop

It builds on macOS and on Windows (Rust from `src-tauri/rust-toolchain.toml`, as for the Windows shell):

- `pnpm screen check`: rustfmt, clippy with warnings as errors, and the Rust tests (they run against a fake hub).
- `pnpm screen dev --hub <url>`: runs the app from source against a hub, such as a dev core's `http://127.0.0.1:<port>`. Plain HTTP is allowed only for `127.0.0.1`, `localhost` and `[::1]`.
- `pnpm screen dev --hub http://127.0.0.1:<port> --pair-code <code> --memory-store`: the whole flow with nothing typed and nothing written to the key store. `--pair-code` pairs at start, without the pair window; `--memory-store` keeps the device token in memory and saves no settings. Both are refused unless the hub is `127.0.0.1`, `localhost` or `[::1]`. The log (`screen.log` in the app's data folder) says each step: paired as the device's name, window token minted, hub window opened, hub page loaded (the page shows something of the hub's) or hub page failed, hub window closed and token revoked; never a token or the code.
- `pnpm screen boot`: the built app (`pnpm screen build` first) against a dev core it starts on a throwaway home, with nothing typed and nothing left behind. The app pairs and the hub's page comes up; the core stops and the app's own page shows; the core starts and the hub's page comes back; the app quits, and the hub holds no window token. It prints the app's log lines and fails on the first step that doesn't happen. CI runs it on macOS; it runs on Windows too.
- `--quit` on the app's own command line asks the running copy to quit as its menu does.
- `pnpm screen real-hub`: one test, ignored by `check`, that runs the app's own client and session code against a running core's screens listener: pair, whoami says `device`, mint the window's token, whoami with it says `child`, the list shows it, revoke it, and it then gets 401. It takes the hub and a fresh code from the environment and prints no token. In PowerShell: `$env:SILAS_SCREEN_TEST_HUB = 'http://127.0.0.1:<screensPort>'; $env:SILAS_SCREEN_TEST_CODE = '<code from cli devices pair>'; pnpm screen real-hub` (it runs `cargo test -- --ignored real_hub`).
- `pnpm screen build`: a release build. On a Mac it makes `apps/screen/dist/Silas Portals.app`, signed ad hoc, with `Silas-Portals-mac.zip` and its SHA-256 beside it; on Windows it stages `SilasPortalsScreen.exe`. The app's `Info.plist` allows plain HTTP to this machine only, which macOS 14 and later refuse to a bundled app otherwise.

The routes and fields it uses on the hub are all in `src-tauri/src/contract.rs`. Finding the hub is `src-tauri/src/find.rs`, and what the hub window shows while the hub is away is `src-tauri/src/reach.rs`.

## Install it on the Mac

The app is for Apple silicon Macs (M1 and later), macOS 11 or later.

In Terminal:

```sh
curl -fsSL https://raw.githubusercontent.com/benburw3ll/silas-portals/main/scripts/install-mac.sh | bash
```

It downloads the app, checks it against its checksum, quits a running copy, puts the app in **Applications** and opens it; the same line updates it later. It asks for no password and changes nothing else (`scripts/install-mac.sh` is short enough to read first). The app's icon appears in the menu bar, at the top right; there is no Dock icon.

After an update macOS may ask whether the app may use its key in the Keychain, since the app has no Apple signature and each build looks new to it: press **Always Allow**.

<details>
<summary>The same by hand, or built on the Mac</summary>

**By hand.** Download `Silas-Portals-mac.zip` from the repository's release [Mac app](https://github.com/benburw3ll/silas-portals/releases/tag/mac-app), double-click it and drag `Silas Portals.app` into **Applications**. The app is signed ad hoc, not notarized, so macOS refuses to open a copy a browser downloaded until its quarantine mark is cleared. In Terminal:

```sh
xattr -dr com.apple.quarantine "/Applications/Silas Portals.app"
```

Then open it from Applications or Spotlight.

**Built on the Mac.** Install the Xcode Command Line Tools (`xcode-select --install`), Rust (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`), Node 26 and pnpm 12 (`npm i -g pnpm@12`). Then, in a clone of the repository:

```sh
pnpm install
pnpm screen build
bash scripts/install-mac.sh --from apps/screen/dist
```

</details>

**A new build for the line to install:** on GitHub, **Actions** → **Mac app** → **Run workflow** on `main`. It builds the app and puts the zip and its checksum on that release. A run on any other branch keeps its build as an artifact and never publishes it.

## Pair it with the hub

The pair window opens by itself the first time, and later from the menu-bar icon → **Pair…**. It shows one thing at a time and goes on by itself:

1. **Get Tailscale**, or **Sign in to Tailscale** (the account the hub uses), when the Mac isn't on the private network yet.
2. **Looking for your PC…**, then **Found your PC**. On the PC, open **Settings → Devices** and press **Add a Mac**; type the code it shows and press **Pair**.

The hub window opens. Menu-bar icon → **Open hub** or the hotkey brings it back later. Your portals stay signed in on the hub: there is nothing to sign in to on the Mac.

How it looks: the app asks Tailscale's own command on the Mac (`status --json`) which machines of your own network are online, and asks each for `/v1/health`, with no token and no code. Only one that answers as a hub is shown, and nothing is sent to it until you type a code. If it finds none, **Type the address instead** takes the hub's address, such as `hub.example.test`, and the code. The code field also takes the hub's whole pairing link.

**Can't reach your PC?** The window says so and shows the address it tries. Check that the PC is awake, that Silas Portals is running on it, and that Tailscale is on, on both. It keeps asking, and the hub's page comes back by itself.

## Open at login

Menu-bar icon → **Open at login**. At login the app starts quietly in the menu bar, with no window.

To remove the device: menu-bar icon → **Unpair this device**, which has the hub revoke the device and then forgets its token. If the hub can't be reached then, the Mac still forgets it and says so: revoke it on the hub, in Settings → Devices. Then drag the app to the Trash.
