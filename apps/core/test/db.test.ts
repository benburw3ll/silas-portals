import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { backupDatabase, backupFileName, planPrune, runScheduledBackup } from '../src/db/backup.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import {
  DatabaseNewerError,
  migrate,
  MigrationChangedError,
  type MigrationSource,
} from '../src/db/migrate.ts'
import { settings } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { tempHome } from './helpers.ts'

let dir: string
let cleanup: () => Promise<void>
let db: Db
beforeEach(async () => {
  ;({ home: dir, cleanup } = await tempHome())
  db = openDatabase(join(dir, 'test.db'))
})
afterEach(async () => {
  db.close()
  await cleanup()
})

/** Writes a throwaway migration folder: { id: sql }. */
async function writeMigrations(name: string, migrations: Record<string, string>): Promise<string> {
  const root = join(dir, name)
  for (const [id, sql] of Object.entries(migrations)) {
    await mkdir(join(root, id), { recursive: true })
    await writeFile(join(root, id, 'migration.sql'), sql)
  }
  return root
}

const tables = (sqlite: DatabaseSync): string[] =>
  (
    sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as {
      name: string
    }[]
  ).map((r) => r.name)

describe('migrate', () => {
  it('applies the core migrations once', async () => {
    const first = await migrate(db.sqlite, [CORE_MIGRATIONS])
    expect(first.applied.map((a) => a.owner)).toContain('core')
    expect(tables(db.sqlite)).toEqual(expect.arrayContaining(['_migrations', 'settings']))
    expect((await migrate(db.sqlite, [CORE_MIGRATIONS])).applied).toEqual([])
  })

  it('round-trips JSON settings through Drizzle', async () => {
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    await db.orm.insert(settings).values({
      owner: 'core',
      key: 'example',
      value: { units: 'lb', nested: [1, 2] },
      updatedAt: new Date().toISOString(),
    })
    const [row] = await db.orm.select().from(settings).where(eq(settings.key, 'example'))
    expect(row?.value).toEqual({ units: 'lb', nested: [1, 2] })
  })

  it('applies plugin owners independently and in id order', async () => {
    const plugin: MigrationSource = {
      owner: 'demo',
      dir: await writeMigrations('demo', {
        '0002_more': 'ALTER TABLE demo_items ADD COLUMN note TEXT;',
        '0001_init': 'CREATE TABLE demo_items (id INTEGER PRIMARY KEY);',
      }),
    }
    const { applied } = await migrate(db.sqlite, [CORE_MIGRATIONS, plugin])
    expect(applied.filter((a) => a.owner === 'demo').map((a) => a.id)).toEqual([
      '0001_init',
      '0002_more',
    ])
  })

  it('refuses a database migrated by a newer app, without changing it', async () => {
    const newer = await writeMigrations('newer', {
      '0001_init': 'CREATE TABLE demo_a (id INTEGER);',
      '0002_next': 'CREATE TABLE demo_b (id INTEGER);',
    })
    await migrate(db.sqlite, [{ owner: 'demo', dir: newer }])
    const older = await writeMigrations('older', {
      '0001_init': 'CREATE TABLE demo_a (id INTEGER);',
    })
    const before = tables(db.sqlite)
    await expect(migrate(db.sqlite, [{ owner: 'demo', dir: older }])).rejects.toThrow(
      DatabaseNewerError,
    )
    expect(tables(db.sqlite)).toEqual(before)
  })

  it('refuses an applied migration that was edited afterwards', async () => {
    const source = {
      owner: 'demo',
      dir: await writeMigrations('m', { '0001': 'CREATE TABLE demo_a (id INTEGER);' }),
    }
    await migrate(db.sqlite, [source])
    await writeFile(join(source.dir, '0001', 'migration.sql'), 'CREATE TABLE demo_a (id TEXT);')
    await expect(migrate(db.sqlite, [source])).rejects.toThrow(MigrationChangedError)
  })

  it('ignores line-ending differences in applied migrations', async () => {
    const source = {
      owner: 'demo',
      dir: await writeMigrations('m', { '0001': 'CREATE TABLE demo_a (\n  id INTEGER\n);' }),
    }
    await migrate(db.sqlite, [source])
    await writeFile(
      join(source.dir, '0001', 'migration.sql'),
      'CREATE TABLE demo_a (\r\n  id INTEGER\r\n);',
    )
    expect((await migrate(db.sqlite, [source])).applied).toEqual([])
  })

  it('rolls back a failing migration completely', async () => {
    const source = {
      owner: 'demo',
      dir: await writeMigrations('bad', {
        '0001': 'CREATE TABLE demo_ok (id INTEGER); CREATE TABLE demo_ok (id INTEGER);',
      }),
    }
    await expect(migrate(db.sqlite, [source])).rejects.toThrow(/demo\/0001 failed/)
    expect(tables(db.sqlite)).not.toContain('demo_ok')
    expect(
      db.sqlite.prepare("SELECT count(*) AS n FROM _migrations WHERE owner = 'demo'").get(),
    ).toEqual({ n: 0 })
  })

  it('backs up first only when an existing database has pending migrations', async () => {
    let backups = 0
    const beforeApply = () => {
      backups++
      return Promise.resolve()
    }
    await migrate(db.sqlite, [CORE_MIGRATIONS], { beforeApply }) // fresh: nothing to protect
    await migrate(db.sqlite, [CORE_MIGRATIONS], { beforeApply }) // nothing pending
    expect(backups).toBe(0)
    const plugin = {
      owner: 'demo',
      dir: await writeMigrations('p', { '0001': 'CREATE TABLE demo_x (id INTEGER);' }),
    }
    await migrate(db.sqlite, [CORE_MIGRATIONS, plugin], { beforeApply })
    expect(backups).toBe(1)
  })
})

