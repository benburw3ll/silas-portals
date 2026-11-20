// Photos's table, named "photos_..." (ADR-0012), following the data rules (ADR-0020); its class is
// `media`. After a change, run `pnpm --filter @silas/plugin-photos db:generate --name <what>` and
// commit the new folder under migrations/. Never edit a migration that has been merged.
import { index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

/** One row per kept photo; its bytes are a blob (ADR-0016), the same bytes are one row. */
export const items = sqliteTable(
  'photos_items',
  {
    /** A UUIDv7: the time first, so ids sort by when they were kept. */
    id: text('id').primaryKey(),
    blobId: text('blob_id').notNull().unique(),
    mediaType: text('media_type').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
    bytes: integer('bytes').notNull(),
    /** The caption it came with; "" when none. */
    caption: text('caption').notNull(),
    /** The door it came through: "telegram". */
    source: text('source').notNull(),
    /** Its file's name in the owner's folder (and the export folders). */
    fileName: text('file_name').notNull(),
    /** 1 when a copy was written to the portal's own folder. */
    inFolder: integer('in_folder', { mode: 'boolean' }).notNull(),
    day: text('day').notNull(),
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (t) => [index('photos_items_day').on(t.day)],
)
