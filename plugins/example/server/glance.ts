// The example's glance views (#388): one of each shape, from its own notes and invented values,
// so the tests prove every shape core serves.
import { createHash } from 'node:crypto'
import type { GlanceHook, GlancePayload, GlanceView, PluginContext } from '@silas/sdk'
import { notes } from './schema.ts'

export const GLANCE_VIEWS: readonly GlanceView[] = [
  { id: 'today', label: 'Notes today', shape: 'line' },
  { id: 'picture', label: 'An invented picture', shape: 'still' },
  { id: 'week', label: 'Notes this week', shape: 'graph' },
  { id: 'next', label: 'Next chore', shape: 'due' },
  // A card has no payload: core answers it without asking this hook (ADR-0032).
  { id: 'tally', label: 'Tally', shape: 'card' },
]

/** A 1 by 1 PNG, the `picture` view's still once a test stores it with ctx.blobs.put. */
export const EXAMPLE_PICTURE = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0, 0,
  0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68, 65, 84, 120, 218, 99, 100, 96, 0, 0, 0, 6, 0, 2, 48, 129,
  208, 47, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
])
const PICTURE_ID = createHash('sha256').update(EXAMPLE_PICTURE).digest('hex')

/**
 * The notes on each of the last seven days, oldest first. The days are counted back from the
 * owner's today as dates: 24 hours back from just after midnight on the day after the clocks go
 * forward lands two days back, and the graph would skip a day.
 */
async function week(ctx: PluginContext): Promise<{ at: string; value: number }[]> {
  const days = (await ctx.db.select({ at: notes.createdAt }).from(notes)).map((r) =>
    ctx.dayOf(new Date(r.at)),
  )
  const today = Date.parse(`${ctx.dayOf()}T00:00:00Z`)
  return Array.from({ length: 7 }, (_, i) => {
    const at = new Date(today - (6 - i) * 86_400_000).toISOString().slice(0, 10)
    return { at, value: days.filter((d) => d === at).length }
  })
}

export const glance: GlanceHook = async (viewId, ctx): Promise<GlancePayload | null> => {
  switch (viewId) {
    case 'today': {
      const n = (await week(ctx)).at(-1)?.value ?? 0
      return { value: String(n), state: n === 1 ? 'note today' : 'notes today', tone: 'neutral' }
    }
    case 'picture': {
      const stored = (await ctx.blobs.get(PICTURE_ID)) !== null
      return { blob: stored ? PICTURE_ID : null, caption: 'A Zorbulon, invented', state: 'Still' }
    }
    case 'week': {
      const points = await week(ctx)
      const total = points.reduce((sum, p) => sum + p.value, 0)
      return { points, value: `${String(total)} notes`, change: 'this week' }
    }
    case 'next':
      return { title: 'Polish the Zorbulon', at: null, state: 'Due' }
    default:
      return null
  }
}
