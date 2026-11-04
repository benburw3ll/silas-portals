// The owner profile, kept as one row in `settings` (owner "core", key "profile") and cached in
// memory so time zone lookups stay synchronous. Until it is first saved, the defaults apply and
// the time zone follows the machine's. Everything that needs the time zone asks for it each
// time, so a change applies at once.
import { OwnerProfile, type OwnerProfilePatch } from '@widgetbutler/sdk'
import { and, eq } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { systemTimeZone } from '../time.ts'

const ROW = { owner: 'core', key: 'profile' } as const

export function defaultProfile(): OwnerProfile {
  return {
    name: '',
    timeZone: systemTimeZone(),
    units: { weight: 'kg', length: 'cm', temperature: 'c' },
    aboutMe: '',
    exportFolders: null,
  }
}

type Saved = { profile: OwnerProfile; updatedAt: string } | null

export interface ProfileOptions {
  /** The export folders while none are saved (homeExportFolders); none at all by default. */
  defaultExports?: () => string[]
}

export class ProfileStore {
  readonly #db: Db
  readonly #log: Logger
  readonly #defaultExports: () => string[]
  #saved: Saved

  private constructor(db: Db, log: Logger, saved: Saved, opts: ProfileOptions) {
    this.#db = db
    this.#log = log
    this.#saved = saved
    this.#defaultExports = opts.defaultExports ?? (() => [])
  }

  static async open(db: Db, log: Logger, opts: ProfileOptions = {}): Promise<ProfileStore> {
    const [row] = await db.orm
      .select()
      .from(settings)
      .where(and(eq(settings.owner, ROW.owner), eq(settings.key, ROW.key)))
    if (row === undefined) return new ProfileStore(db, log, null, opts)
    const parsed = OwnerProfile.safeParse(row.value)
    if (!parsed.success) {
      // Never stop startup over it: the defaults apply until the profile is saved again.
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.code}`)
      log.error({ issues }, 'the stored owner profile is invalid; using the defaults')
      return new ProfileStore(db, log, null, opts)
    }
    return new ProfileStore(db, log, { profile: parsed.data, updatedAt: row.updatedAt }, opts)
  }

  get(): OwnerProfile {
    return this.#saved?.profile ?? defaultProfile()
  }

  timeZone(): string {
    return this.get().timeZone
  }

  /** The export folders in use: the saved ones, or the home's default (ADR-0012). */
  exportFolders(): string[] {
    return this.get().exportFolders ?? this.#defaultExports()
  }

  /** When the profile was last saved; null while the defaults apply. */
  get updatedAt(): string | null {
    return this.#saved?.updatedAt ?? null
  }

  /** Applies a checked patch and saves the whole profile. */
  async update(patch: OwnerProfilePatch, at = new Date()): Promise<OwnerProfile> {
    const before = this.get()
    const profile = OwnerProfile.parse({
      ...before,
      ...patch,
      units: { ...before.units, ...patch.units },
    })
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value: profile, updatedAt })
      .onConflictDoUpdate({
        target: [settings.owner, settings.key],
        set: { value: profile, updatedAt },
      })
    this.#saved = { profile, updatedAt }
    // Field names only: the values are personal.
    this.#log.info({ fields: Object.keys(patch) }, 'owner profile updated')
    return profile
  }
}
