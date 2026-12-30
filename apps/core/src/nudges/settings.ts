// The owner's nudge settings (#145, ADR-0033): one `settings` row (owner "nudges", key
// "settings"), read leniently on every tick so a change reaches a running core at once. The
// daily budget and each portal's share, the snooze, the cue, the lock's actions, fade and
// colour, and the voice step's say action (#495). There are no quiet hours (ADR-0066): a row
// saved before that still holds them reads without them, and the next change drops them. The
// cue, every lock and every voice step ship off; the actions they name must be declared writes
// whose input fits the step's shape (`actionFits`), never core's own.
//
// Beside it one more row (key "pause", ADR-0097): the pause of every lock rule. It is read with
// the settings, so the engine and each lock step see it wherever they see the settings, and it
// is written only by `setPaused`, never by a change of the settings.
import { ownerOf } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { PluginHost } from '../plugins/host.ts'
import { RESERVED_IDS } from '../plugins/registry.ts'

const ROW = { owner: 'nudges', key: 'settings' } as const
/** The lock rules' pause (ADR-0097): its own row, so a change of the settings never writes it. */
const PAUSE_ROW = { owner: 'nudges', key: 'pause' } as const

export interface NudgeSettings {
  /** The most nudges started in a day, across every portal. */
  daily: number
  /** The most one portal's nudges may start in a day. */
  perPortal: number
  snoozeMinutes: number
  /** The cue step's switch, action and room (an id from the lights portal). */
  cueOn: boolean
  cueAction: string
  cueRoom: string | null
  lockAction: string
  unlockAction: string
  /**
   * The kill switch (#490): ends every lock at once, for the hub's Release every lock button and
   * `cli nudges release`, both in a chain the owner started.
   */
  unlockAllAction: string
  /**
   * The voice step's action (#495): a portal's write that takes `{ sayingId }` and answers
   * `{ said }`, as `echo.say` does. It runs only at `may: auto`, with the saying the owner chose
   * for the nudge.
   */
  sayAction: string
  fadeMinutes: number
  colour: string
  /**
   * The lock rules are paused (ADR-0097): no run locks, and none holds a light, until the owner
   * resumes them. Never part of a settings change: `setPaused` alone writes it.
   */
  lockPaused: boolean
  /** When the pause began, or null while the rules apply. */
  lockPausedSince: string | null
}

/** The pause as its own row holds it. */
const Pause = z.object({ paused: z.boolean(), since: z.iso.datetime().nullable() })

export const NUDGE_DEFAULTS: NudgeSettings = {
  daily: 5,
  perPortal: 2,
  snoozeMinutes: 30,
  cueOn: false,
  cueAction: 'hue.cue',
  cueRoom: null,
  lockAction: 'hue.lock',
  unlockAction: 'hue.unlock',
  unlockAllAction: 'hue.unlockAll',
  sayAction: 'echo.say',
  fadeMinutes: 10,
  colour: '#ff0000',
  lockPaused: false,
  lockPausedSince: null,
}

const Action = z.string().regex(/^[a-z][a-z0-9-]*\.[a-zA-Z][a-zA-Z0-9_]*$/)
const Room = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/)

export const NudgeSettingsPatch = z.strictObject({
  daily: z.int().min(0).max(50).optional(),
  perPortal: z.int().min(0).max(50).optional(),
  snoozeMinutes: z.int().min(5).max(240).optional(),
  cueOn: z.boolean().optional(),
  cueAction: Action.optional(),
  cueRoom: Room.nullable().optional(),
  lockAction: Action.optional(),
  unlockAction: Action.optional(),
  unlockAllAction: Action.optional(),
  sayAction: Action.optional(),
  fadeMinutes: z.int().min(0).max(60).optional(),
  colour: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .optional(),
})
export type NudgeSettingsPatch = z.output<typeof NudgeSettingsPatch>

/**
 * The sample input each step's action must take, so a setting can't name an unrelated action.
 * The room is a bridge's kind of id ("1"), which the lights portal's room pattern takes; the
 * saying is the Echo's kind of id ("sy-" and eight letters), which `echo.say` takes.
 */
export const STEP_INPUTS = {
  sayAction: { sayingId: 'sy-aaaaaaaa' },
  cueAction: { room: '1', strength: 'short' },
  lockAction: {
    room: '1',
    key: 'example.nudge:2030-01-01',
    fadeMinutes: 10,
    colour: '#ff0000',
  },
  unlockAction: { key: 'example.nudge:2030-01-01' },
} as const

