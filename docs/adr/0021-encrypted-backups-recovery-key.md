# 0021. Encrypted backups and a recovery key

- Status: Accepted; disk encryption on the hub made required for v1 by [0029](0029-where-the-data-lives.md) (proposed)
- Date: 2026-11-05
- Deciders: Benny, drafted by Claude
- Supersedes: the backups part of [ADR-0003](0003-storage-sqlite-drizzle.md)

## Context

The database is the only copy of the owner's data (ADR-0013), and backups are its safety net. Today that net has holes:

- **Same disk.** The `core.backup` job copies the database once a night into the data home's `backups\` folder, keeping 7 daily and 4 weekly copies (ADR-0003). One disk failure, theft or fire takes the database and every backup together.
- **No photos or clips.** Blobs (`blobs\<plugin>\`, ADR-0016) are in no backup.
- **Not checked.** Nothing verifies a copy, there is no restore command, and `cli doctor` doesn't look at backups.
- **Tied to one Windows account.** Secrets inside the database are encrypted with the master key, which lives in Credential Manager (ADR-0004). A backup opened on another machine, or after the Windows profile is lost, has no key. ADR-0004 said the owner can export the master key as a recovery key; nothing does that yet.
- **Readable.** Apart from the secrets, a backup is a plain SQLite file. Putting it in a cloud folder as it is would hand the journal, the health data and the chat history to that provider and to anyone who gets into the account.

Three facts make a good design cheap:

- The database and the blobs are the whole home. The owner profile, settings, the AI ledger and chat memory are rows.
- A blob's id is the SHA-256 of its bytes, and a blob never changes once written.
- `node:crypto` already has every primitive this needs.

## Decision

**The live database stays on the hub's own disk,** never in a synced folder. The database and its write-ahead log would upload at different moments, so the cloud copy could be a half-write. `cli doctor` warns when it can tell the data home sits inside a synced folder.

**The owner picks a backup folder.** It is one per-home setting that only the owner sets, in the hub or with the `cli` (ADR-0013: nothing is written outside the data home unless the owner names a folder).

- Any folder works: OneDrive, iCloud Drive, Google Drive, Dropbox, a network share, a USB disk. Core only writes files; the folder's own client carries them away. Core gets no cloud API, account or upload code.
- Until it is set, backups stay in the data home's `backups\` folder, and `cli doctor` warns that there is no copy off this disk.

**What a backup holds:** the database, copied with SQLite's backup API and checked with `integrity_check`, and the blobs. Logs, `core.json`, `claude-limits.json`, the web view profile and a dev key file are left out.

**Snapshots and blobs are kept apart.**

- A **snapshot** is one file: the database and a manifest. The manifest says when and why it was made, the app and schema versions, and which blobs the home had (plugin, id, type, size). Restore takes a snapshot's time and kind from its manifest, never from its file name.
- **Each blob is copied once.** Blobs never change, so a blob is sealed and copied the first time a backup sees it, and later snapshots only list it.
- **A blob proves itself.** Its id is the hash of its bytes, so restore checks every blob against its id. A file swapped for another in the backup folder is refused.
- A snapshot is **whole** when every blob it lists is in the folder. `cli backup list` and restore say which snapshots are whole.
- **Pruning is careful.** A blob is removed from the backup folder only when no kept snapshot lists it. Pruning reads every kept snapshot's manifest first: if one can't be opened, nothing is pruned, and files made under another key are left alone.
- One archive holding everything would be simpler, but an hourly backup would then upload every photo and clip again each hour.

**Everything is encrypted before it is written,** snapshots and blobs alike, wherever they go.

- **Cipher:** AES-256-GCM from `node:crypto`, the same as the secrets (ADR-0004). No new dependency.
- **A key per file:** HKDF-SHA-256 of the home's master key, a random 32-byte salt that is new for every file written, and a label. Snapshots and blobs use different labels. The master key itself never encrypts bulk data.
- **In chunks:** each chunk has its own tag, its nonce comes from the chunk's number, and the number and a last-chunk mark are authenticated. An empty file still has one last chunk. A large file is never held in memory, and a cut-off or reordered file is refused. On restore, no chunk is written out before its tag is checked.
- **A small clear header:** the format version, the salt and a key id, authenticated with the first chunk. The key id is a short fingerprint derived from the master key under its own label. It lets restore say "this backup needs a different recovery key" instead of failing blindly.
- **Names give nothing away.** A snapshot's name carries its time and kind. A blob's file in the backup folder is named by a keyed hash, not by the hash of its content, so nobody can test whether a known file is among them.
- **Written atomically:** to a temporary name in the destination, then renamed. Restore ignores unfinished files.
- **One format for every kind,** including `premigrate` and `manual`, also inside the data home. On the hub itself a restore needs no typing, because the key is in the keyring.

**The recovery key is the home's master key,** in a form a person can keep.

- **Form:** a version prefix, the key in short groups of unambiguous letters and digits, and a checksum, so a typo is caught before anything is tried.
- **`cli recovery-key export`** shows it once, after a warning. It is the only command that prints a secret, and it refuses unless its output is a terminal, so the key can't land in a file, a pipe or an agent's transcript. Core records the date of the export, never the key.
- **`cli recovery-key check`** reads a key and says whether it is this home's, by comparing key ids. The owner can test the copy in the password manager without restoring anything.
- **`cli recovery-key import`** puts a key back in the keyring. It repairs a home whose keyring entry was lost, and restore uses the same step.
  - The key is proven first: it must open a stored secret, or, in a home with no secrets, match the key id the home has recorded in its database.
  - It never overwrites a keyring entry. A key that is being replaced is kept under an entry named by its key id, so the snapshots it made can still be opened.
- **Reading a key:** from a prompt that doesn't echo, or from stdin. It is never a command-line argument, and the docs show piping it from the clipboard, never typing it into a command.
- **Where it is kept:** in a password manager, or printed and stored away from the hub. Never in the backup folder, and never as a plain file in the same cloud account.
- **`cli doctor` warns until the key has been exported once.** Until then the backups can only be opened on this Windows account.
- **No passphrase.** The key is random, and backups run with nobody there.

**Restore** is `cli backup restore <snapshot>`, with core stopped.

- **The key:** from the keyring on the hub, or read as above on a new machine.
- **Staged first:** everything is decrypted and checked into a staging folder in the data home, and the database passes `integrity_check`, before anything is swapped in. A restore that fails while staging changes nothing.
- **A swap that can be finished.** The swap writes a marker first, moves the old database aside together with its write-ahead files, moves the staged files in, and removes the marker last. Core and the `cli` refuse to open a home that has the marker, and running restore again finishes the swap.
- **The key travels with the data.** After a restore, the home's master key is the backup's key, proven and written to the keyring as above. Secrets come back without being typed again, and the same recovery key opens the backups the new machine makes.
- **A home that already has data is refused** unless the owner says to replace it. Then restore first takes a snapshot of what is there. That home's previous key stays in the keyring under its key id, so the snapshot can still be opened.
- **A snapshot from a newer app is refused,** as a newer database is (ADR-0003).
- **Folder settings don't travel.** A snapshot holds the backup folder and any export folders as rows, and they name places on the machine it came from. Restore clears them and says so; the owner sets them again. So a restored home never writes into, or prunes, another hub's backup folder. Restoring onto another operating system comes with #73.
- **A restore is a move, not a copy.** The old hub and the restored one must not run at the same time (ADR-0019): they would fight over Telegram and spend each other's rotating tokens.

**When backups run:**

- **Hourly,** skipped when nothing changed since the last snapshot, plus the daily and weekly history. "Changed" ignores core's own bookkeeping, such as the run times the scheduler writes; otherwise no hour would ever be skipped. `premigrate` before any migration, as today, and `manual` from `cli backup now`.
- **Kept:** 24 hourly, 7 daily, 4 weekly and 5 premigrate. Manual ones stay until the owner deletes them.
- **Verified:** a snapshot counts as good once it has been read back and every chunk authenticated.
- **`cli doctor`** reports the last good backup, its age and where it is. It warns when the newest is over a day old, when no backup folder is set, and when the recovery key was never exported.

**The drill** never starts a second hub.

- **`cli backup verify <snapshot>`** stages a snapshot, checks it as restore would (every chunk, `integrity_check`, every blob against its id, a stored secret against the key) and throws the staging folder away. This is the owner's drill, and it is safe on real data.
- **Core's tests** do a full restore with synthetic data: a snapshot goes onto an empty home with a different key, and data, blobs and secrets come back.

**Disk encryption on the hub** (BitLocker, FileVault) is recommended in the setup docs. The live database and blobs are plain files; backup encryption protects only the copies.

## Consequences

- **Easier:**
  - A dead disk or a stolen PC costs at most the last hour, once the folder's client has uploaded it.
  - The folder's provider sees ciphertext. It can still see how many files there are, their sizes and kinds, and when they change.
  - Moving the hub to a new machine is one restore.
  - One key for the life of the data.
- **Harder:**
  - The recovery key is now the one thing the owner must not lose and must not leak. Lost together with the PC, the data is gone; nobody can reset it. Leaked together with the backup folder, everything is readable, stored tokens included.
  - We own a file format, and a mistake in it shows only at restore. The read-back after every write, the verify command and the restore test are there for that reason.
  - The first backup copies every blob, which can take a while.
- **Watch:**
  - **A synced folder is a mirror, not a vault.** The history protects against a bad change inside the app: a bug, a bad migration, a mistaken delete. It sits in the same folder, so against ransomware or a deleted folder only the provider's own version history and recycle bin help. A write-once target is a later option.
  - **Rotating tokens in an old snapshot may be spent.** After a restore, Ring and WHOOP may ask the owner to sign in again.
  - **A snapshot can arrive before its blobs.** The folder's client uploads in its own order, which is why snapshots are marked whole or not.
  - **Changing the key isn't built.** If the recovery key leaks, a new master key means re-encrypting the secrets and starting a new set of backups. That gets its own issue if it is ever needed.
- **Revisit if:**
  - the owner wants a target that isn't a folder (object storage): it would be a new writer for the same format;
  - blobs outgrow what a sync client handles well, such as long video;
  - a Mac becomes the hub (#73) and a restore has to cross operating systems.

## Alternatives considered

- **The live database in a synced folder:** corrupts, as above.
- **One archive with everything, every time:** self-contained, but it uploads every blob again with each backup.
- **A separate recovery key that wraps the master key in each backup:** two keys to keep track of, and a thief needs exactly the same things. The master key was meant to be exportable from the start (ADR-0004).
- **A passphrase the owner chooses:** weaker than a random key, and unattended backups would have to store it anyway.
- **Public-key encryption,** where the hub holds only the public half: it would stop the hub reading its own old backups, but the hub already holds the live data and the master key. It adds a second kind of key for no gain.
- **Re-encrypting restored secrets under the new machine's own key:** the owner would hold a different recovery key after every move, and old backups would need old keys.
- **An existing tool or format** (restic, age, an encrypted zip): a binary to ship, update and trust, or a new dependency, when `node:crypto` has every piece, and the handling of the master key would still be ours.
- **Encrypting the live database:** `node:sqlite` can't, and the alternatives are native addons that ADR-0003 avoided. Disk encryption covers a stolen PC.
- **Uploading through cloud APIs:** accounts, tokens, network code and new ways to fail inside core. A synced folder does the same with none of it.
