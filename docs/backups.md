# Backups

Core backs up the whole data home, encrypted, to a folder the owner picks (ADR-0021, #71). This page says what is in a backup, where it goes, how to set it up and how to check it. The code is in `apps/core/src/backup/`.

> **Not built yet:** `cli backup restore` and the `cli recovery-key` commands come in the second part of #71. Until then a snapshot can be opened only with this home's master key, which is in Windows Credential Manager on this Windows account.

## What a backup holds

- **The database,** copied with SQLite's backup API (core keeps writing while it runs) and checked with `integrity_check`. It holds every portal's data, the settings, the owner profile, the AI ledger, chat memory and the secrets (which stay encrypted with the master key, ADR-0004).
- **The portals' files** (`blobs\`, ADR-0016): photos and clips.
- **Not:** logs, `core.json`, `claude-limits.json`, the dev key file, and the rows that name places on this machine (the backup folder and the export folders). Those rows are removed from the copy before it is sealed, so no snapshot carries them. Job errors in the copy are blanked too, since one may quote a path.

## Where it goes

- **The backup folder,** which only the owner sets, with `cli backup folder <folder>`. Any folder works: OneDrive, Google Drive, Dropbox, a network share, a USB disk. Core only writes files; the folder's own client carries them away. The folder must exist, be writable and sit outside the data home. Core never creates it, so an unplugged disk can't turn into a new empty folder.
- **Until one is set,** backups stay in the data home's `backups\` folder, and `cli doctor` warns that there is no copy off this disk.
- **When the folder fails** (offline, full, gone), the run says why, makes the snapshot in the data home instead, and `cli doctor` warns until a run reaches the folder again. Such a fallback is an `hourly` snapshot of the database that lists the portal files but seals none: the live files are on the same disk, so a second copy there would add nothing.
- **The data home itself** never goes in a synced folder: the database and its write-ahead log would upload at different moments. `cli doctor` warns when it can tell (OneDrive's folders, and folders named like Dropbox's, Google Drive's or iCloud Drive's).

What lands in a folder:

```
<folder>\silas-portals-20261106T120700Z-hourly.snapshot   the database and its manifest
<folder>\blobs\<keyed hash>.blob                          each portal file, once
```

A **snapshot** is one file holding a manifest and the database. Each **portal file** is sealed once, the first time a backup sees it, and later snapshots only list it, so an hourly backup doesn't upload every photo again. A snapshot is **whole** when every file it lists is in its folder. A synced folder may upload a snapshot before its files; `cli backup list` says which snapshots are whole.

## When it runs

| Kind         | When                                                                | Kept          |
| ------------ | ------------------------------------------------------------------- | ------------- |
| `hourly`     | `core.backup`, at 7 past each hour, when something changed          | 24            |
| `daily`      | the first run a day after the last daily or weekly                  | 7             |
| `weekly`     | the first run a week after the last weekly                          | 4             |
| `premigrate` | core's start, before it applies migrations, always in the data home | 5             |
| `manual`     | `cli backup now`                                                    | until deleted |

- "Changed" ignores core's own bookkeeping: the scheduler's run times, the alive and build notes, and the backup's own status. An hour in which only those changed makes no snapshot. Daily and weekly snapshots are made even when nothing changed.
- A run missed while the PC slept or was off runs once at the next start.
- A `premigrate` snapshot lists the portal files but seals none, so a start never waits on them; a migration doesn't touch them, and the live ones are on the same disk. It is whole only when the data home's `backups\` already holds them, as it does while no backup folder is set.
- **Retention** runs only after the new snapshot has been written and read back, so a failed run never removes an older good one. It reads every snapshot's manifest first: if one made under this home's key can't be opened, or its size doesn't match its manifest (cut short or added to), nothing is pruned and `cli doctor` names the file. The snapshot the run just made is always kept, even when the clock was wrong. A portal file is removed only when no kept snapshot lists it and it was written over 6 hours ago, so `cli backup now` and core's job can't remove each other's fresh files (a file still in the data home is listed by the newest snapshot, which is never pruned). Files made under another key are never touched, so two homes can share a folder.
- A snapshot dated ahead of the clock (after a wrong clock) doesn't put the next daily or weekly off.

## How it is encrypted

- **Everything is encrypted before it is written,** snapshots and portal files alike, wherever they go: AES-256-GCM from `node:crypto`, the same cipher as the secrets. No new dependency.
- **A key per file:** HKDF-SHA-256 of the home's master key, a random 32-byte salt that is new for every file, and a label (snapshots and files have different ones). The master key itself never encrypts bulk data.
- **In 64 KiB chunks,** each with its own tag. A chunk's nonce is its number, and the clear header, its number and a last-chunk mark are authenticated with it. A changed, reordered, cut-short or extended file is refused, and no chunk is used before its tag checks. An empty file is still one last chunk.
- **The clear header** holds the format version, the kind (snapshot or file), the salt and a key id: a short fingerprint of the master key, so a reader can say "this needs a different key" instead of failing blindly.
- **The manifest** is inside the encryption, so it is authenticated with the rest. It holds the time and kind (which are always read from it, never from the file name), the app and build, each owner's newest migration, the database's size and SHA-256, and each portal file's portal, id, type and size. No machine paths or user names.
- **Names give little away:** a snapshot's name carries its time and kind; a portal file's name is a keyed hash, not the hash of its content, so nobody can test whether a known photo is among them.
- **Written atomically:** to `.<name>.<random>.tmp` in the same folder, flushed to disk, then renamed. A crash leaves only a `.tmp` file, which every reader ignores and the next run removes once it is a day old. A file is never written over another: a snapshot whose name is taken gets `-2`. (Two processes could still pick the same name in the same instant; core's job and `cli backup now` make different kinds, so their names never meet.)
- **Read back:** a snapshot counts as good only once every chunk has been authenticated and the database matches its hash. Each portal file sealed by a run is read back and checked against its id; one that fails is removed, so the next run seals it again. A portal file already in the folder is listed again, and left untouched (so a sync client never sees it change), when it is sealed under this key at the size the home's file has. Otherwise it is sealed afresh, and the new copy replaces the old one only once it is complete and its bytes matched the id.
- **A broken source never costs a good copy:** when a portal file in the data home is damaged (its bytes no longer match its id) or can't be read, the run goes on without it. A good sealed copy from before is kept, never removed for that, and listed, so a restore brings it back; with none, the file is left out. `cli backup now` and `cli doctor` name each such file.
- **Sizes show:** the folder's provider can see how many files there are and how large, as ADR-0021 accepts.
- **Plain bytes stay home:** the copy of the database is made and checked in `backups\.work\` in the data home and removed straight after (`backup verify` stages there too); nothing plain is written to the backup folder. Anything a crash leaves in `.work\` goes once it is a day old.

## Commands

From a dev checkout: `pnpm silas <command>`. On the installed app, in the owner's own PowerShell:

```powershell
$app = "$env:LOCALAPPDATA\Programs\SilasPortals"
& "$app\node.exe" "$app\core\cli.mjs" <command>
```

- `backup folder` shows the folder; `backup folder <folder>` sets it (a full path); `backup folder none` clears it.
- `backup now` makes a `manual` snapshot in the folder (or the data home), reads it back and prints where it went. It exits 1 when the folder failed and the snapshot went to the data home instead.
- `backup list` lists the snapshots in the folder and in the data home, newest first: time and kind from each manifest, size, files, and whether it is whole. A snapshot made with another key, or one that can't be read, says so. Plain database copies (`cli install`'s, and older ones) are counted.
- `backup verify <snapshot>` stages a snapshot in the data home and checks it as a restore would: every chunk, the database's hash and `integrity_check`, that no newer app made it, every stored secret against the key, and every portal file against its id. Then it throws the staging folder away. It changes nothing in the home, so it is safe on real data. It exits 1 when a file is missing or doesn't match. `<snapshot>` is a file name from `backup list` or a full path.
- `doctor` shows the backup folder, the last good snapshot with its kind, age and place, and warns when no folder is set, when the folder failed, when the last good snapshot is over a day old or gone, when the last one went to the data home because the folder failed (with the age of the newest copy in the folder), when a portal file in the data home is damaged or can't be read, when pruning stopped, and when the data home sits in a synced folder. The recovery key's warning comes with the `recovery-key` commands (#71, part 2).

All of them work while core runs.

## The owner's first steps

Not yet run on the real machine. In the owner's PowerShell, with the app installed from a build that has this change:

1. Pick a folder off this disk, for example in OneDrive, and create it.
2. Set it: `& "$app\node.exe" "$app\core\cli.mjs" backup folder "D:\OneDrive\Silas backups"` (your own path).
3. Back up now: `& "$app\node.exe" "$app\core\cli.mjs" backup now`. The first one seals every portal file and can take a while.
4. Check it: `& "$app\node.exe" "$app\core\cli.mjs" backup list`, then `backup verify` with the name it shows.
5. `& "$app\node.exe" "$app\core\cli.mjs" doctor` should show ✓ for "Backup folder" and "Backups".

## Left as it was

- **`cli install`** still takes a plain database copy (kind `install`) in the data home's `backups\` before it swaps the app's folder, and so does core's start in the rare case the master key isn't in place before the migrations. Those never leave the data home.
- **Older plain copies** (`silas-portals-<time>-daily.db` and the like) from before this change stay in `backups\`. Delete them once a few encrypted snapshots exist.
- **A synced folder is a mirror, not a vault** (ADR-0021): against ransomware or a deleted folder, only the provider's own version history helps.
- **Disk encryption** (BitLocker) on the hub is recommended: the live database and files are plain; backup encryption protects only the copies.
