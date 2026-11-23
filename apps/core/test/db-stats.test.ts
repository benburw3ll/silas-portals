import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { openDatabase, type Db } from '../src/db/client.ts'
import { dbStats, formatDbStats, judgeDbStats, LIMITS } from '../src/ops/db-stats.ts'
import { tempHome } from './helpers.ts'

let home: string
let cleanup: () => Promise<void>
let db: Db
let file: string
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
  file = join(home, 'synthetic.db')
  db = openDatabase(file)
})
afterEach(async () => {
  db.close()
  await cleanup()
})

/** Synthetic tables for three portals (one id a longer prefix of another's) and core. */
function seed(): void {
  db.sqlite.exec(`
    CREATE TABLE meal_items (id INTEGER PRIMARY KEY, label TEXT);
    CREATE TABLE meal_item_tags (id INTEGER PRIMARY KEY, item INTEGER, tag TEXT);
    CREATE INDEX meal_item_tags_item ON meal_item_tags (item);
    CREATE TABLE meal_plan_days (day TEXT PRIMARY KEY, note TEXT);
    CREATE TABLE ai_usage (id INTEGER PRIMARY KEY, usd REAL);
    CREATE VIRTUAL TABLE journal_entries_fts USING fts5(body);
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300)
      INSERT INTO meal_items (label) SELECT 'synthetic item ' || i FROM n;
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 40)
      INSERT INTO meal_item_tags (item, tag) SELECT i, 'tag' FROM n;
    INSERT INTO meal_plan_days VALUES ('2026-01-05', 'synthetic'), ('2026-01-06', 'synthetic');
    INSERT INTO ai_usage (usd) VALUES (0.01);
    INSERT INTO journal_entries_fts (body) VALUES ('a synthetic line'), ('another synthetic line');
  `)
}

describe('dbStats (#1150)', () => {
  it('sums rows and bytes per portal prefix, and flags tables with no index besides the key', async () => {
    seed()
    const stats = await dbStats(db, {
      file,
      pluginIds: ['meal', 'meal-plan', 'journal'],
    })
    expect(stats.quickCheck).toEqual(['ok'])
    expect(stats.bytesKnown).toBe(true)
    expect(stats.fileBytes + stats.walBytes).toBeGreaterThan(0)
    expect(stats.sizeBytes).toBeGreaterThanOrEqual(stats.pages * stats.pageSize)

    const owner = (id: string) => stats.owners.find((o) => o.owner === id)
    expect(owner('meal')).toMatchObject({ tables: 2, rows: 340 })
    // The longest prefix wins: meal_plan_days is meal-plan's, not meal's.
    expect(owner('meal-plan')).toMatchObject({ tables: 1, rows: 2 })
    // A virtual table and the shadow tables its module keeps: the rows are the virtual table's.
    expect(owner('journal')?.rows).toBe(2)
    expect(owner('journal')?.tables).toBeGreaterThan(1)
    expect(owner('core')).toMatchObject({ tables: 1, rows: 1 })
    expect(stats.owners.map((o) => o.bytes ?? 0)).toEqual(
      [...stats.owners.map((o) => o.bytes ?? 0)].sort((a, b) => b - a),
    )

    const table = (name: string) => stats.tables.find((t) => t.name === name)
    expect(table('meal_items')).toMatchObject({ kind: 'table', indexed: false, rows: 300 })
    expect(table('meal_item_tags')).toMatchObject({ indexed: true, rows: 40 })
    // A text key's own index is still only the key.
    expect(table('meal_plan_days')?.indexed).toBe(false)
    expect(table('journal_entries_fts')).toMatchObject({ kind: 'virtual', indexed: null })
    // Bytes include the table's indexes.
    expect(table('meal_item_tags')?.bytes).toBeGreaterThanOrEqual(2 * stats.pageSize)
    expect(owner('meal')?.bytes).toBe(
      (table('meal_items')?.bytes ?? 0) + (table('meal_item_tags')?.bytes ?? 0),
    )
    // Counts and sizes only: nothing of a row's contents.
    expect(JSON.stringify(stats)).not.toContain('synthetic')
    expect(judgeDbStats(stats)).toMatchObject({ level: 'ok', detail: /largest portal meal/ })
  })

  it('prints one line per portal and core, largest first, then the totals', async () => {
    seed()
    const stats = await dbStats(db, { file, pluginIds: ['meal', 'meal-plan', 'journal'] })
    const lines = formatDbStats(stats)
    const owners = lines.slice(0, stats.owners.length).map((l) => l.split(/\s+/)[0])
    expect(owners).toEqual(stats.owners.map((o) => o.owner))
    expect(new Set(owners)).toEqual(new Set(['meal', 'meal-plan', 'journal', 'core']))
    expect(lines[stats.owners.length]).toMatch(/^Total\s+\d+ tables\s+345 rows\s+[\d.]+ MB$/)
    expect(lines).toContain('quick_check: ok.')
    expect(lines.join('\n')).not.toContain('synthetic')
  })

  it('warns past the limits only where they mean something', async () => {
    seed()
    const stats = await dbStats(db, { file, pluginIds: ['meal', 'meal-plan', 'journal'] })
    // A small database where one portal holds most of it: not worth a warning yet.
    expect(judgeDbStats(stats).level).toBe('ok')
    const big = { ...stats, sizeBytes: LIMITS.databaseBytes + 1, walBytes: LIMITS.walBytes + 1 }
    big.owners = [{ owner: 'meal', tables: 2, rows: 340, bytes: big.sizeBytes * 0.9 }]
    const judged = judgeDbStats(big)
    expect(judged.level).toBe('warn')
    expect(judged.detail).toMatch(/past 500\.0 MB/)
    expect(judged.detail).toMatch(/WAL is past 64\.0 MB/)
    expect(judged.detail).toMatch(/meal's tables hold more than half/)
  })
})
