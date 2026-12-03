// Places, items and fixes leave Presence (#1409): a home that had them loses their five tables and
// the arrivals at and departures from named places at the migration, and the two secrets at the
// first state read; home and away, the sightings and the settings stay as they were. An empty
// home migrates the same. Synthetic rows only: invented ids, coordinates 0/0.
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { testDb } from '@silas/sdk/testing/db'
import { asc } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { afterEach, describe, expect, it } from 'vitest'
import { RETIRED_SECRETS } from '../server/index.ts'
import { changes, settings, sightings } from '../server/schema.ts'
import { home, T0 } from './home.ts'

/** SQLite's own list of tables, to see which are left. */
const master = sqliteTable('sqlite_master', { type: text('type'), name: text('name') })

const GONE = [
  'presence_fixes',
  'presence_places',
  'presence_items',
  'presence_item_reports',
  'presence_item_changes',
]

const T = '2026-01-01T15:00:00.000Z'
const DAY = '2026-01-01'

/** A home as the find-my migration left it: a row in every table, home and place changes. */
const SEED = [
  `INSERT INTO presence_places (id, label, lat, lon, radius_m, home, created_at, updated_at) VALUES ('place-a', 'Place A', 0, 0, 150, 0, '${T}', '${T}');`,
  `INSERT INTO presence_fixes (id, lat, lon, accuracy_m, live, place_id, taken_at, created_at, updated_at) VALUES (1, 0, 0, 10, 0, 'place-a', '${T}', '${T}', '${T}');`,
  `INSERT INTO presence_items (id, label, added_at, created_at, updated_at) VALUES ('item-a', 'Item A', '${T}', '${T}', '${T}');`,
  `INSERT INTO presence_item_reports (id, item_id, lat, lon, accuracy_m, reported_at, place_id, created_at, updated_at) VALUES ('report-a', 'item-a', 0, 0, 10, '${T}', 'place-a', '${T}', '${T}');`,
  `INSERT INTO presence_item_changes (id, item_id, kind, place_id, at, day, created_at, updated_at) VALUES ('item-change-a', 'item-a', 'itemAtPlace', 'place-a', '${T}', '${DAY}', '${T}', '${T}');`,
  `INSERT INTO presence_changes (id, kind, at, day, place_id, created_at, updated_at) VALUES ('change-1', 'arrived', '2026-01-01T08:00:00.000Z', '${DAY}', NULL, '${T}', '${T}');`,
  `INSERT INTO presence_changes (id, kind, at, day, place_id, created_at, updated_at) VALUES ('change-2', 'atPlace', '2026-01-01T09:00:00.000Z', '${DAY}', 'place-a', '${T}', '${T}');`,
  `INSERT INTO presence_changes (id, kind, at, day, place_id, created_at, updated_at) VALUES ('change-3', 'leftPlace', '2026-01-01T10:00:00.000Z', '${DAY}', 'place-a', '${T}', '${T}');`,
  `INSERT INTO presence_changes (id, kind, at, day, place_id, created_at, updated_at) VALUES ('change-4', 'left', '2026-01-01T11:00:00.000Z', '${DAY}', NULL, '${T}', '${T}');`,
  `INSERT INTO presence_sightings (id, device_id, seen_at, created_at, updated_at) VALUES ('sighting-1', 'Device A', '${T}', '${T}', '${T}');`,
  `INSERT INTO presence_settings (id, away_after_minutes, paused, items_minutes, phone_device_id, apple_phone_reauth, apple_items_reauth, created_at, updated_at) VALUES (1, 25, 1, 30, 'apple-a', 1, 1, '${T}', '${T}');`,
].join('\n')

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The real migrations, with the seed run after find-my made its tables and before they go. */
function migrations(seed: string | null): URL {
  const dir = mkdtempSync(join(tmpdir(), 'presence-retire-'))
  dirs.push(dir)
  cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
  if (seed !== null) {
    mkdirSync(join(dir, '20261203100000_seed'))
    writeFileSync(join(dir, '20261203100000_seed', 'migration.sql'), seed)
  }
  return pathToFileURL(`${dir}/`)
}

describe('places and items leave Presence (#1409)', () => {
  it('drops their tables and place changes, and keeps home and away, sightings and settings', async () => {
    const db = testDb(migrations(SEED))
    const tables = (await db.select({ name: master.name }).from(master)).map((t) => t.name)
    for (const table of GONE) expect(tables).not.toContain(table)

    expect(
      await db
        .select({ id: changes.id, kind: changes.kind, at: changes.at, day: changes.day })
        .from(changes)
        .orderBy(asc(changes.at)),
    ).toEqual([
      { id: 'change-1', kind: 'arrived', at: '2026-01-01T08:00:00.000Z', day: DAY },
      { id: 'change-4', kind: 'left', at: '2026-01-01T11:00:00.000Z', day: DAY },
    ])
    expect(await db.select().from(sightings)).toEqual([
      { id: 'sighting-1', deviceId: 'Device A', seenAt: T, createdAt: T, updatedAt: T },
    ])
    expect(await db.select().from(settings)).toEqual([
      {
        id: 1,
        awayAfterMinutes: 25,
        paused: true,
        applePhoneReauth: true,
        appleSince: null,
        appleEndedAt: null,
        createdAt: T,
        updatedAt: T,
      },
    ])
  })

  it('migrates an empty home the same way', async () => {
    const db = testDb(migrations(null))
    const tables = (await db.select({ name: master.name }).from(master)).map((t) => t.name)
    for (const table of GONE) expect(tables).not.toContain(table)
    expect(tables).toEqual(
      expect.arrayContaining(['presence_changes', 'presence_sightings', 'presence_settings']),
    )
    expect(await db.select().from(changes)).toEqual([])
  })

  it('deletes the retired secrets at the first state read, once, and logs only how many', async () => {
    const h = home()
    for (const name of RETIRED_SECRETS) h.stored.set(name, `example-${name}-value`)
    expect(await h.statusOf()).toEqual({ state: 'ready' })
    for (const name of RETIRED_SECRETS) expect(h.stored.has(name)).toBe(false)
    await h.statusOf()
    await h.run('presence.check', T0)
    const said = h.lines.join('\n')
    expect(h.lines.filter((l) => l.includes('retired secrets deleted'))).toEqual([
      JSON.stringify({ obj: { deleted: 2 }, msg: 'presence retired secrets deleted' }),
    ])
    expect(said).not.toContain('example-')
  })
})
