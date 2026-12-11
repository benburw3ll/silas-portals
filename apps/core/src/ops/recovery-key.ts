// `cli recovery-key export | check | import` (ADR-0021). The recovery key is the home's master
// key in a form a person can keep. Export is the only command that prints a secret, and only to a
// terminal; check and import read a key from a prompt that doesn't echo, or from stdin, never
// from an argument. Nothing here logs. A passed check records its date and the key id, never the
// key: that, not the export, turns doctor's line to ✓, since only a check proves a copy was kept.
// For the same reason only a check records the key id as the home's (key.id), for import's proof.
// None of these needs the live database to open: they are how a damaged home is repaired.
import { count } from 'drizzle-orm'
import { keyIdOf } from '../backup/format.ts'
import { keyStoreFor, type KeyStore } from '../backup/keys.ts'
import { decodeRecoveryKey, encodeRecoveryKey, RecoveryKeyError } from '../backup/recovery-key.ts'
import { readKeyId, recordKeyId, writeExported } from '../backup/settings.ts'
import type { Config } from '../config.ts'
import { hasTable } from '../db/client.ts'
import { secrets } from '../db/schema/core.ts'
import { open } from '../secrets/crypto.ts'
import { CliError, withDatabase } from './database.ts'

function decode(text: string): Buffer {
  try {
    return decodeRecoveryKey(text)
  } catch (err) {
    if (err instanceof RecoveryKeyError) throw new CliError(err.message)
    throw err
  }
}

/** The recovery key, for the terminal only: `toTerminal` must be true. Records nothing. */
export async function exportRecoveryKey(
  config: Config,
  toTerminal: boolean,
  keys: KeyStore = keyStoreFor(config),
): Promise<string> {
  if (!toTerminal) {
    throw new CliError(
      'recovery-key export shows the key only on a terminal, never into a file, a pipe or a log. ' +
        'Run it in a terminal window by itself.',
    )
  }
  const key = await keys.current()
  if (key === null) throw new CliError('This home has no master key yet: start core once first.')
  return encodeRecoveryKey(key)
}

export interface KeyCheck {
  keyId: string
  /** This home's key id: from its keyring, or as its database recorded it. */
  home: string | null
  /** A passed check was recorded for `cli doctor`; false when it failed, or couldn't be written. */
  recorded: boolean
}

/**
 * Whether a recovery key is this home's, by key id; restores nothing. A passed check is recorded
 * when the home's key is in the keyring and its database takes the row; a check still passes
 * when the database can't (a damaged home), and says it wasn't recorded.
 */
export async function checkRecoveryKey(
  config: Config,
  text: string,
  keys: KeyStore = keyStoreFor(config),
): Promise<KeyCheck> {
  const keyId = keyIdOf(decode(text))
  const current = await keys.current()
  if (current === null) {
    const recorded = await withDatabase(config, readKeyId).catch(() => null)
    return { keyId, home: recorded, recorded: false }
  }
  const home = keyIdOf(current)
  if (home !== keyId) return { keyId, home, recorded: false }
  // Written only into a database whose b-trees check: quick_check is enough to know the pages a
  // one-row write walks are whole, and a damaged home is left exactly as it is for its restore.
  const recorded = await withDatabase(config, async (db) => {
    const check = db.sqlite.prepare('PRAGMA quick_check').all()
    if (check.length !== 1 || Object.values(check[0] ?? {})[0] !== 'ok') return false
    await writeExported(db, { at: new Date().toISOString(), keyId })
    // The owner holds the home's current key: it is the home's now, so a later import of it
    // works even in a home with no secrets whose key.id still named a key that was lost.
    await recordKeyId(db, keyId)
    return true
  }).catch(() => false)
  return { keyId, home, recorded }
}

export interface KeyImport {
  keyId: string
  /** The key the keyring held before, now kept under this id; null when it had none or this. */
  previous: string | null
}

/**
 * Puts a recovery key back in the keyring, as this home's master key. It is proven first: it must
 * open a stored secret or, in a home with none, match the key id the home recorded. The key it
 * replaces is kept under its key id, never lost.
 */
export async function importRecoveryKey(
  config: Config,
  text: string,
  keys: KeyStore = keyStoreFor(config),
): Promise<KeyImport> {
  const key = decode(text)
  const keyId = keyIdOf(key)
  await withDatabase(config, async (db) => {
    const stored = hasTable(db, 'secrets')
      ? ((await db.orm.select({ n: count() }).from(secrets))[0]?.n ?? 0)
      : 0
    if (stored > 0) {
      const [row] = await db.orm.select().from(secrets).limit(1)
      try {
        if (row !== undefined) open(key, row.name, row)
      } catch {
        throw new CliError(
          "That recovery key doesn't open this home's secrets: it is another home's.",
        )
      }
    } else {
      const recorded = await readKeyId(db)
      if (recorded === null) {
        throw new CliError(
          'This home has no secrets and no recorded key id, so nothing can prove the key is its own.',
        )
      }
      if (recorded !== keyId) throw new CliError("That recovery key isn't this home's.")
    }
  }).catch((err: unknown) => {
    if (err instanceof CliError) throw err
    // A damaged database: nothing here can prove the key, and a key is never put in unproven.
    throw new CliError(
      `The database can't be read (${err instanceof Error ? err.message : String(err)}), so ` +
        "nothing here can prove the key is this home's. A restore takes the key itself: " +
        '"cli backup restore <snapshot> --replace" keeps the damaged files and asks for it.',
    )
  })
  const current = await keys.current()
  await keys.makeCurrent(key)
  return {
    keyId,
    previous: current === null || keyIdOf(current) === keyId ? null : keyIdOf(current),
  }
}
