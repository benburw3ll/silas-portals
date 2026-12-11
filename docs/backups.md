# Backups

Core backs up the whole data home, encrypted, to a folder the owner picks (ADR-0021, #71). This page says what is in a backup, where it goes, how to set it up, how to check it, how to keep the recovery key and how to restore. The code is in `apps/core/src/backup/`.

## What a backup holds

- **The database,** copied with SQLite's backup API (core keeps writing while it runs; a copy that starts inside one of core's writes tries again a moment later, up to five times in under a second) and checked with `integrity_check`. It holds every portal's data, the settings, the owner profile, the AI ledger, chat memory, the record of every Silas turn (ADR-0065: the words and answers, about 1 KB a turn, kept until `cli assistant turns forget`) and the secrets (which stay encrypted with the master key, ADR-0004).
- **The portals' files** (`blobs\`, ADR-0016): photos and clips.
- **Not:** logs, `core.json`, `claude-limits.json`, the dev key file, and the rows that name places on this machine (the backup folder and the export folders). Those rows are removed from the copy before it is sealed, so no snapshot carries them. Job errors in the copy are blanked too, since one may quote a path.

## Where it goes

- **The backup folder,** which only the owner sets, with `cli backup folder <folder>`. Any folder works: OneDrive, Google Drive, Dropbox, a network share, a USB disk. Core only writes files; the folder's own client carries them away. The folder must exist, be writable and sit outside the data home. Core never creates it, so an unplugged disk can't turn into a new empty folder.
- **Until one is set,** backups stay in the data home's `backups\` folder, and `cli doctor` warns that there is no copy off this disk.
- **Checked again at every run:** a folder that now leads into the data home (swapped for a link or junction since it was set) counts as a failed folder, below, and `cli doctor` says where it leads.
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
- `doctor` shows the backup folder, the last good snapshot with its kind, age and place, and warns when no folder is set, when the folder failed, when the last good snapshot is over a day old or gone, when the last one went to the data home because the folder failed (with the age of the newest copy in the folder), when a portal file in the data home is damaged or can't be read, when pruning stopped, when plain copies in the data home are past what the pruning keeps, or more than it keeps (21) or 500 MB of them are left ("Plain copies" below), when the data home sits in a synced folder, and until a kept copy of the recovery key has passed `recovery-key check`. A restore that was cut off is a ✗.
- `backup list` and `backup verify` open snapshots made under the home's earlier keys too (kept in the keyring under their key id), such as the `prerestore` snapshot a restore leaves.
- `recovery-key export`, `recovery-key check`, `recovery-key import` and `backup restore` are below.

The backup commands work while core runs; `backup restore` needs it quit.

## The recovery key

The recovery key is the home's master key (the one in Credential Manager that the secrets are encrypted with), in a form a person can keep: `SP1-` and 14 groups of four letters and digits, with a checksum, so a typo is caught before anything is tried. The backups are sealed under keys derived from it, so **without it a backup can't be opened anywhere but on this Windows account, and with it and a backup anyone can read everything**, stored tokens included.

- `recovery-key export` shows it, after a warning. It is the only command that prints a secret, and it refuses unless its output is a terminal, so the key can't land in a file, a pipe or a transcript. It records nothing: showing the key proves nobody kept it.
- `recovery-key check` reads a key and says whether it is this home's, by comparing key ids. Use it to test the copy in your password manager. It restores nothing. A passed check records the date and the key's id (never the key), and only that turns `cli doctor`'s "Recovery key" line to ✓.
- `recovery-key import` puts a key back in the keyring as this home's master key, for a home whose Credential Manager entry was lost. It must first open a stored secret or, in a home with none, match the key id the home recorded. The key it replaces is kept under an entry named by its key id (`master-key-id-<id>`), never lost. With a database too damaged to read, nothing can prove the key, so it refuses: restore a backup instead, which asks for the key itself.
- `check`, `import` and `backup restore` start without opening the live database (it may be the damaged thing they repair), whether the master key is in Credential Manager or in the dev key file. `backup restore` reads only copies of it. `check` records a passed check only in a database that passes `quick_check`; `import` must open it to prove the key.
- `check`, `import` and `backup restore` read the key from a prompt that shows nothing (paste, then Enter), or from stdin. Never type it into a command line, which other programs can read.
- Keep it in a password manager, or printed and put away from the PC. Never in the backup folder, and never as a plain file in the same cloud account.

## Restore

