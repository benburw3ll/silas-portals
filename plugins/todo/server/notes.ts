// The notes about how the owner works (todo.remember, todo.forget, todo.notes), in todo_notes.
// Kept in the portal until core's per-portal memory (#150) has an API a portal can write to.
// Builder 2 (smarts) owns this file; the lead wrote the signatures.
import type { PluginContext } from '@silas/sdk'
import type { Note } from '../contract.ts'

export async function listNotes(_ctx: PluginContext): Promise<Note[]> {
  await Promise.resolve()
  throw new Error('notes: not built yet')
}

export async function addNote(
  _ctx: PluginContext,
  _text: string,
  _source: Note['source'],
): Promise<Note> {
  await Promise.resolve()
  throw new Error('notes: not built yet')
}

export async function removeNote(_ctx: PluginContext, _id: string): Promise<boolean> {
  await Promise.resolve()
  throw new Error('notes: not built yet')
}
