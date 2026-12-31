# Files

Keeps every photo, video and file sent to the bot, under Photos, Videos and Files tabs the owner views, saves from and cleans up, and as plain files in a folder the owner picks (ADR-0041, ADR-0078). It is how photos, videos and files get from the phone to the PC, and how a photo on the PC gets to the phone: add it in the widget and send it to the chat (ADR-0081). Its id stays `photos` from before it kept videos and files: ids, tables and action names are public.

## How things get here

- **Every photo a door fetched** reaches `keepPhoto` before any portal's claim: a bare one, a check-in photo Physique takes, one asked about that Silas reads, every photo of an album, and a late one (kept at once; what else happens to it still waits for the owner's press). A finding's photo is never kept. The same bytes twice are one item.
- **Every video and file** (Telegram's video, video note, audio file or document, up to 20 MiB, the most Telegram hands a bot) reaches `keepFile` (ADR-0078): core fetches it only while this portal is on, no claim, Silas or AI sees it, and the reply is this portal's one line, "Saved to Files (1 video and 2 files today)." Over 20 MB, core says so and keeps nothing. A GIF and a voice note are not files. The bytes decide the tab: a picture sent as a file is a photo, an MP4 a video, anything else a file.
- **A room's photo for To-do** is kept twice: here, and by To-do with its room (ADR-0057). Deleting one copy does not delete the other.
- **A photo with no caption** is claimed by `/photos` as a fallback, after every other portal's claim, so it goes nowhere else: the reply is "Saved to Files (3 photos today)." An album's later photos follow its first.
- **A photo added in the widget** (ADR-0081) is kept like one sent to the bot, through `photos.add`: the same blob, row and folder copy, the same bytes once. Nothing is kept before the owner presses **Send to Telegram** or **Just keep it**.
- **No AI** anywhere in this portal, and **nothing here opens a file**: its name and type are the sender's app's word, the name cut to a plain one, used only to show it and to save it under.

## The folder

Each new item is also copied into the profile's export folders, when the owner set any (ADR-0013), under `Files\`, as every portal's copies are; the hub's consent grid can keep the `media` class from every folder, the portal's own below too. Beyond those, nothing leaves the data home until the owner sets the portal's own folder, once, in a terminal:

```
cli plugins folder photos "D:\Pictures\From phone"
```

From then on each new item is also written there as `2026-01-02 09.05.07-3fa1c2d9.jpg` (when it came, in the owner's time zone, and eight random characters, so an album landing in one second doesn't share a name; names kept before have four; a file keeps its own extension, `.pdf`, `.zip`). `cli plugins folder photos --clear` stops it; `cli doctor` shows it. The originals stay in the portal's blobs, which the backups seal.

## To the phone

**Send to Telegram** puts a kept photo in the owner's chat with the bot, where the phone saves it with one tap. It goes as the portal's own alert, `photos.toPhone`, with the photo and one line (ADR-0081): core sends it through its own bot, tries once more when Telegram can't be reached, and counts it toward the hourly limit. Only the owner's press sends: no tool, automation or job reaches `photos.send`.

- Telegram takes a JPEG or PNG of at most 10 MB whose sides add up to 10,000 px at most and that is at most 20 times longer than wide. Any other photo (a GIF or WebP, a larger one, a long strip) goes as a JPEG copy the widget makes, at most 2,560 px on its long side, a strip with white at its sides; the original stays in Files.
- Telegram shows a photo shrunk. The original is the one in Files; videos and files are not sent.
- The switch is "Photo sent to the phone" in the hub's alert settings. With the `media` class kept off Telegram (ADR-0077), core sends its neutral line and no photo.

## The widget

- **Three tabs at the top:** Photos, Videos and Files, each with its count; Photos is first.
- **Photos:** a grid, newest first, 24 at a time with **Show more**, up to the newest 500; on the portal page it fills the width. A click enlarges one, with when it came, its size and caption, and **Copy** (to the clipboard, as PNG), **Save** (a download) and **Delete** (with a confirm). **Back** returns to the grid.
- **Paste image** (the Photos tab) takes the picture on the clipboard, such as a screenshot just taken; Ctrl+V anywhere in the portal's window does the same, and takes copied image files too, which the button can't read. It is not shown where the page can't read a clipboard.
- **Add photo** opens a file chooser for images, the first ten of which are added; image files dropped on the widget do the same.
- Pasted, chosen and dropped photos wait as previews with **Send to Telegram** (keeps them, then sends each to the chat), **Just keep it** and **Cancel**; one line then says what happened. An enlarged photo has **Send to Telegram** too. The desktop shell takes file drops itself, so there a drop does nothing: use the button or a paste.
- **Videos and Files:** rows, newest first, each with its name (or its kind and day), length (a video), size and when it came. A click opens one: an MP4 plays in place; a file shows only what it is, with **Save** (a download) and **Delete**. A file's contents are never shown.
- **Select** turns the tab's items into checkboxes; **Delete n** asks once and deletes them all.
- Without a folder: one line saying the items are only in the app, with the command to set one.
- **One-line words** (`compact`, #295; nothing draws them since ADR-0039, when the rail's `line` glance took that place): how many items are kept, and when the newest came; "--" before the first.

## Contract

- `photos.list` (a tool): `{ kind?, limit, offset }` → `{ items, total, counts }`, newest first; `kind` is `photo`, `video` or `file`, every kind when left out; `total` is that kind's, `counts` each kind's. Each item has `id`, `kind`, `at`, `day`, `mediaType`, `name`, `width`, `height`, `seconds`, `bytes`, `caption`, `fileName` and `inFolder`, never bytes.
- `photos.image` (not a tool): one photo as base64, for the widget.
- `photos.look` (a tool, ADR-0098): `{ id? }` → `{ item, lookPhoto }`: one kept photo put back in front of Silas when the owner asks him to look at it again, by its id or the newest photo. Never a video or a file. After it, every change of that turn waits for Run. Not offered while the owner keeps media from the AI.
- `photos.file` (not a tool, not automatable): one video or file as base64 with its name, for the widget to play an MP4 or save it.
- `photos.add` (not a tool, not automatable): `{ data, width?, height? }` → `{ id, added, total }`; `data` is base64, a JPEG, PNG, GIF or WebP of at most 20 MB. The same bytes as a kept photo answer its `id` with `added: false`.
- `photos.send` (not a tool, not automatable): `{ id, copy? }` → `{ status }`, the alert's status (`sent`, `off`, `no-telegram`, `cooldown`, `failed`); `copy` is the widget's JPEG of a photo Telegram would not take as it is. A video or a file is refused.
- Alert: `photos.toPhone`, raised only by `photos.send`, closed as it goes.
- `photos.delete` (not a tool, not automatable, `risk: 'delete'`, may `ask`): up to 100 ids; removes their blobs and their copies in the folders, then the rows of the items whose blob went. An item whose blob can't be removed (a file held open) keeps its row, and the delete fails saying how many, so trying again finishes it.
- `/photos`: what is kept, by kind, and when the newest came.
- Events: `photos.updated` (`total`, `at`; retained) for the widget; the named event `photos.kept` (`id`, `at`), once per new item.

## Data

- `photos_items` (class `media`): a UUIDv7 `id`, `kind` (`photo`, `video` or `file`; rows from before ADR-0078 are photos), `blob_id` (unique), `media_type` (a photo's or MP4's from its bytes; another file's as Telegram named it), `name`, `seconds`, `width`, `height`, `bytes`, `caption`, `source` (`telegram`, or `desktop` for one added in the widget), `file_name`, `in_folder`, `day`, `created_at`, `updated_at`.
- Blobs: each photo's original, as Telegram's largest size under core's cap (Telegram sends photos compressed; send one as a file to keep the original); each video and file as it came, a file that isn't an image or MP4 as opaque bytes (`FILE_BLOB_TYPE`, a `.bin` blob).
