// Core's own daily line for nudges (#146, #108): "3 sent, 2 acted, 1 ignored" under the name
// "Nudges", from the day's tracked runs, counts only. Its class is `health` (habits), so it goes to
// AI context only while the owner's consent lets health go there (#112); the hub and the morning
// brief show it.
import { eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { NUDGE_RESULTS, nudgeOutcomes } from '../db/schema/core.ts'
import type { DailySource } from './summary.ts'

export function nudgesLine(db: Db): DailySource {
  return {
    id: 'nudges',
    name: 'Nudges',
    class: 'health',
    line: async (day) => {
      const rows = await db.orm.select().from(nudgeOutcomes).where(eq(nudgeOutcomes.day, day))
      if (rows.length === 0) return null
      const parts = [`${String(rows.filter((r) => r.steps > 0).length)} sent`]
      for (const outcome of NUDGE_RESULTS) {
        const n = rows.filter((r) => r.outcome === outcome).length
        if (n > 0) parts.push(`${String(n)} ${outcome}`)
      }
      const held = rows.filter((r) => r.held !== null).length
      if (held > 0) parts.push(`${String(held)} held`)
      return parts.join(', ')
    },
  }
}
