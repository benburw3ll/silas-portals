import { DatabaseSync } from 'node:sqlite'
import { eq, sql } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { describe, expect, it } from 'vitest'
import { pluginDb } from './plugin-db.ts'

const loot = sqliteTable('test_loot', {
  id: text('id').primaryKey(),
  count: integer('count').notNull(),
})

function open() {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE test_loot (id text PRIMARY KEY, count integer NOT NULL)')
  return pluginDb(sqlite)
}

describe('ctx.db.batch', () => {
  it('runs the statements in order and answers each one', async () => {
    const db = open()
    const [inserted, , rows] = await db.batch([
      db.insert(loot).values({ id: 'ember', count: 1 }).returning({ id: loot.id }),
      db
        .update(loot)
        .set({ count: sql`${loot.count} + 1` })
        .where(eq(loot.id, 'ember')),
      db.select().from(loot),
    ])
    expect(inserted).toEqual([{ id: 'ember' }])
    expect(rows).toEqual([{ id: 'ember', count: 2 }])
    // A guarded insert that finds the row says so with no rows back.
    const [again] = await db.batch([
      db
        .insert(loot)
        .values({ id: 'ember', count: 9 })
        .onConflictDoNothing()
        .returning({ id: loot.id }),
    ])
    expect(again).toEqual([])
  })

  it('lands all of the statements or none', async () => {
    const db = open()
    await db.insert(loot).values({ id: 'ember', count: 1 })
    await expect(
      db.batch([
        db.update(loot).set({ count: 5 }).where(eq(loot.id, 'ember')),
        db.insert(loot).values({ id: 'ember', count: 2 }), // the same id: fails
      ]),
    ).rejects.toThrow()
    expect(await db.select().from(loot)).toEqual([{ id: 'ember', count: 1 }])
    expect(await db.batch([])).toEqual([])
  })
})
