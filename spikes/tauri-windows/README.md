# M2.0 shell spike (throwaway)

Tauri 2 widget windows on Windows, measured for [ADR-0010](../../docs/adr/0010-shell-spike-results.md). This branch is kept for reference and is never merged; M2.4 builds the real shell in `apps/desktop`.

- `src/main.rs`: N transparent, undecorated windows loading the built `apps/ui` `widget.html#/usage`. `window.__WB__` comes from an init script, as the real shell will do. Has a tray (show/hide, quit), stdin commands (`hide`, `show`, `quit`) and `--selftest`.
- `src/win.rs`: the Win32 subclass (tool window, pinned to the bottom, back to the bottom after any change) and read-only probes for the self-test.
- `measure.mjs` and `measure-tree.ps1`: bundle and start core, run the spike in several configurations, and sum the memory of each process tree.

```powershell
pnpm --filter @widgetbutler/app build
$env:CARGO_TARGET_DIR = "$env:LOCALAPPDATA\cargo-target\widgetbutler"
cargo build --release -j 8 --manifest-path spikes\tauri-windows\Cargo.toml
node spikes\tauri-windows\measure.mjs "$env:CARGO_TARGET_DIR\release\wb-spike.exe" <repo> <legacyRoot> <out.json> [zorder|manual]
```

The self-test takes keyboard focus for a moment in each run and hands it back.
