# Files

Keeps every photo, video and file sent to the bot, under Photos, Videos and Files tabs the owner views, saves from and cleans up, and as plain files in a folder the owner picks (ADR-0041, ADR-0078). It is how photos, videos and files get from the phone to the PC. Its id stays `photos` from before it kept videos and files: ids, tables and action names are public.

## How things get here

- **Every photo a door fetched** reaches `keepPhoto` before any portal's claim: a bare one, a check-in photo Physique takes, one asked about that Silas reads, every photo of an album, and a late one (kept at once; what else happens to it still waits for the owner's press). A finding's photo is never kept. The same bytes twice are one item.
- **Every video and file** (Telegram's video, video note, audio file or document, up to 20 MiB, the most Telegram hands a bot) reaches `keepFile` (ADR-0078): core fetches it only while this portal is on, no claim, Silas or AI sees it, and the reply is this portal's one line, "Saved to Files (1 video and 2 files today)." Over 20 MB, core says so and keeps nothing. A GIF and a voice note are not files. The bytes decide the tab: a picture sent as a file is a photo, an MP4 a video, anything else a file.
- **A room's photo for To-do** is kept twice: here, and by To-do with its room (ADR-0057). Deleting one copy does not delete the other.
- **A photo with no caption** is claimed by `/photos` as a fallback, after every other portal's claim, so it goes nowhere else: the reply is "Saved to Files (3 photos today)." An album's later photos follow its first.
- **No AI** anywhere in this portal, and **nothing here opens a file**: its name and type are the sender's app's word, the name cut to a plain one, used only to show it and to save it under.

## The folder

Nothing leaves the data home until the owner sets the portal's own folder, once, in a terminal:

```
cli plugins folder photos "D:\Pictures\From phone"
```

From then on each new item is also written there as `2026-01-02 09.05.07-3fa1.jpg` (when it came, in the owner's time zone, and four random characters; a file keeps its own extension, `.pdf`, `.zip`). `cli plugins folder photos --clear` stops it; `cli doctor` shows it. The originals stay in the portal's blobs, which the backups seal.

## The widget

- **Three tabs at the top:** Photos, Videos and Files, each with its count; Photos is first.
- **Photos:** a grid, newest first, 24 at a time with **Show more**; on the portal page it fills the width. A click enlarges one, with when it came, its size and caption, and **Copy** (to the clipboard, as PNG), **Save** (a download) and **Delete** (with a confirm). **Back** returns to the grid.
- **Videos and Files:** rows, newest first, each with its name (or its kind and day), length (a video), size and when it came. A click opens one: an MP4 plays in place; a file shows only what it is, with **Save** (a download) and **Delete**. A file's contents are never shown.
- **Select** turns the tab's items into checkboxes; **Delete n** asks once and deletes them all.
- Without a folder: one line saying the items are only in the app, with the command to set one.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): how many items are kept, and when the newest came; "--" before the first.

## Contract

- `photos.list` (a tool): `{ kind?, limit, offset }` → `{ items, total, counts }`, newest first; `kind` is `photo`, `video` or `file`, every kind when left out; `total` is that kind's, `counts` each kind's. Each item has `id`, `kind`, `at`, `day`, `mediaType`, `name`, `width`, `height`, `seconds`, `bytes`, `caption`, `fileName` and `inFolder`, never bytes.
- `photos.image` (not a tool): one photo as base64, for the widget.
- `photos.file` (not a tool, not automatable): one video or file as base64 with its name, for the widget to play an MP4 or save it.
- `photos.delete` (not a tool, not automatable, `risk: 'delete'`, may `ask`): up to 100 ids; removes the rows, their blobs and their copies in the folders.
- `/photos`: what is kept, by kind, and when the newest came.
- Events: `photos.updated` (`total`, `at`; retained) for the widget; the named event `photos.kept` (`id`, `at`), once per new item.

## Data

- `photos_items` (class `media`): a UUIDv7 `id`, `kind` (`photo`, `video` or `file`; rows from before ADR-0078 are photos), `blob_id` (unique), `media_type` (a photo's or MP4's from its bytes; another file's as Telegram named it), `name`, `seconds`, `width`, `height`, `bytes`, `caption`, `source` (`telegram`), `file_name`, `in_folder`, `day`, `created_at`, `updated_at`.
- Blobs: each photo's original, as Telegram's largest size under core's cap (Telegram sends photos compressed; send one as a file to keep the original); each video and file as it came, a file that isn't an image or MP4 as opaque bytes (`FILE_BLOB_TYPE`, a `.bin` blob).
