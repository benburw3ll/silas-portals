// Checks a copy of the database in a worker thread, so a large database never stalls core's event
// loop: SQLite's integrity_check and the hashing are synchronous. The live database is never opened
// here, only a copy in the data home's work folder.
//
// For a snapshot, the copy is first made fit to leave the home: the rows that name places on this
// machine (the backup folder, the export folders) and core's backup bookkeeping are removed, with
// secure_delete on so their bytes don't linger in free pages, and job errors (which may quote a
// path) are blanked. Then integrity_check, the schema (each owner's newest migration), and a
// fingerprint of the content that ignores core's own bookkeeping, so an hour in which only the
// scheduler wrote is skipped (ADR-0021).
import { Worker } from 'node:worker_threads'

export interface CopyCheck {
  /** integrity_check said "ok". */
  ok: boolean
  /** What integrity_check found, when it isn't ok (at most 10 lines). */
  problems: string[]
  /** Each owner's newest migration id ("core" or a plugin id). */
  schema: Record<string, string>
  /** A hash of the content, without core's bookkeeping; null when only checked. */
  fingerprint: string | null
}

/** The settings rows a snapshot never carries: places on this machine and backup bookkeeping. */
export const LOCAL_SETTINGS: readonly { owner: string; key: string }[] = [
  { owner: 'core', key: 'backup.folder' },
  { owner: 'core', key: 'backup.status' },
  // A portal's own folder (ADR-0041): a place on this machine, as the backup folder is.
  { owner: 'core', key: 'portal.folders' },
]

/** Written by core on its own, often: a change in them alone isn't a reason for a backup. */
const BOOKKEEPING_TABLES = ['jobs', 'telegram_updates']
const BOOKKEEPING_SETTINGS = [
  { owner: 'core', key: 'alive' },
  { owner: 'core', key: 'build' },
  ...LOCAL_SETTINGS,
]

// Plain JavaScript: a worker started from a string isn't type-stripped, and a bundle has no
// separate worker file to point at.
const WORKER = `
const { parentPort, workerData } = require('node:worker_threads')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const { file, prepare, fingerprint, local, bookTables, bookSettings, keyId } = workerData
const quote = (name) => '"' + String(name).replaceAll('"', '""') + '"'
const db = new DatabaseSync(file)
try {
  const hasTable = (name) =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined
  if (prepare) {
    db.exec('PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON')
    if (hasTable('settings')) {
      const del = db.prepare('DELETE FROM settings WHERE owner = ? AND key = ?')
      for (const row of local) del.run(row.owner, row.key)
      db.prepare(
        "UPDATE settings SET value = json_set(value, '$.exportFolders', json('null')) " +
          "WHERE owner = 'core' AND key = 'profile' AND json_valid(value)",
      ).run()
      // The id of the key that seals the snapshot, which a restore proves a home with no secrets
      // by: the live row keeps an earlier key's id when a new key took a lost one's place. Only
      // the value changes, so the fingerprint stays the same from one hour to the next.
      if (typeof keyId === 'string') {
        db.prepare(
          "UPDATE settings SET value = json_quote(?) WHERE owner = 'core' AND key = 'key.id'",
        ).run(keyId)
      }
    }
    if (hasTable('jobs')) db.exec('UPDATE jobs SET last_error = NULL')
  }
  const rows = db.prepare('PRAGMA integrity_check').all().map((r) => String(Object.values(r)[0]))
  const ok = rows.length === 1 && rows[0] === 'ok'
  const schema = {}
  if (hasTable('_migrations')) {
    for (const r of db.prepare('SELECT owner, max(id) AS id FROM _migrations GROUP BY owner').all()) {
      schema[r.owner] = r.id
    }
  }
  let print = null
  if (fingerprint && ok) {
    const hash = createHash('sha256')
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name)
      .filter((name) => !bookTables.includes(name))
    const skip = new Set(bookSettings.map((s) => s.owner + '\\u0000' + s.key))
    for (const table of tables) {
      hash.update('t' + table.length + ':' + table)
      let stmt
      try {
        stmt = db.prepare('SELECT * FROM ' + quote(table))
      } catch (err) {
        hash.update('e:' + String(err && err.message))
        continue
      }
      for (const row of stmt.iterate()) {
        if (table === 'settings' && skip.has(row.owner + '\\u0000' + row.key)) continue
        hash.update('r')
        for (const v of Object.values(row)) {
          if (v === null) hash.update('n')
          else if (typeof v === 'number' || typeof v === 'bigint') hash.update('d' + String(v) + ';')
          else if (typeof v === 'string') hash.update('s' + v.length + ':' + v)
          else hash.update('x' + v.length + ':').update(v)
        }
      }
    }
    print = hash.digest('hex')
  }
  parentPort.postMessage({ ok, problems: ok ? [] : rows.slice(0, 10), schema, fingerprint: print })
} finally {
  db.close()
}
`

/**
 * Checks the database copy at `file`: integrity_check and its schema, and with `prepare` first
 * strips what a snapshot never carries, records `keyId` (the sealing key's) as the copy's key id
 * and computes the change fingerprint. Runs in a worker.
 */
export function checkCopy(
  file: string,
  opts: { prepare: boolean; keyId?: string },
): Promise<CopyCheck> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(WORKER, {
      eval: true,
      workerData: {
        file,
        prepare: opts.prepare,
        fingerprint: opts.prepare,
        local: LOCAL_SETTINGS,
        bookTables: BOOKKEEPING_TABLES,
        bookSettings: BOOKKEEPING_SETTINGS,
        keyId: opts.keyId ?? null,
      },
    })
    let settled = false
    worker.once('message', (result: CopyCheck) => {
      settled = true
      resolve(result)
    })
    worker.once('error', (err) => {
      settled = true
      reject(err instanceof Error ? err : new Error(String(err)))
    })
    worker.once('exit', (code) => {
      if (!settled) reject(new Error(`the database check stopped (exit ${String(code)})`))
    })
  })
}
