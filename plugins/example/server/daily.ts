// The example portal master's hooks (ADR-0025): deterministic, its own table only, no AI.
import type { PluginContext, PortalKnows } from '@silas/sdk'
import { notes } from './schema.ts'

/** The notes written on `day`, in the owner's time zone. */
async function notesOn(day: string, ctx: PluginContext): Promise<number> {
  const rows = await ctx.db.select({ at: notes.createdAt }).from(notes)
  return rows.filter((r) => ctx.dayOf(new Date(r.at)) === day).length
}

export const knows: PortalKnows = {
  dailyLine: async (day, ctx) => {
    const n = await notesOn(day, ctx)
    return n === 0 ? null : `${String(n)} ${n === 1 ? 'note' : 'notes'} written.`
  },
  met: async (want, day, ctx) => {
    if (want.name === 'notesPerDay' && typeof want.value === 'number') {
      return (await notesOn(day, ctx)) >= want.value
    }
    // A note by a time of day (the nudge `example.noteDue`, #145): met once the day has one.
    if (want.name === 'noteBy' && typeof want.value === 'string')
      return (await notesOn(day, ctx)) > 0
    return false
  },
  // Used on a day with a note written (#513).
  active: async (day, ctx) => (await notesOn(day, ctx)) > 0,
}
