// Each alert's switch, options (ADR-0015), what it does in quiet hours (#209) and whether the
// owner took it off the hub's Alerts page (#937), as `settings` rows (owner "alerts", key = the
// alert's name). Read from the database on every use, so `cli alerts` and the hub change a
// running core at once. Stored values are read leniently: an option that no longer fits the
// alert's schema falls back to its default. Changes are strict.
import { ownerOf, type AlertDef } from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import { DEFAULT_QUIET_MODE, QUIET_MODES, type QuietMode } from './delivery.ts'

const OWNER = 'alerts'

const Saved = z.object({
  on: z.boolean().optional().catch(undefined),
  options: z.record(z.string(), z.unknown()).optional().catch(undefined),
  quiet: z.enum(QUIET_MODES).optional().catch(undefined),
  removed: z.boolean().optional().catch(undefined),
})

export interface AlertSetting {
  on: boolean
  /** Every option, defaults filled in. */
  options: Record<string, unknown>
  /** What it does when raised in quiet hours: by default it's held until they end. */
  quiet: QuietMode
  /**
   * Taken off the hub's Alerts page (#937): it never sends, and its switch stays as it was, so a
   * restore brings it back unchanged. Core's own alerts can't be removed.
   */
  removed: boolean
}

export interface AlertPatch {
  on?: boolean
  /** Only the options to change. */
  options?: Record<string, unknown>
  quiet?: QuietMode
  removed?: boolean
}

/** A change that doesn't fit the alert: the message names the option. */
export class AlertSettingError extends Error {
  override name = 'AlertSettingError'
}

/** The saved options over the defaults, keeping only those that still fit. */
function lenient(
  def: AlertDef,
  saved: Record<string, unknown> | undefined,
): Record<string, unknown> {
  let options: Record<string, unknown> = def.options.parse({})
  for (const [field, value] of Object.entries(saved ?? {})) {
    if (!(field in def.options.shape)) continue
    const tried = def.options.safeParse({ ...options, [field]: value })
    if (tried.success) options = tried.data
  }
  return options
}

export class AlertSettings {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(def: AlertDef): Promise<AlertSetting> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, def.name)))
    const saved = Saved.safeParse(row?.value ?? {})
    const value = saved.success ? saved.data : {}
    return {
      on: value.on ?? def.defaultOn,
      options: lenient(def, value.options),
      quiet: value.quiet ?? DEFAULT_QUIET_MODE,
      removed: value.removed ?? false,
    }
  }

  async update(def: AlertDef, patch: AlertPatch, at = new Date()): Promise<AlertSetting> {
    const current = await this.get(def)
    let options = current.options
    if (patch.options !== undefined) {
      const changes = def.options.partial().strict().safeParse(patch.options)
      if (!changes.success) {
        const issue = changes.error.issues[0]
        const field = issue?.path.join('.') ?? ''
        throw new AlertSettingError(
          field === ''
            ? `"${def.name}" has no such option.`
            : `"${def.name}" option "${field}": ${issue?.message ?? 'invalid'}.`,
        )
      }
      options = def.options.parse({ ...current.options, ...changes.data })
    }
    if (patch.quiet !== undefined && !QUIET_MODES.includes(patch.quiet)) {
      throw new AlertSettingError(`"quiet" is one of ${QUIET_MODES.join(', ')}.`)
    }
    if (patch.removed === true && ownerOf(def.name) === 'core') {
      throw new AlertSettingError(
        `"${def.name}" is core's own: it can be switched off, not removed.`,
      )
    }
    const value = {
      on: patch.on ?? current.on,
      options,
      quiet: patch.quiet ?? current.quiet,
      removed: patch.removed ?? current.removed,
    }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key: def.name, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return value
  }
}
