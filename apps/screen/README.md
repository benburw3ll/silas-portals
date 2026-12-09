# The Mac app (`apps/screen`)

A small menu-bar app that shows Silas Portals on a Mac. It is a **screen** (ADR-0019, ADR-0092): the hub, core and every portal stay on the Windows PC, and the Mac reaches them over the private network (Tailscale: `https://<the hub's private name>` → `tailscale serve` → core's screens listener). The app has no core, no Node and no data of its own: only the hub's address and the device's name in its settings, and the device token in the Keychain.

What it has:

- **The pair window**, which asks for the hub's address and a pairing code made on the hub.
- **The hub window**, the hub's own pages (`hub.html`), with a window token of its own that ends when the window closes.
- **The menu-bar icon**: the hub's status (Hub: connected, Hub: unreachable, Not paired), Open hub, Pair… or Unpair this device, Open at login, Quit. No Dock icon.
- **A hotkey**, Control+Option+H (Ctrl+Alt+H on Windows), that shows or hides the hub window.

If the hub unpairs the device, the app closes the hub window, forgets the token, says "This device was unpaired" and opens the pair window.

## Develop

It builds on macOS and on Windows (Rust from `src-tauri/rust-toolchain.toml`, as for the Windows shell):

- `pnpm screen check`: rustfmt, clippy with warnings as errors, and the Rust tests (they run against a fake hub).
- `pnpm screen dev --hub <url>`: runs the app from source against a hub, such as a dev core's `http://127.0.0.1:<port>`. Plain HTTP is allowed only for `127.0.0.1`, `localhost` and `[::1]`.
- `pnpm screen dev --hub http://127.0.0.1:<port> --pair-code <code> --memory-store`: the whole flow with nothing typed and nothing written to the key store. `--pair-code` pairs at start, without the pair window; `--memory-store` keeps the device token in memory and saves no settings. Both are refused unless the hub is `127.0.0.1`, `localhost` or `[::1]`. The log (`screen.log` in the app's data folder) says each step: paired as the device's name, window token minted, hub window opened, hub window closed and token revoked; never a token or the code.
- `pnpm screen real-hub`: one test, ignored by `check`, that runs the app's own client and session code against a running core's screens listener: pair, whoami says `device`, mint the window's token, whoami with it says `child`, the list shows it, revoke it, and it then gets 401. It takes the hub and a fresh code from the environment and prints no token. In PowerShell: `$env:SILAS_SCREEN_TEST_HUB = 'http://127.0.0.1:<screensPort>'; $env:SILAS_SCREEN_TEST_CODE = '<code from cli devices pair>'; pnpm screen real-hub` (it runs `cargo test -- --ignored real_hub`).
- `pnpm screen build`: a release build. On a Mac it makes `apps/screen/dist/Silas Portals.app`, signed ad hoc, and `Silas-Portals-mac.zip` beside it; on Windows it stages `SilasPortalsScreen.exe`.

The routes and fields it uses on the hub are all in `src-tauri/src/contract.rs`.

## Install it on the Mac

The app is for Apple silicon Macs (M1 and later), macOS 11 or later.

### 1. Get the app

**Download it (no tools needed).** On GitHub, open the repository's **Actions** tab, pick the workflow **Mac app** on the left, press **Run workflow** (branch `main`), and open the run when it has finished. Under **Artifacts** at the bottom, download **silas-portals-mac**. Take the app only from a **Mac app** run on `main`, never from a pull request's run. GitHub keeps an artifact for 30 days, and you must be signed in to download one.

The download is a zip holding `Silas-Portals-mac.zip`; double-click both, and `Silas Portals.app` appears.

**Or build it on the Mac.** Install the Xcode Command Line Tools (`xcode-select --install`), Rust (`curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`), Node 26 and pnpm 12 (`npm i -g pnpm@12`). Then, in a clone of the repository:

```sh
pnpm install
pnpm screen build
```

The app is in `apps/screen/dist/Silas Portals.app`.

### 2. Move it to Applications and let it open

Drag `Silas Portals.app` into **Applications**. The app is signed ad hoc, not notarized, so macOS refuses to open a downloaded copy until its quarantine mark is cleared. In Terminal:

```sh
xattr -dr com.apple.quarantine "/Applications/Silas Portals.app"
```

Then open it from Applications or Spotlight. Its icon appears in the menu bar, at the top right; there is no Dock icon.

### 3. Pair it with the hub

1. The Mac must be on the private network (Tailscale signed in), and the hub reachable at its private name.
2. On the hub, make a pairing code for a new screen.
3. In the Mac app's pair window (it opens by itself the first time, or menu-bar icon → **Pair…**), type the hub's address, such as `hub.example.test`, and the code, then press **Pair**.

The hub window opens. Menu-bar icon → **Open hub** or the hotkey brings it back later.

### 4. Open at login

Menu-bar icon → **Open at login**. At login the app starts quietly in the menu bar, with no window.

To remove the device: menu-bar icon → **Unpair this device**, which has the hub revoke the device and then forgets its token. If the hub can't be reached then, the Mac still forgets it and says so: revoke it on the hub, in Settings → Devices. Then drag the app to the Trash.
