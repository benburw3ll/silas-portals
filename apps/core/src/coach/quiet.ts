// A portal going quiet gets one question (#513): once a night, for each running portal whose
// master has `learns.quiet`, core asks the portal's own `knows.active` about each of the last 28
// owner days. One used on at least 10 of them and on none of the last 5 gets a `checkin`
// proposal from Silas: Make it easier, Pause it or Leave it. At most one a night, and never twice
// for a portal within 30 days, whatever the answer was. No AI anywhere: a hook that asks for it
// is refused (masters.ts `hook`).
//
// The switch is one `settings` row (owner "coach", key "quietCheck"), off until the owner turns it
// on in the hub or with `cli coach quiet on`. Logs hold portal ids, counts and proposal ids, never
// a line, an answer or a message.
import type { PluginDef } from '@silas/sdk'
import { and, eq, gte } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { proposals, settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { hook } from '../masters/masters.ts'
import type { PluginHost } from '../plugins/host.ts'
import { ProposalError } from '../proposals/service.ts'
import { addDays, dayKey } from '../time.ts'

/** The proposal kind the question is filed as. */
export const CHECKIN_KIND = 'checkin'
/** The owner days looked at, ending yesterday. */
export const LOOK_DAYS = 28
/** A portal counts as used most days from this many used days among them. */
export const MIN_USED_DAYS = 10
/** ...and as gone quiet once the last this many days have none. */
export const QUIET_DAYS = 5
/** A portal asked about is not asked again for this long, whatever the answer. */
export const ASK_EVERY_DAYS = 30
/** A portal with more days than this it couldn't answer about is skipped that night. */
export const MAX_UNKNOWN_DAYS = 3

const OWNER = 'coach'
const KEY = 'quietCheck'
const DAY_MS = 24 * 60 * 60_000
/** A question within this long before a run means one was asked this night already. */
const NIGHT_MS = 12 * 60 * 60_000

/** The `checkin` payload: the portal's id and the counts the question is from. */
export const CheckinPayload = z.strictObject({
  portal: z.string().regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
  usedDays: z.int().min(0).max(LOOK_DAYS),
  quietDays: z.int().min(0).max(LOOK_DAYS),
})
export type CheckinPayload = z.output<typeof CheckinPayload>

/** The quiet check's switch: off until the owner turns it on. */
export class QuietSwitch {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<boolean> {
    const [row] = await this.#db.orm
      .select({ value: settings.value })
      .from(settings)
      .where(and(eq(settings.owner, OWNER), eq(settings.key, KEY)))
    const parsed = z.object({ on: z.boolean() }).safeParse(row?.value)
    return parsed.success && parsed.data.on
  }

  async set(on: boolean, at = new Date()): Promise<boolean> {
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ owner: OWNER, key: KEY, value: { on }, updatedAt })
      .onConflictDoUpdate({
        target: [settings.owner, settings.key],
        set: { value: { on }, updatedAt },
      })
    return on
  }
}

/**
 * The rule, for one portal's answers over the LOOK_DAYS days, oldest first: true used, false not,
 * null unknown (late or failing). It asks when the portal was used on at least MIN_USED_DAYS days
 * and on none of the last QUIET_DAYS, each of those known. More than MAX_UNKNOWN_DAYS unknown
 * days, and it doesn't judge (`skip`).
 */
export function quietVerdict(days: readonly (boolean | null)[]): {
  ask: boolean
  skip: boolean
  usedDays: number
  quietDays: number
} {
  const usedDays = days.filter((d) => d === true).length
  const unknown = days.filter((d) => d === null).length
  let quietDays = 0
  for (let i = days.length - 1; i >= 0 && days[i] === false; i--) quietDays++
  const skip = unknown > MAX_UNKNOWN_DAYS
  return {
    ask: !skip && usedDays >= MIN_USED_DAYS && quietDays >= QUIET_DAYS,
    skip,
    usedDays,
    quietDays,
  }
}

/** What the job files: a proposal from Silas, as ProposalService.propose takes it. */
export type FileCheckin = (input: {
  kind: typeof CHECKIN_KIND
  portal: string
  from: 'silas'
  title: string
  why: string
  payload: CheckinPayload
}) => Promise<{ id: number }>

