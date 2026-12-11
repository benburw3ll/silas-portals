// Physique's tables (ADR-0012). After a change run
// `pnpm --filter @silas/plugin-physique db:generate --name <what-changed>` and commit the
// new folder under migrations/. Never edit a migration that has been merged.
//
// Check-ins and inspiration entries are kept in v0.1's own JSON shape (its checkins.json and
// inspiration.json entries), so the export is those entries as they are, and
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
  /**
   * Which way a check-in photo faces (the contract's PHOTO_SIDES): front, back, side, or other for
   * one that was looked at and is none of them. Null until it is labelled, and on every image that
   * isn't a check-in photo.
   */
  side: text('side'),
})

/** One row (id 1): v0.1's settings.json and prompt.txt, and its overrides. */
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
  /** Unused since #756 (no consent step); kept because dropping a column needs a migration. */
  consentVersion: integer('consent_version'),
  /** Unused since #756. */
  consentAt: text('consent_at'),
  /** Unused since v0.1's retirement; kept because dropping a column needs a migration. */
  legacyHash: text('legacy_hash'),
  /** The owner's prompt for the appearance check (#687); null for the built-in one. */
  appearancePrompt: text('appearance_prompt'),
  /** Whether the weekly read of body change runs by itself (#942); null means on. */
  progressAuto: integer('progress_auto', { mode: 'boolean' }),
})

/**
 * Claude's weekly read of body change (#942): one row per week, by the Monday that starts it in
 * the owner's zone. A new read of the same week replaces it.
 */
export const progressReads = sqliteTable('physique_progress_reads', {
  weekOf: text('week_of').primaryKey(),
  /** The read, as the contract's ProgressRead JSON. */
  data: text('data').notNull(),
  /** When it was saved, in UTC. */
  judgedAt: text('judged_at').notNull(),
  model: text('model').notNull(),
})

/**
 * The appearance check (#686): one row per ask, a week's first and, after a miss, its second.
 * `due_at` is the drawn moment, never shown before it fires. The judgement's columns (#687) stay
 * null until it is judged; JSON where they hold a list or the scores.
 */
export const appearance = sqliteTable('physique_appearance', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** The owner's ISO week, as "2026-W47". */
  week: text('week').notNull(),
  /** 1, or 2 after the first was missed. */
  attempt: integer('attempt').notNull(),
  /** The drawn moment, in UTC; null for a week that had no moment left to draw. */
  dueAt: text('due_at'),
  askedAt: text('asked_at'),
  answeredAt: text('answered_at'),
  /** drawn, asked, answered, missed or not_asked. */
  state: text('state').notNull(),
  /** A physique_files path, "appearance/<yyyyMMdd-HHmmss>.<ext>". */
  photo: text('photo'),
  scores: text('scores'),
  notes: text('notes'),
  doNext: text('do_next'),
  /**
   * The judge's YouTube search words for each do_next item, in its order ("" for none), as JSON;
   * null on a check judged before they were asked for.
   */
  watch: text('watch'),
  previous: text('previous'),
  /**
   * What the judge knows about the owner's look as of this check, a list of short lines as JSON:
   * the next check's judgement starts from it. Null on a check judged before it was kept.
   */
  learned: text('learned'),
  judgedAt: text('judged_at'),
  model: text('model'),
})
