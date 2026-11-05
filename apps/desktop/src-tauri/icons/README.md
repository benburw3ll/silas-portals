# Icons

The Silas Portals mark: a lit doorway with an S in it, framed by one ring, on a dark tile.

- `icon.svg` is the master, on a 128 grid. `icon-16.svg`, `icon-24.svg` and `icon-32.svg` are the same mark tuned for those sizes (whole-pixel edges, a heavier S), so it stays sharp in the tray and the taskbar.
- `icon.ico` holds one PNG per size: 16, 24 and 32 from their tuned files, and 48, 64, 128 and 256 from `icon.svg`. `apps/ui/public/favicon.ico` (the hub and widget pages) holds 16 to 64 the same way.
- `docs/readme/logo.svg` is a copy of `icon.svg`. `docs/readme/avatar.svg` is the mark without its tile, for round pictures such as the Telegram bot's (rendered at 512 px).

To change the mark, edit the SVGs, rasterise each one at its size with any SVG renderer (these were made with resvg), and repack both ICOs.
