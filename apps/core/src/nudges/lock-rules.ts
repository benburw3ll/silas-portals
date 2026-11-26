// A lock rule's checks (ADR-0037): the nudge a `nudge` proposal or an owner action from a portal's
// window may change is a running portal's nudge whose ladder has a lock step, and the time it may
// move to is "HH:MM", taken by the want's own schema, at any hour (ADR-0066). Pure: each answers
// a plain problem, or the nudge.
import { hasLockStep, isCheckIn, ownerOf, type MasterNudge, type PluginDef } from '@silas/sdk'
import type { z } from 'zod'

export const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

/** A lock nudge as a running portal declares it, with the want its time is, if it has one. */
export interface LockNudge {
  readonly plugin: PluginDef
  readonly nudge: MasterNudge
  /** The time-of-day want the nudge starts at; null for one its portal's code starts. */
  readonly want: string | null
}

/** The running portal's nudge `name` with a lock step, or why there is none. */
export function findLockNudge(plugins: readonly PluginDef[], name: string): LockNudge | string {
  // Only the portal whose id the name starts with: a nudge is always its own portal's.
  for (const plugin of plugins.filter((p) => p.manifest.id === ownerOf(name))) {
    const nudge = plugin.manifest.master?.nudges?.find((n) => n.name === name)
    if (nudge === undefined) continue
    if (isCheckIn(nudge) || !hasLockStep(nudge)) return `"${name}" has no lock step`
    return { plugin, nudge, want: nudge.startAt?.want ?? null }
  }
  return `"${name}" isn't a nudge of a portal that is on`
}

/** Why `time` can't be the lock nudge's start, or null when it can (condition 5). */
export function timeProblem(time: string, found: LockNudge): string | null {
  const { nudge, want, plugin } = found
  if (want === null)
    return `"${nudge.name}" starts from its portal's code: it has no time to change`
  if (!HHMM.test(time)) return 'the time must be "HH:MM"'
  const schema = (plugin.manifest.master?.wants?.shape as Record<string, z.ZodType> | undefined)?.[
    want
  ]
  if (schema?.safeParse(time).success !== true) return `"${want}" doesn't take ${time}`
  return null
}
