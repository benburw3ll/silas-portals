// Physique's tables (ADR-0012). After a change run
// `pnpm --filter @widgetbutler/plugin-physique db:generate --name <what-changed>` and commit the
// new folder under migrations/. Never edit a migration that has been merged.
//
// Check-ins and inspiration entries are kept in v0.1's own JSON shape (its checkins.json and
// inspiration.json entries), so the export for a rollback is those entries as they are, and
// fields this port doesn't know survive. Photos are blobs (ADR-0016), found by v0.1's file name.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** checkins.json, one row per entry, in v0.1's order. */
export const checkins = sqliteTable('physique_checkins', {
  /** The entry's place in v0.1's list, from 0: v0.1 never deletes one. */
  ord: integer('ord').primaryKey(),
  /** The entry, as v0.1's JSON. */
  data: text('data').notNull(),
})

/** inspiration.json, one row per entry, in v0.1's order. */
export const inspiration = sqliteTable('physique_inspiration', {
  ord: integer('ord').primaryKey(),
  data: text('data').notNull(),
})

/** Every image, by v0.1's path under Physique\: "photos\…", "inspiration\…", "inspiration\archive\…". */
export const files = sqliteTable('physique_files', {
  /** "/"-separated, such as "photos/20261031-120000-1.jpg". */
  path: text('path').primaryKey(),
  /** The image as added or imported. */
  original: text('original').notNull(),
  /** At most 1024 px on its long side (what Claude is sent); null for imported images. */
  view: text('view'),
  thumb: text('thumb'),
})

/** One row (id 1): v0.1's settings.json and prompt.txt, its overrides, and the AI consent. */
export const settings = sqliteTable('physique_settings', {
  id: integer('id').primaryKey(),
  /** settings.json's compare_inspiration; null while v0.1 never wrote one (it then means on). */
  compare: integer('compare', { mode: 'boolean' }),
  /** prompt.txt; null when there's none. */
  prompt: text('prompt'),
  /** data\physique\default-prompt.txt, the owner's default instead of the built-in one. */
  defaultPrompt: text('default_prompt'),
  /** data\physique\default-focus.txt, one area per line, as JSON. */
  defaultFocus: text('default_focus'),
  consentVersion: integer('consent_version'),
  /** When consent was given, in UTC. */
  consentAt: text('consent_at'),
  /** What the last shadow import read, so an unchanged folder is skipped. */
  legacyHash: text('legacy_hash'),
})