/** A change that doesn't fit: the message names the setting. */
export class NudgeSettingError extends Error {
  override name = 'NudgeSettingError'
}

export class NudgeSettingsStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  async get(): Promise<NudgeSettings> {
    const rows = await this.#db.orm
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(eq(settings.owner, ROW.owner))
    const row = rows.find((r) => r.key === ROW.key)
    const value: NudgeSettings = { ...NUDGE_DEFAULTS }
    const saved = (typeof row?.value === 'object' && row.value !== null ? row.value : {}) as Record<
      string,
      unknown
    >
    for (const [field, schema] of Object.entries(NudgeSettingsPatch.shape)) {
      const v = schema.safeParse(saved[field])
      if (v.success && v.data !== undefined) Object.assign(value, { [field]: v.data })
    }
    // The pause's own row; a value that doesn't read is no pause.
    const pause = Pause.safeParse(rows.find((r) => r.key === PAUSE_ROW.key)?.value)
    if (pause.success && pause.data.paused) {
      value.lockPaused = true
      value.lockPausedSince = pause.data.since
    }
    return value
  }

  /**
   * Pauses or resumes the lock rules (ADR-0097): one write of the pause's own row. Answers the
   * settings as they are then. A pause that is already on keeps the time it began.
   */
  async setPaused(paused: boolean, at: Date): Promise<NudgeSettings> {
    const before = await this.get()
    if (before.lockPaused === paused) return before
    const updatedAt = at.toISOString()
    const value = { paused, since: paused ? updatedAt : null }
    await this.#db.orm
      .insert(settings)
      .values({ ...PAUSE_ROW, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return { ...before, lockPaused: paused, lockPausedSince: value.since }
  }

  /**
   * Checks a change, then saves it. `actionFits` says whether a named action is a declared,
   * running write (not core's own) whose input takes that step's sample input; `releaseFits`,
   * whether one is a kill switch (releaseActionFits); `sayFits`, whether one is a say action
   * (sayActionFits). Without them, `unlockAllAction` and `sayAction` are refused.
   */
  async update(
    patch: unknown,
    actionFits: (name: string, input: unknown) => boolean,
    at: Date,
    releaseFits: (name: string) => boolean = () => false,
    sayFits: (name: string) => boolean = () => false,
  ): Promise<NudgeSettings> {
    const parsed = NudgeSettingsPatch.safeParse(patch)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      const field = issue?.path.join('.') ?? ''
      throw new NudgeSettingError(`"${field}": ${issue?.message ?? 'invalid'}.`)
    }
    for (const field of ['cueAction', 'lockAction', 'unlockAction'] as const) {
      const name = parsed.data[field]
      if (name !== undefined && !actionFits(name, STEP_INPUTS[field])) {
        throw new NudgeSettingError(
          `"${field}": "${name}" isn't a portal's write that takes this step's input.`,
        )
      }
    }
    const release = parsed.data.unlockAllAction
    if (release !== undefined && !releaseFits(release)) {
      throw new NudgeSettingError(
        `"unlockAllAction": "${release}" isn't a portal's write that takes no input and answers how many locks it released.`,
      )
    }
    const say = parsed.data.sayAction
    if (say !== undefined && !sayFits(say)) {
      throw new NudgeSettingError(
        `"sayAction": "${say}" isn't a portal's write that takes { sayingId } and answers whether it said it.`,
      )
    }
    const { lockPaused, lockPausedSince, ...saved } = await this.get()
    const value = { ...saved, ...stripUndefined(parsed.data) }
    // A lock is released by its own portal: the unlock action must be the lock action's neighbour.
    if (ownerOf(value.unlockAction) !== ownerOf(value.lockAction)) {
      throw new NudgeSettingError('"unlockAction": it must be in the same portal as "lockAction".')
    }
    const updatedAt = at.toISOString()
    await this.#db.orm
      .insert(settings)
      .values({ ...ROW, value, updatedAt })
      .onConflictDoUpdate({ target: [settings.owner, settings.key], set: { value, updatedAt } })
    return { ...value, lockPaused, lockPausedSince }
  }
}

