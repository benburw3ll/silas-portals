// `cli recovery-key export | check | import` (ADR-0021). The recovery key is the home's master
// key in a form a person can keep. Export is the only command that prints a secret, and only to a
// terminal; check and import read a key from a prompt that doesn't echo, or from stdin, never
// from an argument. Nothing here logs; the export records its date and key id, never the key.
import { count } from 'drizzle-orm'
import { keyIdOf } from '../backup/format.ts'
import { keyStoreFor } from '../backup/keys.ts'
import { decodeRecoveryKey, encodeRecoveryKey, RecoveryKeyError } from '../backup/recovery-key.ts'
import { readKeyId, writeExported } from '../backup/settings.ts'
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

/** The recovery key, for the terminal only: `toTerminal` must be true. Records the date. */
export function exportRecoveryKey(config: Config, toTerminal: boolean): Promise<string> {
  if (!toTerminal) {
    throw new CliError(
      'recovery-key export shows the key only on a terminal, never into a file, a pipe or a log. ' +
        'Run it in a terminal window by itself.',
    )
  }
  return withDatabase(config, async (db) => {
    const key = await keyStoreFor(config).current()
    if (key === null) throw new CliError('This home has no master key yet: start core once first.')
    await writeExported(db, { at: new Date().toISOString(), keyId: keyIdOf(key) })
    return encodeRecoveryKey(key)
  })
}

export interface KeyCheck {
  keyId: string
  /** This home's key id: from its keyring, or as its database recorded it. */
  home: string | null
}

/** Whether a recovery key is this home's, by key id; restores nothing. */
export async function checkRecoveryKey(config: Config, text: string): Promise<KeyCheck> {
  const keyId = keyIdOf(decode(text))
  const current = await keyStoreFor(config).current()
  if (current !== null) return { keyId, home: keyIdOf(current) }
  const recorded = await withDatabase(config, readKeyId).catch(() => null)
  return { keyId, home: recorded }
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
export function importRecoveryKey(config: Config, text: string): Promise<KeyImport> {
  const key = decode(text)
  const keyId = keyIdOf(key)
  return withDatabase(config, async (db) => {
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
    const store = keyStoreFor(config)
    const current = await store.current()
    await store.makeCurrent(key)
    return {
      keyId,
      previous: current === null || keyIdOf(current) === keyId ? null : keyIdOf(current),
    }
  })
}
