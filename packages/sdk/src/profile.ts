// The owner profile (ADR-0007): who the app is for. Nothing personal lives in code or prompts;
// it all comes from here. The schemas are shared by core and the settings UI.
import { z } from 'zod'

/** The runtime's canonical name for an IANA time zone ("utc" becomes "UTC"), or null. */
export function canonicalTimeZone(name: string): string | null {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone
  } catch {
    return null
  }
}

const TimeZone = z
  .string()
  .trim()
  .transform((name, ctx) => {
    const canonical = canonicalTimeZone(name)
    if (canonical === null) {
      ctx.addIssue({ code: 'custom', message: 'must be an IANA time zone name (Area/City or UTC)' })
      return z.NEVER
    }
    return canonical
  })

export const Units = z.object({
  weight: z.enum(['kg', 'lb']),
  length: z.enum(['cm', 'in']),
  temperature: z.enum(['c', 'f']),
})
export type Units = z.output<typeof Units>

/** An absolute folder: a drive path, a UNC share or a POSIX path. */
const Folder = z
  .string()
  .trim()
  .min(1)
  .max(260)
  .refine((p) => /^(?:[A-Za-z]:[\\/]|\\\\[^\\]|\/)/.test(p), 'must be an absolute folder')
  .refine((p) => !p.split(/[\\/]/).includes('..'), 'may not contain ".."')

/** Where plugins also export readable copies of their data (ADR-0013); null means nowhere. */
export const ExportFolders = z.array(Folder).min(1).max(4).nullable()

const tenth = (n: number): number => Math.round(n * 10) / 10

/**
 * Where the owner is, for sunrise and sunset (#109): rounded to 1 decimal place (about 11 km)
 * when saved, so it never pins down a home. Null until set.
 */
export const OwnerLocation = z
  .strictObject({ lat: z.number().min(-90).max(90), lon: z.number().min(-180).max(180) })
  .transform(({ lat, lon }) => ({ lat: tenth(lat), lon: tenth(lon) }))
export type OwnerLocation = z.output<typeof OwnerLocation>

export const OwnerProfile = z.object({
  /** What the app and the assistant call the owner. Empty until set. */
  name: z.string().trim().max(100),
  /** Sets the owner's calendar days: daily logs, daily AI caps, job schedules. */
  timeZone: TimeZone,
  units: Units,
  /** What the owner wants the AI to know about them. Sent only with requests that ask for it. */
  aboutMe: z.string().trim().max(4000),
  /**
   * Optional export folders: plugins also write readable copies as `<folder>\<plugin name>\…`
   * in each. Null until set, which means none: the database is the only copy (ADR-0013). They
   * name the owner's folders, so only admins see them.
   */
  exportFolders: ExportFolders.default(null),
  /**
   * For automations' sun triggers and conditions (#109); null means none fire. Only admins see
   * it, and portals never do (it isn't in OwnerInfo).
   */
  location: OwnerLocation.nullable().default(null),
})
export type OwnerProfile = z.output<typeof OwnerProfile>

/** A change to the profile: any fields, units one at a time. Unknown fields are refused. */
export const OwnerProfilePatch = z
  .strictObject({
    name: OwnerProfile.shape.name,
    timeZone: TimeZone,
    units: z.strictObject(Units.partial().shape),
    aboutMe: OwnerProfile.shape.aboutMe,
    exportFolders: ExportFolders,
    location: OwnerLocation.nullable(),
  })
  .partial()
export type OwnerProfilePatch = z.output<typeof OwnerProfilePatch>

/** What plugins see of the owner. The "about me" text goes only to the AI, and only on request. */
export type OwnerInfo = Pick<OwnerProfile, 'name' | 'timeZone' | 'units'>
