// People's tables, each named "people_..." (ADR-0012), following the data rules (ADR-0020): one
// owner per home, UUIDv7 text ids, times as UTC ISO strings, `created_at` and `updated_at` on
// every table, and the owner's day beside a note. No foreign keys: a person's notes and a circle's
// people are handled in the same batch as the row they belong to (store.ts). After a change, run
// `pnpm --filter @silas/plugin-people db:generate --name <what-changed>` and commit the new folder
// under migrations/. Never edit a migration that has been merged.
import { sql } from 'drizzle-orm'
import { check, index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core'

/** The owner's circles: how people are grouped (Family, Friends, Work). */
export const circles = sqliteTable(
  'people_circles',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /** The name's words in lower case (store.ts `circleKey`): two circles never share one. */
    nameKey: text('name_key').notNull(),
    sort: integer('sort').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [uniqueIndex('people_circles_name_key').on(t.nameKey)],
)

/** One row per person the owner knows. Two people may share a name. */
export const people = sqliteTable(
  'people_people',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    nickname: text('nickname'),
    /** Null: in no circle. Cleared when its circle is deleted. */
    circleId: text('circle_id'),
    /** Where and how the owner knows them, in the owner's words. */
    howMet: text('how_met'),
    /** The owner's day they met (YYYY-MM-DD). */
    metOn: text('met_on'),
    /** The birthday's month (1 to 12) and day: both set or both null. */
    birthdayMonth: integer('birthday_month'),
    birthdayDay: integer('birthday_day'),
    /** Only when the owner knows it, and only with a birthday. */
    birthYear: integer('birth_year'),
    /** Whether this person's birthday is in the birthday texts. */
    remind: integer('remind', { mode: 'boolean' }).notNull().default(true),
    /** 'widget', 'silas', 'telegram' or 'import'. */
    source: text('source').notNull(),
    /** Set for an archived person: kept, hidden from the lists, never in a text. */
    archivedAt: text('archived_at'),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [
    index('people_people_circle').on(t.circleId),
    // A month and a day, both or neither, the day within the month (29 February allowed).
    check(
      'people_people_birthday',
      sql`(birthday_month IS NULL AND birthday_day IS NULL) OR (birthday_month IS NOT NULL AND birthday_day IS NOT NULL AND birthday_month BETWEEN 1 AND 12 AND birthday_day BETWEEN 1 AND CASE WHEN birthday_month = 2 THEN 29 WHEN birthday_month IN (4, 6, 9, 11) THEN 30 ELSE 31 END)`,
    ),
    check('people_people_birth_year', sql`birth_year IS NULL OR birthday_month IS NOT NULL`),
  ],
)

/** Dated notes about one person; `gift` marks a gift idea. Deleted with the person. */
export const notes = sqliteTable(
  'people_notes',
  {
    id: text('id').primaryKey(),
    personId: text('person_id').notNull(),
    text: text('text').notNull(),
    /** 'note' or 'gift'. */
    kind: text('kind').notNull(),
    /** The owner's day it was written on (ctx.dayOf()). */
    day: text('day').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('people_notes_person').on(t.personId, t.createdAt)],
)