/** The settings a change may write: every one but the pause, which has its own row. */
type Saved = Omit<NudgeSettings, 'lockPaused' | 'lockPausedSince'>

const stripUndefined = (o: Record<string, unknown>): Partial<Saved> =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined))

/**
 * Whether a setting may name this action for a step (ADR-0033): a running portal's write an
 * automation may call, never core's own, whose input declares and takes the step's sample input.
 */
export const stepActionFits =
  (host: Pick<PluginHost, 'action'>) =>
  (name: string, input: unknown): boolean => {
    const action = host.action(name)
    return (
      action !== undefined &&
      action.contract.mutates &&
      action.contract.automatable !== false &&
      !RESERVED_IDS.has(ownerOf(name)) &&
      declares(action.contract.input, input)
    )
  }

/** Why a lock can't run now (#673): its action asks first, is set to Never, or doesn't fit. */
export type LockWhy = 'ask' | 'never' | 'missing'

/** Whether a lock could run now, and if not, why (the reduced nudges view's `lock`). */
export interface LockReadiness {
  ready: boolean
  why: LockWhy | null
}

/**
 * The one answer to "can a lock run now" (#673), for the engine's lock step, the nudges view, a
 * rule's write and `nudges.allowLock`: `missing` when the settings' lock or unlock action isn't a
 * running portal's write that takes its step's input; else the lock action's `may` now (`never`,
 * `ask`), or ready at `auto`.
 */
export async function lockReadiness(
  host: Pick<PluginHost, 'action' | 'mayFor'>,
  s: Pick<NudgeSettings, 'lockAction' | 'unlockAction'>,
): Promise<LockReadiness> {
  const fits = stepActionFits(host)
  if (
    !fits(s.lockAction, STEP_INPUTS.lockAction) ||
    !fits(s.unlockAction, STEP_INPUTS.unlockAction)
  ) {
    return { ready: false, why: 'missing' }
  }
  const may = await host.mayFor(s.lockAction)
  return may === 'auto' ? { ready: true, why: null } : { ready: false, why: may }
}

/**
 * Whether a setting may name this action as the kill switch (#490): a running portal's write,
 * never core's own, whose input is an object with no fields and whose output is an object with
 * one field, `released`, a count, as `hue.unlockAll` is. Neither a lock nor a single unlock fits
 * (each takes input, and an unlock's `released` is a switch), nor a write with a loose output.
 */
export const releaseActionFits =
  (host: Pick<PluginHost, 'action'>) =>
  (name: string): boolean => {
    const action = host.action(name)
    if (action === undefined || !action.contract.mutates || RESERVED_IDS.has(ownerOf(name))) {
      return false
    }
    const { input, output } = action.contract
    if (!(input instanceof z.ZodObject) || Object.keys(input.shape).length > 0) return false
    if (!(output instanceof z.ZodObject) || Object.keys(output.shape).join() !== 'released') {
      return false
    }
    const out = output.safeParse({ released: 0 })
    return (
      out.success &&
      typeof (out.data as { released?: unknown }).released === 'number' &&
      !output.safeParse({ released: true }).success
    )
  }

/**
 * Whether a setting may name this action for the voice step (#495): a step action (stepActionFits)
 * that takes `{ sayingId }` and nothing more is needed, and whose output is an object that answers
 * `said` as a switch, as `echo.say` does, so the step can tell a saying held back from one said.
 */
export const sayActionFits =
  (host: Pick<PluginHost, 'action'>) =>
  (name: string): boolean => {
    if (!stepActionFits(host)(name, STEP_INPUTS.sayAction)) return false
    const output = host.action(name)?.contract.output
    if (!(output instanceof z.ZodObject) || !('said' in output.shape)) return false
    return (
      output.safeParse({ said: true }).success &&
      output.safeParse({ said: false }).success &&
      !output.safeParse({ said: 'yes' }).success
    )
  }

/**
 * Whether an input schema declares and takes every field of the sample, and refuses an empty
 * input: a zod object drops unknown keys, so an action that takes `{}` would take anything.
 */
function declares(schema: z.ZodType, sample: unknown): boolean {
  const parsed = schema.safeParse(sample)
  if (!parsed.success || schema.safeParse({}).success) return false
  const out = parsed.data as Record<string, unknown>
  return Object.keys(sample as object).every((k) => k in out)
}
