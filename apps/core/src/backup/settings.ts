// The backup's two rows in `settings` (owner "core"): the backup folder, which only the owner sets
// (`cli backup folder`, ADR-0013: nothing is written outside the data home unless the owner names
// a folder), and the status of the last runs, which `cli doctor` reports. Neither travels in a
// snapshot (db-check.ts strips them), and a restore clears them: they name places on this machine.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { hasTable, type Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

const FOLDER = { owner: 'core', key: 'backup.folder' } as const
const STATUS = { owner: 'core', key: 'backup.status' } as const
/** The key id of the master key this home's data is under; written at every start. */
const KEY_ID = { owner: 'core', key: 'key.id' } as const
/**
 * When a copy of the recovery key last passed `cli recovery-key check`, and which key it was: never
 * the key itself. The row keeps its first name ("exported"); only a passed check writes it (#272).
 */
const EXPORTED = { owner: 'core', key: 'recovery-key.exported' } as const

/** Where a snapshot went: the owner's backup folder, or the data home's backups folder. */
export const PLACES = ['folder', 'home'] as const
export type Place = (typeof PLACES)[number]

const LastGood = z.object({
  /** When the snapshot was made, from its manifest. */
  at: z.string(),
  /** When it was read back and every chunk authenticated. */
  verifiedAt: z.string(),
  kind: z.string(),
  name: z.string(),
  /** The folder it is in. */
  dir: z.string(),
  place: z.enum(PLACES),
  /** Every blob it lists was in its folder when it was verified. */
  whole: z.boolean(),
  /** What the database and blobs held: an hourly run with the same is skipped. */
  fingerprint: z.string(),
})
export type LastGood = z.output<typeof LastGood>

const Failure = z.object({
  at: z.string(),
  place: z.enum(PLACES),
  /** One line, with no key in it. */
  message: z.string(),
})
export type Failure = z.output<typeof Failure>

const Status = z.object({
  last: LastGood.nullable().catch(null),
  /** The last run that failed somewhere; cleared by the next run that reaches the same place. */
  failed: Failure.nullable().catch(null),
  /** The last run pruned nothing, because a snapshot under this key can't be opened: which. */
  pruneStopped: z.string().nullable().catch(null),
  /** The last good snapshot in the backup folder: a fallback to the data home doesn't replace it. */
  lastFolder: LastGood.nullable().catch(null),
  /** Home blobs the last run found damaged or unreadable (left out, or kept as their older copy). */
  blobProblems: z
    .array(
      z.object({
        plugin: z.string(),
        id: z.string(),
        problem: z.enum(['damaged', 'unreadable']),
        saved: z.boolean(),
      }),
    )
    .catch([]),
})
export type BackupStatus = z.output<typeof Status>

async function read(db: Db, row: { owner: string; key: string }): Promise<unknown> {
  if (!hasTable(db, 'settings')) return undefined
  const [found] = await db.orm
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, row.owner), eq(settings.key, row.key)))
  return found?.value
}

async function write(db: Db, row: { owner: string; key: string }, value: unknown): Promise<void> {
  const updatedAt = new Date().toISOString()
  await db.orm
    .insert(settings)
    .values({ ...row, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
}

/** The owner's backup folder, or null while none is set. */
export async function readFolder(db: Db): Promise<string | null> {
  const value = await read(db, FOLDER)
  return typeof value === 'string' && value !== '' ? value : null
}

/** Only `cli backup folder` calls this: the owner's command. */
export async function writeFolder(db: Db, folder: string | null): Promise<void> {
  if (folder === null) {
    await db.orm
      .delete(settings)
      .where(and(eq(settings.owner, FOLDER.owner), eq(settings.key, FOLDER.key)))
  } else await write(db, FOLDER, folder)
}

export async function readStatus(db: Db): Promise<BackupStatus> {
  const parsed = Status.safeParse((await read(db, STATUS)) ?? {})
  return parsed.success
    ? parsed.data
    : { last: null, failed: null, pruneStopped: null, lastFolder: null, blobProblems: [] }
}

export async function writeStatus(db: Db, status: BackupStatus): Promise<void> {
  await write(db, STATUS, status)
}

/** Notes the key id core runs with, when it changed. */
export async function recordKeyId(db: Db, keyId: string): Promise<void> {
  if ((await read(db, KEY_ID)) !== keyId) await write(db, KEY_ID, keyId)
}

export async function readKeyId(db: Db): Promise<string | null> {
  const value = await read(db, KEY_ID)
  return typeof value === 'string' ? value : null
}

const Exported = z.object({ at: z.string(), keyId: z.string() })
export type Exported = z.output<typeof Exported>

export async function readExported(db: Db): Promise<Exported | null> {
  const parsed = Exported.safeParse(await read(db, EXPORTED))
  return parsed.success ? parsed.data : null
}

export async function writeExported(db: Db, exported: Exported): Promise<void> {
  await write(db, EXPORTED, exported)
}
