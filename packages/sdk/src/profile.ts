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

export const OwnerProfile = z.object({
  /** What the app and the assistant call the owner. Empty until set. */
  name: z.string().trim().max(100),
  /** Sets the owner's calendar days: daily logs, daily AI caps, job schedules. */
  timeZone: TimeZone,
  units: Units,
  /** What the owner wants the AI to know about them. Sent only with requests that ask for it. */
  aboutMe: z.string().trim().max(4000),
})
export type OwnerProfile = z.output<typeof OwnerProfile>

/** A change to the profile: any fields, units one at a time. Unknown fields are refused. */
export const OwnerProfilePatch = z
  .strictObject({
    name: OwnerProfile.shape.name,
    timeZone: TimeZone,
    units: z.strictObject(Units.partial().shape),
    aboutMe: OwnerProfile.shape.aboutMe,
  })
  .partial()
export type OwnerProfilePatch = z.output<typeof OwnerProfilePatch>

/** What plugins see of the owner. The "about me" text goes only to the AI, and only on request. */
export type OwnerInfo = Pick<OwnerProfile, 'name' | 'timeZone' | 'units'>
