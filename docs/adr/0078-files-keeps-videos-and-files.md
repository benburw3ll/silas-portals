# 0078. Files: the Photos portal keeps videos and any file the owner sends, as bytes nothing opens

- Status: Accepted (2026-11-27: the owner's finding, "photos should be redone to files so i can send photos, videos, or files through telegram organized that way in 3 top tabs", and "fix all of that")
- Date: 2026-11-27
- Deciders: the owner (asked for it); drafted by Claude from the finding and the code as built
- Extends: [0041](0041-photos-keeps-every-door-photo.md), which kept only photos, and [0016](0016-plugin-secrets-callbacks-blobs.md), whose blob store kept only images and MP4s. Both stand for what they already said.

## Context

The Photos portal (ADR-0041) was how a photo got from the phone to the PC. The owner wants the same for videos and any other file, sent through Telegram and shown under three tabs: Photos, Videos and Files. Three things stood in the way:

- **Telegram's videos and documents were never fetched.** Core only knew they were there, and answered "I can't read files yet".
- **The blob store refused anything but an image or an MP4,** told from the bytes, so no caller could keep a PDF or a ZIP.
- **Telegram hands a bot no file over 20 MB,** whatever the bot does.

## Decision

1. **The Photos portal is renamed Files; its id stays `photos`.** Its tables, action and event names are public (`photos.*`), so only its display name changed. Existing photos carry over unchanged: a migration adds `kind` (every old row is a photo), `name` and `seconds`.
2. **A new hook, `keepFile`, beside `keepPhoto`.** Core hands every video and file it fetched to the portals that keep files, which return the one line Telegram answers with. Only a portal on `FILE_KEEPERS` may have one (`pnpm check`); today that is `photos`. A new keeper needs its own ADR, because it holds whatever the owner sends.
3. **Core fetches a video or file only while a keeper is on,** under 20 MiB (Telegram's limit for bots), with the capped download photos and voice notes already use. Over the cap: one line and nothing kept. With no keeper on, a file is not fetched and goes on as before. A GIF stays a GIF and a voice note stays a voice note. A forwarded or late file is kept all the same, as a photo is (ADR-0041): keeping acts on nothing else.
4. **No claim, no Silas and no AI ever sees a video or file.** Its caption stays with it. Silas can list what was kept (`photos.list`), never read a file's contents.
5. **The blob store keeps other files only for a caller that asks.** A put that names `FILE_BLOB_TYPE` keeps bytes that aren't an image or an MP4 as they came, under a `.bin` name. The default stays images and MP4s, so no other portal's put changes. Backups carry them like any blob.
6. **Core and the widget never open a file.** Its name and type are the sender's app's word: the name is cut to a plain name (no path, no control or reserved characters) and is used only to show it and to save it under. The widget hands a file back only as a download; it plays an MP4 in a `<video>` and shows nothing else's contents. A picture sent as a file goes under Photos and an MP4 under Videos, decided by its bytes.
7. **Class:** the table stays `media`. A file may hold anything, and `media` is already the class that keeps it off the AI by the owner's grid (ADR-0077) without new cells.

## Consequences

- The owner can send any file up to 20 MB to the bot and find it in Files, and in the portal's folder when one is set (`cli plugins folder photos <folder>`), under its own extension.
- Larger files need another way onto the PC. A local Bot API server would lift the cap; it isn't worth running for this.
- The blob store's contract grows by one type that nothing renders. Any new caller of `FILE_BLOB_TYPE` must keep that promise.