export interface QuietCheckDeps {
  db: Db
  host: Pick<PluginHost, 'context'> & {
    readonly registry: { readonly plugins: readonly PluginDef[] }
  }
  log: Logger
  timeZone: () => string
  switch: Pick<QuietSwitch, 'get'>
  file: FileCheckin
  /** Each `active` answer's limit; the master hooks' own unless a test says. */
  timeoutMs?: number
}

/** The `core.quietCheck` job's work. */
export class QuietCheck {
  readonly #deps: QuietCheckDeps
  readonly #log: Logger

  constructor(deps: QuietCheckDeps) {
    this.#deps = deps
    this.#log = deps.log.child({ component: 'quiet-check' })
  }

  /**
   * One night's check at `at`: nothing while the switch is off; else at most one `checkin`, for
   * the portal with the most used days among those the rule asks about. Answers the proposal's id,
   * or null.
   */
  async run(at: Date, signal?: AbortSignal): Promise<number | null> {
    if (!(await this.#deps.switch.get())) return null
    // One a night, even when the job is run again by hand: any portal's question in the last
    // 12 hours ends the night.
    if (await this.#askedSince(null, new Date(at.getTime() - NIGHT_MS).toISOString())) return null
    const today = dayKey(at, this.#deps.timeZone())
    const days = Array.from({ length: LOOK_DAYS }, (_, i) => addDays(today, i - LOOK_DAYS))
    const since = new Date(at.getTime() - ASK_EVERY_DAYS * DAY_MS).toISOString()
    const candidates: { plugin: PluginDef; usedDays: number; quietDays: number }[] = []
    for (const plugin of this.#deps.host.registry.plugins) {
      const active = plugin.knows?.active
      const id = plugin.manifest.id
      if (active === undefined || plugin.manifest.master?.learns?.quiet !== true) continue
      if (await this.#askedSince(id, since)) continue
      const answers: (boolean | null)[] = []
      for (const day of days) {
        if (signal?.aborted === true) return null
        const r = await hook(this.#deps.host, this.#log, id, 'active', (ctx) => active(day, ctx), {
          ...(this.#deps.timeoutMs === undefined ? {} : { timeoutMs: this.#deps.timeoutMs }),
          ...(signal === undefined ? {} : { signal }),
        })
        answers.push(typeof r === 'boolean' ? r : null)
      }
      const v = quietVerdict(answers)
      if (v.skip) this.#log.info({ plugin: id }, 'quiet check: too many days unknown')
      if (v.ask) candidates.push({ plugin, usedDays: v.usedDays, quietDays: v.quietDays })
    }
    candidates.sort((a, b) => b.usedDays - a.usedDays)
    const pick = candidates[0]
    if (pick === undefined) return null
    const id = pick.plugin.manifest.id
    const name = pick.plugin.manifest.name
    try {
      const row = await this.#deps.file({
        kind: CHECKIN_KIND,
        portal: id,
        from: 'silas',
        title: `You have not used ${name} for ${String(pick.quietDays)} days`,
        why: `Used on ${String(pick.usedDays)} of the last ${String(LOOK_DAYS)} days, none of the last ${String(pick.quietDays)}.`,
        payload: { portal: id, usedDays: pick.usedDays, quietDays: pick.quietDays },
      })
      this.#log.info(
        { plugin: id, usedDays: pick.usedDays, quietDays: pick.quietDays, id: row.id },
        'quiet check: asked',
      )
      return row.id
    } catch (err) {
      // The inbox's limits hold (20 waiting, 3 a day from Silas): tried again tomorrow night.
      if (!(err instanceof ProposalError)) throw err
      this.#log.info({ plugin: id, code: err.code }, 'quiet check: not filed')
      return null
    }
  }

  /** Whether a `checkin` for the portal (or any, for null) was filed since then, in any state. */
  async #askedSince(portal: string | null, since: string): Promise<boolean> {
    const [row] = await this.#deps.db.orm
      .select({ id: proposals.id })
      .from(proposals)
      .where(
        and(
          eq(proposals.kind, CHECKIN_KIND),
          ...(portal === null ? [] : [eq(proposals.portal, portal)]),
          gte(proposals.created, since),
        ),
      )
      .limit(1)
    return row !== undefined
  }
}
