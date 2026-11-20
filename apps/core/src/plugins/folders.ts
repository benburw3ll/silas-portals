// A portal's own folder (ADR-0041): at most one per portal, which only the owner sets (`cli plugins
// folder`). Core writes that portal's copies straight into it beside any export folders
// (exports.ts), so a portal can leave plain files somewhere the owner picked without exports for
// every portal (ADR-0013 holds for the rest). One row in `settings` (owner "core", key
// "portal.folders"); a snapshot never carries it (LOCAL_SETTINGS) and a restore clears it: it names
// places on this machine.
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { hasTable, type Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'

export const PORTAL_FOLDERS_ROW = { owner: 'core', key: 'portal.folders' } as const

const Folders = z.record(z.string(), z.string())

/** Every portal folder the owner set, by portal id; empty while none is. */
export async function readPortalFolders(db: Db): Promise<Record<string, string>> {
  if (!hasTable(db, 'settings')) return {}
  const [found] = await db.orm
    .select({ value: settings.value })
    .from(settings)
    .where(
      and(eq(settings.owner, PORTAL_FOLDERS_ROW.owner), eq(settings.key, PORTAL_FOLDERS_ROW.key)),
    )
  const parsed = Folders.safeParse(found?.value ?? {})
  return parsed.success ? parsed.data : {}
}

/** Sets or clears one portal's folder. Only `cli plugins folder` calls this: the owner's command. */
export async function writePortalFolder(db: Db, id: string, folder: string | null): Promise<void> {
  const others = Object.entries(await readPortalFolders(db)).filter(([k]) => k !== id)
  const folders = Object.fromEntries(folder === null ? others : [...others, [id, folder]])
  const updatedAt = new Date().toISOString()
  await db.orm
    .insert(settings)
    .values({ ...PORTAL_FOLDERS_ROW, value: folders, updatedAt })
    .onConflictDoUpdate({
      target: [settings.owner, settings.key],
      set: { value: folders, updatedAt },
    })
}
