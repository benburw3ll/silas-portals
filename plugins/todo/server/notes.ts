// The notes about how the owner works (todo.remember, todo.forget, todo.notes), in todo_notes.
// Kept in the portal until core's per-portal memory (#150) has an API a portal can write to.
// Patterns hand them back and the insights read them; logs carry ids and counts, never the text.
import { randomUUIDv7 } from 'node:crypto'
import { ActionError, type PluginContext } from '@silas/sdk'
import { asc, count, eq } from 'drizzle-orm'
import { MAX_NOTE_CHARS, type Note } from '../contract.ts'
import { notes } from './schema.ts'
import { oneLine } from './smarts-util.ts'

/** The most notes kept: past it, adding one asks the owner to delete one first. */
export const MAX_NOTES = 50

type NoteRow = typeof notes.$inferSelect

const toNote = (row: NoteRow): Note => ({
  id: row.id,
  text: row.text,
  source: row.source === 'silas' ? 'silas' : 'widget',
  createdAt: row.createdAt,
})

/** Every note, oldest first. */
export async function listNotes(ctx: PluginContext): Promise<Note[]> {
  const rows = await ctx.db.select().from(notes).orderBy(asc(notes.createdAt), asc(notes.id))
  return rows.map(toNote)
}

export async function addNote(
  ctx: PluginContext,
  text: string,
  source: Note['source'],
): Promise<Note> {
  const clean = oneLine(text, MAX_NOTE_CHARS)
  if (clean === '') throw new ActionError('empty_note', 'A note needs some words.', 400)
  const [held] = await ctx.db.select({ n: count() }).from(notes)
  if ((held?.n ?? 0) >= MAX_NOTES) {
    throw new ActionError(
      'too_many_notes',
      `There are ${String(MAX_NOTES)} notes already, the most kept. Delete one first.`,
      409,
    )
  }
  const at = ctx.now().toISOString()
  const row: NoteRow = { id: randomUUIDv7(), text: clean, source, createdAt: at, updatedAt: at }
  await ctx.db.insert(notes).values(row)
  ctx.log.info({ note: row.id, source }, 'note kept')
  return toNote(row)
}

export async function removeNote(ctx: PluginContext, id: string): Promise<boolean> {
  const gone = await ctx.db.delete(notes).where(eq(notes.id, id)).returning({ id: notes.id })
  if (gone.length > 0) ctx.log.info({ note: id }, 'note deleted')
  return gone.length > 0
}