`backup restore <snapshot>` puts a snapshot back, onto this home or onto a fresh one on another machine. Quit Silas Portals first (the tray, then Quit): restore holds the home the way a running core does, and refuses while one runs.

1. **The key:** this home's key from the keyring, or a key kept under the snapshot's key id. Otherwise it asks for the recovery key.
2. **Staged and checked** in a `restore-<time>` folder in the data home's `backups\.work\` (which the next backup run clears, if a crash leaves one), as `backup verify` does. A portal file missing from the backup folder is taken from the home's own files when one with the same id is there (its bytes are hashed). If any file is still missing, nothing is restored unless you add `--partial`. A snapshot from a newer app is refused.
3. **A home that has data is refused** (it says what it found), unless you add `--replace`. A fresh home (core started once, nothing of yours in it) needs no `--replace`. Either way, a `prerestore` snapshot of what is there is made first in the data home's `backups\`, under the home's own key (the backup's, when the keyring has none), and read back, every portal file in it matched to its id. Pre-restore snapshots are kept until deleted. A **damaged** home database (it won't open, isn't a database, or fails `PRAGMA integrity_check`, run on a copy so the live files are never opened) gets no snapshot, since it can't be copied whole: its files are kept exactly as they are instead (step 5), and the restore goes on.
   - **"Has data"** means yours: portal files, stored secrets, settings rows other than the ones core and the portals write by themselves (core's alive, build and key id notes, the backup status, the recovery-key check, the bot menu marks, the alert outbox), and rows in any other table, the portals' included. Not counted: the tables core writes as it runs (migrations, jobs, tokens, Telegram updates, widget places and locks, confirms, alerts, daily summaries, the call audit) and a portal's `<id>_state` table, the one row of status it keeps by itself. A damaged database always counts. Either way, nothing is lost: a sound database is sealed into the safety snapshot first, and a replaced database is never deleted (step 5).
4. **Folder settings don't travel:** the backup folder and the export folders named places on the old machine, so the restored database has none. Set them again.
5. **The swap:** a marker file (`restore.json`) first; the backup's key becomes the home's master key, with the home's previous key kept under its key id; the old database (with its `-wal`, `-shm` and `-journal` files) and portal files are moved aside; the restored ones moved in; the staging folder removed, and the marker last. The replaced files stay as they were in `restore-<time>-replaced` in the data home (plain, inside the home), and restore names it: delete it once you are happy. While the marker is there, core won't start, the commands that work on the database refuse the home, and `cli doctor` reports it as a ✗. **Running `backup restore --finish` (or the same restore again) finishes a swap that was cut off**, asking for the recovery key if the keyring has lost it. It first proves the swap can be finished: the staging folder still holds the restored database, or the home's database is already the restored one, byte for byte (the marker holds its SHA-256). Otherwise it says what is wrong and changes nothing, except to put back the key the home's database is under if the cut-off run had already switched it (the backup's stays kept under its id).
6. **Proven:** every stored secret is opened with the home's key as it now is, after a restore and after `--finish`. With no stored secret, it says so plainly and relies on the key id the database recorded.

After a restore: start Silas Portals and run `cli doctor`. Ring and WHOOP may ask you to sign in again (their rotating tokens in an old snapshot may be spent). **Never run the old hub and the restored one at the same time:** they would fight over Telegram and spend each other's tokens.

## The owner's first steps

Not yet run on the real machine. In the owner's PowerShell, with the app installed from a build that has this change. Each block starts with the `$app` line, since a new PowerShell window has no variables from another.

1. Pick a folder off this disk, for example in OneDrive, and create it. Set it (your own path), back up now (the first one seals every portal file and can take a while), and list the snapshots:

   ```powershell
   $app = "$env:LOCALAPPDATA\Programs\SilasPortals"
   & "$app\node.exe" "$app\core\cli.mjs" backup folder "D:\OneDrive\Silas backups"
   & "$app\node.exe" "$app\core\cli.mjs" backup now
   & "$app\node.exe" "$app\core\cli.mjs" backup list
   ```

2. Check the newest snapshot with the name `backup list` showed. That is the restore drill: it checks everything a restore would, and changes nothing.

   ```powershell
   $app = "$env:LOCALAPPDATA\Programs\SilasPortals"
   & "$app\node.exe" "$app\core\cli.mjs" backup verify "<name from backup list>"
   ```

3. Keep the recovery key. Open a new PowerShell window by itself, run this, copy the key into your password manager, then close the window:

   ```powershell
   $app = "$env:LOCALAPPDATA\Programs\SilasPortals"
   & "$app\node.exe" "$app\core\cli.mjs" recovery-key export
   ```

4. Test the copy you kept: copy it from the password manager, run this, then clear the clipboard. A passed check is what turns the doctor's "Recovery key" line to ✓.

   ```powershell
   $app = "$env:LOCALAPPDATA\Programs\SilasPortals"
   Get-Clipboard | & "$app\node.exe" "$app\core\cli.mjs" recovery-key check
   & "$app\node.exe" "$app\core\cli.mjs" doctor
   ```

   The doctor should show ✓ for "Backup folder", "Backups" and "Recovery key".

On a new machine: install the app and start it once, copy the backup folder there (or let its client sync it), quit Silas Portals (the tray, then Quit), then run this and paste the recovery key when it asks. A home that has only been started once needs no `--replace`.

```powershell
$app = "$env:LOCALAPPDATA\Programs\SilasPortals"
& "$app\node.exe" "$app\core\cli.mjs" backup restore "<full path to the snapshot>"
```

When this machine's data home is damaged (the doctor or core says the database is malformed): quit Silas Portals, then restore over it. The damaged files are kept in `restore-<time>-replaced` in the data home.

```powershell
$app = "$env:LOCALAPPDATA\Programs\SilasPortals"
& "$app\node.exe" "$app\core\cli.mjs" backup restore "<full path to the snapshot>" --replace
```

## Plain copies

A plain copy is the whole database, unencrypted, in the data home's `backups\` folder as `silas-portals-<time>-<kind>.db`. They never leave the data home, and the backup folder never holds one.

| Kind         | Made by                                                                       | Goes when                                                             |
| ------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `install`    | `cli install`, before it swaps the app's folder                               | it isn't among the newest 5 and a verified snapshot is newer than it  |
| `premigrate` | core's start, only when the master key isn't in place before the migrations   | it is over 30 days old (or past the newest 5) and a snapshot is newer |
| `daily`      | nothing since the encrypted snapshots (ADR-0021); older homes still have some | it is over 30 days old (or past the newest 7) and a snapshot is newer |
| `weekly`     | the same                                                                      | it is over 30 days old (or past the newest 4) and a snapshot is newer |
| `manual`     | nothing since the encrypted snapshots; older homes may still have some        | never by itself: delete the ones you no longer need                   |

- **"A verified snapshot is newer"** means the last good snapshot the backup status records (one that was written and read back, every chunk authenticated) was made after the copy, and its file is still there. With none, no plain copy is removed at all, so a home whose snapshots have never worked keeps every fallback.
- **When:** the prune runs after each plain copy is made: `cli install`'s, and core's start when it makes a plain `premigrate` copy. A copy that is due waits for the next of those.
- **Leftovers:** a `-shm` or `-wal` file in `backups\` whose `.db` is gone (such as those left under the product's old name when an old home was adopted) goes in the same prune. One beside its `.db` stays.
- **Logs** say how many files went, never their names or any path outside the data home.
- **`cli doctor`'s "Plain copies" line** says how many are left and their total size. It warns when some are past what the pruning keeps (each kind's newest copies, and 30 days for `daily`, `weekly` and `premigrate` ones), since those wait for the next prune; when those it keeps pass 21 (every kind's newest copies added up, so only `manual` ones can) or 500 MB; and names the `manual` ones when they are most of it, since nothing removes those (#1207).

## Left as it was

- **`cli install`** still takes a plain database copy (kind `install`) before it swaps the app's folder, and so does core's start in the rare case the master key isn't in place before the migrations ("Plain copies" above says when they go).
- **A synced folder is a mirror, not a vault** (ADR-0021): against ransomware or a deleted folder, only the provider's own version history helps.
- **Disk encryption** (BitLocker) on the hub is required for v1 (ADR-0029, where the data lives): the live database and files are plain; backup encryption protects only the copies. `cli doctor` says whether the data home's disk is encrypted (its "Disk encryption" line); it only reads the status and never turns BitLocker on. It asks Explorer's BitLocker property first, which needs no admin rights: Microsoft does not document its values, so it reads 1, 3 and 5 as on, 2 as off, and anything else as "cannot tell". Then it asks `manage-bde` and the CIM status, which need admin rights. When nothing answers for lack of rights, the line says "cannot tell (access denied)"; an admin probe that runs past 4 seconds says "cannot tell (timed out)".
- **Changing the key isn't built** (ADR-0021): if the recovery key leaks, a new master key means re-encrypting the secrets and starting a new set of backups.
- **Restoring onto another operating system** comes with #73.
