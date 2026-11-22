// What the Silas extension last said of itself (ADR-0051, ADR-0052): its version and protocol,
// the sites the owner allowed, turned drawn reading on for and let Silas act on (ADR-0054), and
// whether it is paused. Core
// keeps it in `settings` (owner "core") at each hello and state, so `cli browser status` and
// `cli doctor` can name the sites with or without a running core. Host names only: never a page,
// a path or a query. Unlinking clears it.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { hasTable, type Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { ExtensionSeen } from './browser.ts'

const SEEN = { owner: 'core', key: 'browser.extension' } as const

const Seen = z.object({
  at: z.string(),
  version: z.string(),
  protocol: z.int(),
  allowed: z.array(z.string()),
  drawn: z.array(z.string()),
  /** Absent in what an extension from before acting said. */
  acting: z.array(z.string()).default([]),
  paused: z.boolean(),
})

const where = and(eq(settings.owner, SEEN.owner), eq(settings.key, SEEN.key))

/** What the extension last said, or null when none has said hello since the link. */
export async function readSeen(db: Db): Promise<ExtensionSeen | null> {
  if (!hasTable(db, 'settings')) return null
  const [row] = await db.orm.select({ value: settings.value }).from(settings).where(where)
  const parsed = Seen.safeParse(row?.value)
  return parsed.success ? parsed.data : null
}

export async function writeSeen(db: Db, seen: ExtensionSeen): Promise<void> {
  const value = {
    ...seen,
    allowed: [...seen.allowed],
    drawn: [...seen.drawn],
    acting: [...(seen.acting ?? [])],
  }
  const updatedAt = new Date().toISOString()
  await db.orm
    .insert(settings)
    .values({ ...SEEN, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
}

export async function clearSeen(db: Db): Promise<void> {
  if (!hasTable(db, 'settings')) return
  await db.orm.delete(settings).where(where)
}
