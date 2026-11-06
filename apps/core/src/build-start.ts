// The build this home last started on (#191): one `settings` row (owner "core", key "build"),
// written once a start has its server up. With it core can tell the first start on a new build,
// which is when Silas names the build it came back on (#195).
import { and, eq } from 'drizzle-orm'
import type { Db } from './db/client.ts'
import { settings } from './db/schema/core.ts'
import type { Logger } from './log.ts'
import { DEV_BUILD, sameBuild, type BuildInfo } from './version.ts'

/** What a start knows about its build. */
export interface BuildStart {
  /** The build this core runs: BuildInfo's id (a commit, "<commit>-dirty", "unknown" or "dev"). */
  id: string
  /**
   * True on the first start since the home last ran another build, and on the first start of a
   * home with no record yet (an empty home, or one from before builds were recorded). Never true
   * for "dev".
   */
  firstStartOnThisBuild: boolean
  /**
   * The id of the build the home ran before this one, on every start of this build; null when
   * there was none. For "dev": the last staged build the home ran.
   */
  previousBuild: string | null
}

interface Saved {
  build: BuildInfo
  /** When the home first started on it. */
  since: string
  /** The id of the build before it. */
  previous: string | null
}

const ROW = { owner: 'core', key: 'build' } as const

const text = (value: unknown): string | null => (typeof value === 'string' ? value : null)

/** The saved row, read leniently: one that doesn't fit counts as no record. */
function readSaved(value: unknown): Saved | null {
  if (typeof value !== 'object' || value === null) return null
  const { build, since, previous } = value as Record<string, unknown>
  if (typeof build !== 'object' || build === null) return null
  const b = build as Record<string, unknown>
  if (typeof b.id !== 'string' || b.id === '') return null
  return {
    build: {
      id: b.id,
      commit: text(b.commit),
      commitTime: text(b.commitTime),
      dirty: typeof b.dirty === 'boolean' ? b.dirty : null,
      builtAt: text(b.builtAt),
    },
    since: text(since) ?? '',
    previous: text(previous),
  }
}

/**
 * Notes that the home started on `build`, and says whether that is the first start on it. A
 * "dev" run is never recorded, so runs from source stay quiet and leave the record alone. Core
 * starts whatever happens here: a record that can't be read or written is logged, and the start
 * counts as not the first.
 */
export async function recordBuildStart(
  db: Db,
  build: BuildInfo,
  log: Logger,
  now = new Date(),
): Promise<BuildStart> {
  try {
    return await record(db, build, now)
  } catch (err) {
    log.warn({ err }, "couldn't record the build this start runs")
    return { id: build.id, firstStartOnThisBuild: false, previousBuild: null }
  }
}

async function record(db: Db, build: BuildInfo, now: Date): Promise<BuildStart> {
  const [row] = await db.orm
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
  const saved = readSaved(row?.value)
  if (build.id === DEV_BUILD.id) {
    return { id: build.id, firstStartOnThisBuild: false, previousBuild: saved?.build.id ?? null }
  }
  if (saved !== null && sameBuild(saved.build, build)) {
    return { id: build.id, firstStartOnThisBuild: false, previousBuild: saved.previous }
  }
  const updatedAt = now.toISOString()
  const value: Saved = { build, since: updatedAt, previous: saved?.build.id ?? null }
  await db.orm
    .insert(settings)
    .values({ ...ROW, value, updatedAt })
    .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
  return { id: build.id, firstStartOnThisBuild: true, previousBuild: value.previous }
}
