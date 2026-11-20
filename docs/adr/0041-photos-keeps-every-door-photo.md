# 0041. Photos keeps every door photo, with a copy in a folder of its own

- Status: Accepted (2026-11-19)
- Date: 2026-11-19
- Deciders: Benny (owner: asked for a portal that keeps the photos sent to the bot, and chose the three answers below); drafted by Claude
- Narrows: [0013](0013-database-is-the-only-copy.md) (a portal may have a folder of its own) and #746 (a photo with no caption is no longer a Physique check-in)

## Context

The owner often can't get pictures from the phone onto the PC. The bot already takes photos (#211): core fetches the largest size under its cap, offers it to the portals' photo claims in registry order, and the first claim wins (`PluginCommands.claimPhoto()`); an unclaimed photo goes to Silas for one turn and is gone. Only Physique claims photos, and since #746 it takes every photo with no caption as a check-in. An album no portal claims keeps only its first photo.

Copies leave the data home only through the owner's export folders (ADR-0013, data rule 12 of ADR-0020), and every portal writes to those, so turning one on for photos would turn it on for every portal's data.

On 2026-11-19 the owner was asked three questions and answered:

1. A photo with no caption goes to the new Photos portal; Physique takes a photo by its words ("this is my weekly check in", "physique check-in" and the like).
2. Photos keeps a copy of every photo, also the ones Physique or Silas take.
3. The photos stay in the app and are also written as plain files to a folder the owner picks, such as a synced cloud folder; deleting in the gallery deletes both.

## Decision

1. **A portal may keep every door photo.** `definePlugin({ keepPhoto })` takes each photo core fetched from a door, before any claim: a claimed one, one that goes to Silas, every photo of an album (also one no portal claimed, whose later photos core now fetches for this), and a late one (#86), which is fetched and kept at once while the rest of it still waits for the owner's press. A finding's photo (#505) is never kept. Each keeper runs under its own time limit; a failure is logged with ids and times only and never changes what the claim or Silas answers. A portal switched off keeps nothing. Photos is the only portal that ships one.
2. **A claim may be a fallback.** `photo.fallback: true` on a command's photo claim is asked after every other claim. Photos claims a photo with no caption as a fallback, so a portal's own open ask (Physique's appearance check, #686) still wins.
3. **A bare photo is Photos'.** Physique takes a photo by its words (`physique`, `check in`, `check-in`, `checkin`) unless the caption is a question, and any photo while its appearance ask is open. Every other caption goes to Silas, as before.
4. **A portal may have a folder of its own.** The owner sets it with `cli plugins folder <id> <path>` (and clears it with `--clear`); it is kept in core's settings (`portalFolders`) and cleared by a restore like the export folders. `ctx.exports.write()` writes that portal's copies straight into it, beside any export folders, and `ctx.exports.remove()` deletes a copy wherever `write()` put it. No portal has one by default, so ADR-0013 holds for every portal the owner hasn't given one.
5. **The blobs stay the source of truth.** Photos keeps each original in its blobs (ADR-0016), which the backups seal (ADR-0021); the folder holds copies.

## Consequences

- The owner sends any photo to the bot and finds it on the PC, in the gallery and in the folder.
- Photos sees the progress photos too, by the owner's choice, and with the folder in a synced place they leave the machine with the sync. The owner can clear the folder at any time; nothing else changes.
- A bare progress photo no longer becomes a check-in: the owner says so in the caption. The appearance check is unchanged.
- Every fetched photo is stored once more (the same bytes are one blob per portal), so the data home grows with the photos sent; the gallery's delete is the way to shrink it.
- A second keeper would see every photo too: adding one is a decision for a new ADR, not a default.

## Alternatives considered

- **Photos takes only unclaimed photos.** Simpler core, but the owner asked for every photo, and an unclaimed album would still lose its later photos.
- **The owner's export folders.** Already built, but they turn on copies for every portal, which ADR-0013 was written to stop.
- **The folder as the only store.** Nothing in the backups, a gallery that breaks when the folder is gone, and a portal that needs setup before it keeps anything.
- **Bare photos stay Physique's, Photos takes a keyword.** Keeps #746, but the common case (a photo for the PC) would need a word every time, and a forgotten word makes a check-in.
