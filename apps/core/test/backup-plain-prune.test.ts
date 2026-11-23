import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeStatus } from '../src/backup/settings.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import {
  backupFileName,
  planPrune,
  pruneBackups,
  RETENTION,
  verifiedSnapshotAt,
} from '../src/db/backup.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { tempHome } from './helpers.ts'

const DAY = 24 * 60 * 60_000
const now = new Date('2026-06-15T12:00:00Z')
const ago = (days: number) => new Date(now.getTime() - days * DAY)

describe('planPrune: plain copies (#1151)', () => {
  it('removes an old daily copy once a newer verified snapshot exists, and keeps it while none does', () => {
    const old = backupFileName('daily', ago(40))
    const young = backupFileName('daily', ago(10))
    const names = [old, young]
    expect(planPrune(names, { snapshotAt: null, now })).toEqual([])
    // A verified snapshot older than the copy doesn't cover it.
    expect(planPrune(names, { snapshotAt: ago(41), now })).toEqual([])
    expect(planPrune(names, { snapshotAt: ago(1), now })).toEqual([old])
    // Weekly and premigrate copies past 30 days go the same way.
    const others = [backupFileName('weekly', ago(31)), backupFileName('premigrate', ago(90))]
    expect(planPrune(others, { snapshotAt: ago(1), now })).toEqual(others)
  })

  it('never removes a manual copy or one of the newest 5 install copies', () => {
    const manual = Array.from({ length: 30 }, (_, i) => backupFileName('manual', ago(100 + i)))
    const install = Array.from({ length: 8 }, (_, i) => backupFileName('install', ago(60 + i)))
    const doomed = planPrune([...manual, ...install], { snapshotAt: now, now })
    expect(doomed.some((n) => n.endsWith('-manual.db'))).toBe(false)
    // The three oldest install copies, however old the newest five are.
    expect(doomed.sort()).toEqual(install.slice(RETENTION.install).sort())
    // With no verified snapshot, not even those.
    expect(planPrune([...manual, ...install], { snapshotAt: null, now })).toEqual([])
  })

  it('removes an orphan -shm and -wal pair, and keeps a pair beside its .db', () => {
    const kept = backupFileName('install', ago(2))
    const orphan = 'older-name-20260101T030000Z-daily.db'
    const names = [kept, `${kept}-shm`, `${kept}-wal`, `${orphan}-shm`, `${orphan}-wal`]
    expect(planPrune(names, { snapshotAt: null, now }).sort()).toEqual(
      [`${orphan}-shm`, `${orphan}-wal`].sort(),
    )
  })
})

describe('pruneBackups on a folder (#1151)', () => {
  let home: string
  let cleanup: () => Promise<void>
  let db: Db
  beforeEach(async () => {
    ;({ home, cleanup } = await tempHome())
    db = openDatabase(join(home, 'synthetic.db'))
    await migrate(db.sqlite, [CORE_MIGRATIONS])
  })
  afterEach(async () => {
    db.close()
    await cleanup()
  })

  it('uses the last verified snapshot while its file is there, and never touches snapshots', async () => {
    const dir = join(home, 'backups')
    await mkdir(join(dir, 'blobs'), { recursive: true })
    const snapshot = 'silas-portals-20260614T070000Z-daily.snapshot'
    const oldDaily = backupFileName('daily', ago(45))
    const manual = backupFileName('manual', ago(200))
    for (const name of [snapshot, oldDaily, manual, 'blobs/synthetic.blob']) {
      await writeFile(join(dir, name), 'synthetic')
    }
    const last = {
      at: ago(1).toISOString(),
      verifiedAt: ago(1).toISOString(),
      kind: 'daily',
      name: snapshot,
      dir,
      place: 'home' as const,
      whole: true,
      fingerprint: 'synthetic',
    }
    expect(await verifiedSnapshotAt(db)).toBeNull()
    // Recorded, but its file is gone: nothing counts as verified.
    await writeStatus(db, {
      last: { ...last, name: 'gone.snapshot' },
      lastFolder: null,
      failed: null,
      pruneStopped: null,
      blobProblems: [],
    })
    expect(await verifiedSnapshotAt(db)).toBeNull()
    expect(await pruneBackups(dir, await verifiedSnapshotAt(db), now)).toEqual([])

    await writeStatus(db, {
      last,
      lastFolder: null,
      failed: null,
      pruneStopped: null,
      blobProblems: [],
    })
    expect(await verifiedSnapshotAt(db)).toEqual(ago(1))
    expect(await pruneBackups(dir, await verifiedSnapshotAt(db), now)).toEqual([oldDaily])
    expect((await readdir(dir)).sort()).toEqual(['blobs', manual, snapshot].sort())
    expect(await readdir(join(dir, 'blobs'))).toEqual(['synthetic.blob'])
  })
})
