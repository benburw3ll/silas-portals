// The fossils migration: what only the widget windows (ADR-0039), the plugin modes (M8) and jobs
// no code defines any more left behind goes, and the owner's rows beside them stay. Synthetic rows.
import { cp, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'

const AT = '2030-01-02T00:00:00.000Z'

describe('the fossils migration', () => {
  it('drops the widget windows’ tables and deletes rows nothing reads, and only those', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'silas-fossils-'))
    try {
      // Every core migration before this one, as a home from before it has them.
      const before = join(dir, 'before')
      for (const e of await readdir(CORE_MIGRATIONS.dir, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name.endsWith('_fossils')) continue
        await cp(join(CORE_MIGRATIONS.dir, e.name), join(before, e.name), { recursive: true })
      }
      const db = openDatabase(':memory:')
      await migrate(db.sqlite, [{ owner: 'core', dir: before }])
      const setting = db.sqlite.prepare(
        'INSERT INTO settings (owner, key, value, updated_at) VALUES (?, ?, ?, ?)',
      )
      for (const [owner, key] of [
        ['layout', 'sizes'],
        ['layout', 'scene.mode'],
        ['weight', 'mode'],
        ['layout', 'scene.slots'],
        ['weight', 'unit'],
      ] as const) {
        setting.run(owner, key, '"x"', AT)
      }
      const job = db.sqlite.prepare('INSERT INTO jobs (name, covered_until) VALUES (?, ?)')
      for (const name of ['weight.import', 'core.legacyActions', 'weight.export']) job.run(name, AT)
      db.sqlite
        .prepare(
          'INSERT INTO layout_positions (setup, widget, monitor, x, y, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run('s1', 'example', 'm1', 1, 2, AT)

      await migrate(db.sqlite, [CORE_MIGRATIONS])
      const tables = db.sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'layout_%'")
        .all()
      expect(tables).toEqual([])
      expect(
        db.sqlite.prepare('SELECT owner, key FROM settings ORDER BY owner, key').all(),
      ).toEqual([
        { owner: 'layout', key: 'scene.slots' },
        { owner: 'weight', key: 'unit' },
      ])
      expect(db.sqlite.prepare('SELECT name FROM jobs').all()).toEqual([{ name: 'weight.export' }])
      db.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
    // It copies every earlier migration to disk first: on a runner busy with five other jobs
    // that alone passed the default 5 s once (5,018 ms, PR #1058).
  }, 20_000)
})
