# 0029. Where the data lives

- Status: Proposed (the owner accepts "encrypted at rest on the hub" for v1, or chooses the hosted path; a Needs Benny item on the Project asks)
- Date: 2026-11-07
- Deciders: Benny (owner), drafted by Claude
- Amends: [ADR-0013](0013-database-is-the-only-copy.md) and the disk-encryption paragraph of [ADR-0021](0021-encrypted-backups-recovery-key.md); supersedes nothing

## Context

The owner's wish is to keep no personal content on the hub's disk. Four ADRs touch where the data is (0003, 0013, 0019, 0021), and none says what the wish means for the design, what would meet it, what that costs and what must be true first.

What exists today:

- **The data home** (`apps/core/src/paths.ts`, `resolvePaths`) holds `silas-portals.db` with its `-wal` and `-shm` files, `blobs\<plugin>\<sha256>.<ext>` (images and MP4 clips, at most 25 MB each), `logs\core.log`, `backups\`, `core.json`, `core.lock` and `core.hold`.
- **The live database** is opened with `node:sqlite` (`apps/core/src/db/client.ts`, `openDatabase`) with `secure_delete = ON`, `journal_mode = WAL` and `synchronous = NORMAL`. `secure_delete` holds per connection, so it is set on every open of the live database (#336). Only the secrets table is encrypted, with the master key in Credential Manager (ADR-0004). Everything else, and every blob, is a plain file.
- **Backups** are sealed per file with AES-256-GCM, each file's key derived with HKDF-SHA-256 from the master key (`apps/core/src/backup/format.ts`), and go to a folder the owner picks (ADR-0021). The restore drill is `cli backup verify`.
- **`cli doctor`** reads whether BitLocker protects the data home's drive (`apps/core/src/ops/doctor.ts`, `probeDiskEncryption`, #336). Its "Disk encryption" line is ✓ "BitLocker on", or a warning for off or "cannot tell". It never turns BitLocker on. It warns when it can tell the data home sits in a synced folder.
- **Other plain files in the data home:** `logs\core.log` (core's logs are meant to carry ids and sizes, not content, but nothing tests that), the plain database copies in `backups\` that `cli install` makes before it swaps the app (kind `install`, 5 kept, `apps/core/src/db/backup.ts`), older plain daily and weekly copies from before ADR-0021 until they are pruned or deleted, and the `restore-<time>-replaced` folder a restore leaves (`docs/backups.md`). The backups' staging folder `backups\.work\` holds a plain copy only while a run makes or checks one.
- **Core is tied to a local file.** Plugins reach the database only through the async `ctx.db` (#72). Core itself still makes about 119 synchronous `.all()`, `.get()` and `.run()` calls with no arguments (`apps/core/src`, tests left out), and uses the raw `node:sqlite` connection or opens a database file itself in `core.ts`, `db/backup.ts`, `backup/` (`run.ts`, `snapshot.ts`, `restore.ts`, `stage.ts`, `db-check.ts`), `ops/backup.ts`, `ops/database.ts`, `ops/doctor.ts`, `ops/install.ts`, `ops/recovery-key.ts` and `plugins/switches.ts`. `db/migrate.ts` runs a raw `BEGIN IMMEDIATE`. The home lock (`home-lock.ts`) is a SQLite write transaction the operating system holds on `core.lock`. Backup, restore and doctor read the blob files from disk.
- **SQLite only.** ADR-0020 rule 11 keeps the database SQLite-compatible (libSQL/Turso or D1, not Postgres). Core uses PRAGMAs, `sqlite_master`, `json_set`, `RETURNING`, `ON CONFLICT DO UPDATE` and `ROW_NUMBER() OVER`.
- **Jobs run against the database every 10 seconds to a minute.** The scheduler wakes at least once a minute (`apps/core/src/jobs/scheduler.ts`, `MAX_SLEEP_MS`). The alerts job and the Hue job run every 10 seconds, and several core and portal jobs every minute.

## Decision

### v1: encrypted at rest on the hub

- **The live database and the blobs stay on the hub's own disk,** and that disk must be encrypted with BitLocker. `cli doctor` reports it, and the release gate checks that line on the owner's machine (`docs/testing/release-gate.md`).
- **Backups stay as ADR-0021 has them:** sealed before they are written, in the folder the owner picks.
- **`secure_delete` stays on** for every connection to the live database, so deleted rows are zeroed in the file.
- **The live database never sits in a synced folder.** This restates ADR-0021: the database and its write-ahead log would upload at different moments, so the cloud copy could be a half-write.

**This meets "nothing readable at rest", not "nothing on the disk".** The owner's content is on the hub's disk, as plain SQLite pages and plain image files inside an encrypted volume. A stolen, powered-off PC or a pulled disk gives nothing readable. Anyone or anything running as the owner on the unlocked PC can read it all, as it can read every other file of the owner's.

### The three designs for the stronger wish

1. **An encrypted volume for the data home.** A BitLocker-protected VHDX (or a VeraCrypt volume) mounted at login, with the data home inside it (`SILAS_HOME`). The content is still local, but unreadable without the volume's key even to someone holding the PC's own unlocked disk. No migration. No cost. Offline unchanged. Today's doctor gets this wrong, not just incomplete: it takes the drive letter from the data home's path without following junctions or folder mounts, so a volume mounted to a folder, or a home reached through a junction, is reported as the drive above it, and the synced-folder check has the same blind spot. A volume with its own drive letter is read correctly.
2. **A hosted SQLite-compatible database** (Turso/libSQL or Cloudflare D1) **plus an object store for the blobs** (R2), over TLS. The data leaves the disk. But core's file-coupled parts must be rewritten: backup, restore, migrate, doctor, install and the home lock. Every 10-second job pays a network hop. The hub stops working when the network or the provider is down. The provider holds the data. The migration is large. The cost is about $0 to $10 a month.
3. **A hosted Postgres.** Everything in (2), plus a dialect change. ADR-0020 rule 11 rejects it.

| Design                  | Recovery                                                                   | Offline                                          | Security                                                                          | Migration                                                                | Monthly cost |
| ----------------------- | -------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------ |
| v1: BitLocker + backups | ADR-0021 restore from the backup folder with the recovery key              | Unchanged                                        | Nothing readable on a powered-off disk; readable to anything running as the owner | None                                                                     | $0           |
| (1) Encrypted volume    | As v1, plus the volume's key: lost, the live copy is gone, backups restore | Unchanged                                        | As v1, and the data home stays sealed until the volume is mounted                 | None; one doctor check                                                   | $0           |
| (2) Hosted SQLite + R2  | The provider's own copies, plus the backups if core keeps writing them     | The hub stops when the provider can't be reached | Off the disk; the provider holds the data, in plain form apart from the secrets   | Large: core behind the async door, a blob store, every file-coupled part | about $0–$10 |
| (3) Hosted Postgres     | As (2)                                                                     | As (2)                                           | As (2)                                                                            | As (2), plus every SQLite-only query rewritten                           | as (2)       |

### The decision

- **v1 is BitLocker plus the encrypted backups,** as above.
- **(1) is the owner's option.** The owner may put the data home in an encrypted volume. Nothing in core changes for it. A doctor that follows junctions and folder mounts to the real volume gets its own issue when the owner takes this option.
- **(2) is the later path.** No migration toward it starts until every prerequisite below is met and ticked in its own issue:
  - [ ] **The rest of core behind the async door:** #72's scope extended to core, so the about 119 synchronous calls and every raw `node:sqlite` use listed above go through an awaited door a remote database can serve.
  - [ ] **A blob-store interface** that core's backup, restore and doctor use too, not only `ctx.blobs`, so the blobs can live in an object store.
  - [ ] **A home lock that doesn't need a local file,** and backup, restore, migrate, doctor and install rewritten for a database that is not a file.
  - [ ] **A provider decision with a cost cap:** which provider, its region, its free tier, and the most the owner pays a month before core stops writing there.
  - [ ] **An offline rule:** what runs when the database can't be reached. The doorbell automation, the jobs and the Telegram door each get an answer: queued, refused with a message, or run from a local copy.
  - [ ] **A security review** of the provider path: TLS, the token core holds, what the provider can read in the database and in the object store, and whether any columns or blobs are sealed before they leave.
  - [ ] **The owner's acceptance** that a provider holds the data.
- **(3) is rejected** by ADR-0020 rule 11.
- **ADR-0013 stands, amended:** the database is still the only copy, and this ADR says where it lives. The disk-encryption paragraph of ADR-0021 goes from "recommended" to required for v1. Nothing is superseded.
- **If the owner chooses the hosted path** in the Needs Benny item, this ADR is amended to say so, and the prerequisites become issues.

### What could go wrong, and the answer

1. **The live database or its WAL lands in a synced folder.** Forbidden, as above. `cli doctor` warns when it can tell (OneDrive's folders, and folders named like Dropbox's, Google Drive's or iCloud Drive's). A network share, another sync client, or a junction into a synced folder isn't detected: open.
2. **BitLocker is off or suspended and nobody notices.** A suspended volume reads as "Protection Off", so `cli doctor` warns. But nothing runs the doctor on a schedule: the release gate checks it once, and after that only a doctor run shows it. Without admin rights the line is often "cannot tell", which is a warning, not a pass: the release gate's check needs an elevated doctor run. "Protection On" is also true when BitLocker encrypted only the used space, so plain data deleted before it was turned on may still be readable in free space. A standing alert is open.
3. **The backup folder is itself unencrypted cloud storage.** Every file in it is sealed first (ADR-0021), so the provider sees ciphertext, file counts, sizes and times. The recovery key must never sit in the same account. Windows often saves BitLocker's recovery key to the owner's Microsoft account, which may be the account that holds a OneDrive backup folder; that key opens the disk, not the backups, but the owner should know where both are.
4. **The blobs are plain files with no protection beyond the disk.** True, as for the database. BitLocker covers them in v1, and the volume in (1) holds the whole data home, blobs included.
5. **`secure_delete` is off on a home made before #336.** The PRAGMA holds per connection and core sets it on every open, so such a home has it from its first start on a build with #336. Rows deleted before that may still sit in free pages, and the `-wal` file can hold recent page images until it is overwritten. Core never runs `VACUUM`. The plain copies in `backups\` made before #336 (the `install` ones and older daily and weekly ones) keep their free pages too. All of it is inside the encrypted disk. A one-time clean-up of the live file and those copies is open.
6. **The recovery key is the only way back, and it is lost.** There are two keys. The home's recovery key opens the backups (ADR-0021); `cli doctor` warns until a kept copy passes `recovery-key check`. BitLocker's own recovery key unlocks the disk when the PC's TPM refuses; if it is lost, the backups still restore onto a new disk with the home's recovery key. The home's recovery key lost together with the PC: the data is gone, and nobody can reset it. Option (1) adds a third key, the volume's.
7. **The hosted path's provider holds the data and the encryption key.** In (2) the provider encrypts at rest with keys it holds, so it can read everything except the secrets, which stay sealed under the master key in the hub's keyring. That is why the security review and the owner's acceptance are prerequisites. Sealing more columns before they leave would break queries on them: open, for the review.
8. **The hub stops when the network is down, and the doorbell automation with it.** Not in v1 or (1): the database is local, and the automations run with no network beyond what each portal needs. The doorbell and Telegram need the internet in every design, since their services are in the cloud. In (2) a provider outage alone would also stop the hub, which is why the offline rule is a prerequisite.
9. **The migration to hosted is started with the file-coupled parts still in core.** The prerequisites are a gate: each is its own issue with its own proof, and no migration work starts before every box is ticked. Nothing enforces that but review.

## Consequences

- **Easier:**
  - Nothing changes in core for v1. The protection is BitLocker, the backups and `secure_delete`, which are built.
  - The owner's stronger wish has a cheap, local option (1) and a planned path (2), not a rewrite discovered late.
- **Harder:**
  - The data is on the disk. Malware running as the owner, or anyone at the unlocked PC, can read it.
  - BitLocker becomes something the owner must keep on and keep a recovery key for.
- **Watch:**
  - The doctor's disk line on the owner's machine. "cannot tell" without admin rights is a warning, not a pass.
  - New file-coupled code in core: each one adds to the hosted path's prerequisites.
- **Revisit if:**
  - the owner chooses the hosted path;
  - a second screen or a second person needs the data away from this PC (ADR-0019);
  - `node:sqlite` can encrypt a live database without a native addon.

## Alternatives considered

- **Encrypting the live database** (SQLCipher and the like): `node:sqlite` can't, and the alternatives are native addons that ADR-0003 avoided (ADR-0021).
- **The live database in a synced folder,** to get it off the hub: corrupts, as above.
- **Hosted now:** the prerequisites aren't met, it costs offline behaviour and a provider holding the data, and even then the logs and the backups' staging folder (`backups\.work\`) stay on the disk.
- **A hosted Postgres:** a dialect change on top of the hosted path, rejected by ADR-0020 rule 11.