describe('backups', () => {
  it('makes a consistent copy that opens on its own', async () => {
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    db.sqlite.exec("INSERT INTO settings VALUES ('core', 'k', '\"v\"', 'now')")
    const file = await backupDatabase(db.sqlite, dir, 'manual', new Date('2026-11-02T07:37:16Z'))
    expect(file.endsWith('silas-portals-20261102T073716Z-manual.db')).toBe(true)
    const copy = new DatabaseSync(file)
    expect(copy.prepare('SELECT value FROM settings').get()).toEqual({ value: '"v"' })
    copy.close()
  })

  it('keeps 7 daily, 4 weekly, 5 pre-migration and every manual backup', () => {
    const day = (n: number) => new Date(Date.UTC(2026, 9, n, 3))
    const names = [
      ...Array.from({ length: 10 }, (_, i) => backupFileName('daily', day(i + 1))),
      ...Array.from({ length: 6 }, (_, i) => backupFileName('weekly', day(i + 1))),
      ...Array.from({ length: 6 }, (_, i) => backupFileName('premigrate', day(i + 1))),
      ...Array.from({ length: 9 }, (_, i) => backupFileName('manual', day(i + 1))),
      'unrelated.txt',
    ]
    const doomed = planPrune(names)
    expect(doomed).toEqual(
      expect.arrayContaining([
        backupFileName('daily', day(1)),
        backupFileName('daily', day(3)),
        backupFileName('weekly', day(2)),
        backupFileName('premigrate', day(1)),
      ]),
    )
    expect(doomed).toHaveLength(3 + 2 + 1)
    expect(doomed.some((n) => n.includes('manual') || n === 'unrelated.txt')).toBe(false)
  })

  it('takes a weekly backup at most once every 7 days', async () => {
    await migrate(db.sqlite, [CORE_MIGRATIONS])
    const backups = join(dir, 'backups')
    await mkdir(backups)
    const at = (d: number) => new Date(Date.UTC(2026, 10, d, 3))
    const kinds = async (d: number) =>
      (await runScheduledBackup(db.sqlite, backups, at(d))).map((f) => /-(\w+)\.db$/.exec(f)?.[1])
    expect(await kinds(1)).toEqual(['daily', 'weekly'])
    expect(await kinds(2)).toEqual(['daily'])
    expect(await kinds(8)).toEqual(['daily', 'weekly'])
    expect((await readdir(backups)).filter((n) => n.includes('weekly'))).toHaveLength(2)
  })
})

describe('node:sqlite', () => {
  it('includes FTS5 for journal search', () => {
    db.sqlite.exec('CREATE VIRTUAL TABLE notes USING fts5(body)')
    db.sqlite
      .prepare('INSERT INTO notes (body) VALUES (?)')
      .run('grateful for a quiet morning walk')
    expect(
      db.sqlite.prepare("SELECT count(*) AS n FROM notes WHERE notes MATCH 'walk'").get(),
    ).toEqual({ n: 1 })
  })
})
