# Photos

Keeps every photo sent to the bot, in a gallery the owner views, copies from and cleans up, and as plain files in a folder the owner picks (ADR-0041). It is how photos get from the phone to the PC.

## How a photo gets here

- **Every photo a door fetched** reaches `keepPhoto` before any portal's claim: a bare one, a check-in photo Physique takes, one asked about that Silas reads, every photo of an album, and a late one (kept at once; what else happens to it still waits for the owner's press). A finding's photo is never kept. The same bytes twice are one photo.
- **A room's photo for To-do** is kept twice: here, and by To-do with its room (ADR-0057). Deleting one copy does not delete the other.
- **A photo with no caption** is claimed by `/photos` as a fallback, after every other portal's claim, so it goes nowhere else: the reply is "Saved to Photos (3 today)." An album's later photos follow its first.
- **No AI** anywhere in this portal.

## The folder

Nothing leaves the data home until the owner sets the portal's own folder, once, in a terminal:

```
cli plugins folder photos "D:\Pictures\From phone"
```

From then on each new photo is also written there as `2026-01-02 09.05.07-3fa1.jpg` (when it came, in the owner's time zone, and four random characters). `cli plugins folder photos --clear` stops it; `cli doctor` shows it. The originals stay in the portal's blobs, which the backups seal.

## The widget

- A grid, newest first, 24 at a time with **Show more**; on the portal page it fills the width.
- A click enlarges one, with when it came, its size and caption, and **Copy** (to the clipboard, as PNG), **Save** (a download) and **Delete** (with a confirm). **Back** returns to the grid.
- **Select** turns the grid into checkboxes; **Delete n** asks once and deletes them all.
- Without a folder: one line saying the photos are only in the app, with the command to set one.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): how many photos are kept, and when the newest came; "--" before the first.

## Contract

- `photos.list` (a tool): `{ limit, offset }` → `{ items, total }`, newest first; each item has `id`, `at`, `day`, `mediaType`, `width`, `height`, `bytes`, `caption`, `fileName` and `inFolder`, never bytes.
- `photos.image` (not a tool): one photo as base64, for the widget.
- `photos.delete` (not a tool, not automatable, `risk: 'delete'`, may `ask`): up to 100 ids; removes the rows, their blobs and their copies in the folders.
- `/photos`: how many are kept and when the newest came.
- Events: `photos.updated` (`total`, `at`; retained) for the widget; the named event `photos.kept` (`id`, `at`), once per new photo.

## Data

- `photos_items` (class `media`): a UUIDv7 `id`, `blob_id` (unique), `media_type`, `width`, `height`, `bytes`, `caption`, `source` (`telegram`), `file_name`, `in_folder`, `day`, `created_at`, `updated_at`.
- Blobs: each photo's original, as Telegram's largest size under core's cap (Telegram sends photos compressed; a file sent as a document isn't read yet).
