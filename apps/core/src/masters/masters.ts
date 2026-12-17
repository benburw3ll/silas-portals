// Portal masters (ADR-0025): the owner's values for each portal's charter, what `may` an action
// has, the masters' text for the system prompt and their daily lines for the user turn. The
// plugin ships defaults in its manifest; the owner's values are `settings` rows (owner
// "masters", key = the plugin id), read leniently so a hand edit never stops the assistant, and
// changed only through the hub or `cli masters` (admins), or by an approved `nudge` proposal
// (ADR-0037: a lock nudge's goal time, switch and lock), or by the owner's `nudges.*` actions
// from a portal's window. A plugin or Silas never changes `may`, and the one proposal that does
// is core's own `may` proposal (#515, coach/trust.ts), applied only on the owner's Approve. Every
// write goes through MasterStore.update, which keeps "one light, one rule" across all masters.
import {
  defaultMay,
  describedAs,
  EventId,
  GOAL_KEY,
  hasLockStep,
  isCheckIn,
  ladderOf,
  MASTER_HOOK_TIMEOUT_MS,
  MAX_DAILY_LINE_CHARS,
  MAX_GOAL_TITLE_CHARS,
  MAX_OWNER_GOALS,
  MAY_LEVELS,
  wantKind,
  type MasterNudge,
  type May,
  type PluginDef,
  type PortalMaster,
  type PortalStatus,
} from '@silas/sdk'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { abortable } from '../abort.ts'
import type { Db } from '../db/client.ts'
import { settings } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { HHMM } from '../nudges/lock-rules.ts'
import type { PluginHost } from '../plugins/host.ts'
import { mayNameCoreAction } from '../plugins/registry.ts'
import { dayName } from '../time.ts'

const OWNER = 'masters'

/** Per turn: all rendered masters together, and one master (ADR-0025). */
export const MASTERS_CHARS = 4_800
export const ONE_MASTER_CHARS = 1_200
/** Per turn: all user-turn parts (daily lines, wants met) together, and one portal's. */
export const TODAY_CHARS = 1_600
export const ONE_TODAY_CHARS = 400

/**
 * The limits for the portals a plan turn names (#995): each part may take the turn's whole
 * `total`, never a share of it or the one-portal limit, so what the message is about goes in
 * full. A bound all the same, should a portal give far more than it may.
 */
export const wholeLimits = (total: number, parts: number): { one: number; total: number } => ({
  one: total,
  total: total * Math.max(parts, 1),
})

/** The owner's values for one portal's master. Only what the owner set is stored. */
export interface MasterValues {
  wants: Record<string, unknown>
  /** Overrides of the shipped `may`. */
  may: Record<string, May>
  /** Nudge and check-in switches, their budget shares and a lock nudge's lock (#145). */
  nudges: Record<string, NudgeValues>
  /** The memory switch (#150); null leaves the plugin's choice. */
  memory: boolean | null
}

/**
 * The owner's values for one nudge or check-in (#145, ADR-0033). `lock` is the light lock of a
 * nudge whose ladder has a lock step: its switch and its room, an id from `hue.rooms` (never a
 * name). `saying` is the saying a nudge whose ladder has a voice step speaks (#495): an id from
 * the say action's portal (`echo.sayings`), never its label; null speaks nothing. Everything
 * ships off.
 */
export interface NudgeValues {
  on: boolean
  share: number | null
  /**
   * `lights` (ADR-0037 decision 6): the bridge light ids that have this nudge as their rule, at
   * most MAX_LOCK_LIGHTS, ids only. A light is on at most one nudge's list in the whole home: the
   * store refuses a write that would put it on a second (MasterStore.update). `backAfter`
   * (ADR-0037 decision 9): for each light on `lights`, the minutes (0 to 120) before a switched
   * off or changed bulb turns red again, or null for not while the lock holds; only ids on
   * `lights` have an entry, and a listed light with none reads as BACK_AFTER_DEFAULT.
   */
  lock: {
    on: boolean
    room: string | null
    lights: string[]
    backAfter: Record<string, number | null>
  }
  saying: string | null
  /**
   * The owner's goals of an `ownerGoals` nudge (ADR-0094), by key (GOAL_KEY, the portal's item
   * id): each its title, its time ("HH:MM"), the lights it holds red and their come-back minutes,
   * as `lock` keeps them. At most MAX_OWNER_GOALS; a goal always holds at least one light (one left
   * with none is removed). Its lights count in "one light, one rule" beside every `lock.lights`.
   * `{}` for any other nudge, and for a home saved before goals.
   */
  goals: Record<string, OwnerGoal>
}

/** One owner goal of an `ownerGoals` nudge (ADR-0094). */
export interface OwnerGoal {
  title: string
  time: string
  lights: string[]
  backAfter: Record<string, number | null>
}

/** The most lights one lock nudge's list holds (ADR-0037 decision 6). */
export const MAX_LOCK_LIGHTS = 50
/** A bulb's come-back minutes when its rule is made, and for a saved home without one (#674). */
export const BACK_AFTER_DEFAULT = 5
/** A bulb's come-back minutes as the owner sets them: 0 to 120, or null for never (#674). */
export const BackMinutes = z.int().min(0).max(120).nullable()

/** `backAfter` kept to `lights`, each listed light with its entry or the default. */
function backAfterOf(lights: readonly string[], raw: unknown): Record<string, number | null> {
  const saved =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {}
  const out: Record<string, number | null> = {}
  for (const id of lights) {
    const v = Object.hasOwn(saved, id) ? BackMinutes.safeParse(saved[id]) : null
    out[id] = v?.success === true ? v.data : BACK_AFTER_DEFAULT
  }
  return out
}

export const noValues = (): MasterValues => ({ wants: {}, may: {}, nudges: {}, memory: null })

/**
 * A nudge the owner never touched: off, no share of its own, its lock off with no room, no
 * saying.
 */
export const nudgeOff = (): NudgeValues => ({
  on: false,
  share: null,
  lock: { on: false, room: null, lights: [], backAfter: {} },
  saying: null,
  goals: {},
})

/** A goal's key as the owner's click gives it (ADR-0094): the portal's item id, never a title. */
export const GoalKey = z.string().regex(GOAL_KEY)
/** A goal's title: one line of 1 to MAX_GOAL_TITLE_CHARS characters. */
export const GoalTitle = z
  .string()
  .trim()
  .min(1)
  .max(MAX_GOAL_TITLE_CHARS)
  .regex(/^[^\r\n]*$/)

/** A nudge's goal by its key, its own entries only ("constructor" is a key, not a method). */
export const goalOf = (n: NudgeValues, key: string): OwnerGoal | undefined =>
  Object.hasOwn(n.goals, key) ? n.goals[key] : undefined

/** Every light a nudge holds: its own list and each of its goals'. */
export const heldLights = (n: NudgeValues): string[] => [
  ...n.lock.lights,
  ...Object.values(n.goals).flatMap((g) => g.lights),
]

/** Saved goals, cleaned: well-formed ones only, each with a light, at most MAX_OWNER_GOALS. */
function cleanGoals(raw: unknown): Record<string, OwnerGoal> {
  const out: Record<string, OwnerGoal> = {}
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return out
  for (const [key, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_OWNER_GOALS) break
    if (!GOAL_KEY.test(key) || typeof v !== 'object' || v === null) continue
    const g = v as Record<string, unknown>
    const title = GoalTitle.safeParse(g.title)
    const lights = cleanLights(g.lights)
    if (!title.success || typeof g.time !== 'string' || !HHMM.test(g.time)) continue
    if (lights.length === 0) continue
    out[key] = {
      title: title.data,
      time: g.time,
      lights,
      backAfter: backAfterOf(lights, g.backAfter),
    }
  }
  return out
}

/** Whether a nudge's ladder has a voice step (#495), so the owner can pick it a saying. */
export const hasVoiceStep = (n: Pick<MasterNudge, 'ladder'>): boolean =>
  ladderOf(n).some((s) => s.kind === 'voice')

/** A room id as the owner picks it: an id, so it can't hold a name or a sentence. */
const RoomId = EventId
/** A saying id as the owner picks it (#495): an id too, never a label or the words. */
const SayingRef = EventId
/** A bridge light id (ADR-0037): id-shaped as a room is, never a name. */
export const LightId = EventId

/** A saved list, cleaned: id-shaped ids, each once, at most MAX_LOCK_LIGHTS; [] for none. */
function cleanLights(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids = raw.filter((v): v is string => LightId.safeParse(v).success)
  return [...new Set(ids)].slice(0, MAX_LOCK_LIGHTS)
}

const Saved = z.object({
  wants: z.record(z.string(), z.unknown()).catch({}),
  may: z.record(z.string(), z.unknown()).catch({}),
  nudges: z.record(z.string(), z.unknown()).catch({}),
  memory: z.boolean().nullable().catch(null),
})

/** A stored row, cleaned: whatever doesn't fit is dropped, never an error. */
export function cleanValues(raw: unknown): MasterValues {
  const s = Saved.safeParse({ wants: {}, may: {}, nudges: {}, memory: null, ...(raw as object) })
  if (!s.success) return noValues()
  const may: Record<string, May> = {}
  for (const [k, v] of Object.entries(s.data.may)) {
    if ((MAY_LEVELS as readonly unknown[]).includes(v)) may[k] = v as May
  }
  const nudges: MasterValues['nudges'] = {}
  const obj = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  for (const [k, v] of Object.entries(s.data.nudges)) {
    // A hand-edited "__proto__" would set the record's prototype, not add a nudge.
    if (k === '__proto__') continue
    const n = obj(v)
    const share = typeof n.share === 'number' && n.share >= 0 && n.share <= 1 ? n.share : null
    const lock = obj(n.lock)
    const room = RoomId.safeParse(lock.room)
    const saying = SayingRef.safeParse(n.saying)
    const lights = cleanLights(lock.lights)
    nudges[k] = {
      on: n.on === true,
      share,
      lock: {
        on: lock.on === true,
        room: room.success ? room.data : null,
        lights,
        backAfter: backAfterOf(lights, lock.backAfter),
      },
      saying: saying.success ? saying.data : null,
      goals: cleanGoals(n.goals),
    }
  }
  return { wants: s.data.wants, may, nudges, memory: s.data.memory }
}

/** The master's wants: the owner's values over the shipped "no goal", keeping those that fit. */
/**
 * Whether facts may be filed under the portal and its ctx.memory reads them (#150, #151): the
 * owner's switch, else the master's `learns.memory`, else off.
 */
export const memoryOn = (master: PortalMaster | undefined, values: MasterValues): boolean =>
  values.memory ?? master?.learns?.memory ?? false

export function wantsOf(
  master: PortalMaster | undefined,
  values: MasterValues,
): Record<string, unknown> {
  const schema = master?.wants
  if (schema === undefined) return {}
  let wants = schema.safeParse({}).data ?? {}
  for (const [field, value] of Object.entries(values.wants)) {
    if (!(field in schema.shape)) continue
    const tried = schema.safeParse({ ...wants, [field]: value })
    if (tried.success) wants = tried.data
  }
  return wants
}

/**
 * What an action may do. A stored tool switch-off (`AssistantSettings.tools`) reads as `never`
 * and always wins; then the owner's choice; then the shipped one. A write the plugin ships as
 * `auto` is `ask`: only the owner makes a write `auto` (AGENTS.md rule 12).
 */
export function mayOf(input: {
  mutates: boolean
  shipped: May | undefined
  owner: May | undefined
  toolOff: boolean
}): May {
  if (input.toolOff) return 'never'
  if (input.owner !== undefined) return input.owner
  const shipped = input.shipped ?? defaultMay(input.mutates)
  return input.mutates && shipped === 'auto' ? 'ask' : shipped
}

/**
 * The actions the owner sets a `may` for: Silas's tools, and every write an automation may call
 * (`automatable`, #109), since the host asks `may` before an automation's write (#160).
 */
export const hasMay = (a: {
  contract: { tool: boolean; mutates: boolean; automatable?: boolean }
}): boolean => a.contract.tool || (a.contract.mutates && a.contract.automatable === true)

/** A change the master can't take: the message names the field. */
export class MasterSettingError extends Error {
  override name = 'MasterSettingError'
}

/**
 * A light a portal's window may not touch (ADR-0094): another portal's rule holds it, or a rule
 * that is none of the portal's own goals. Nothing was written.
 */
export class MasterScopeError extends Error {
  override name = 'MasterScopeError'
}

/** Who holds a light: a nudge's own list (`key` absent) or one of its goals. */
export interface LightHolder {
  portal: string
  nudge: string
  key?: string
}

/** Every holder of `light` in one portal's stored values: nudges' lists, then goals. */
function holdersIn(portal: string, values: MasterValues, light: string): LightHolder[] {
  return Object.entries(values.nudges).flatMap(([nudge, n]) => [
    ...(n.lock.lights.includes(light) ? [{ portal, nudge }] : []),
    ...Object.entries(n.goals)
      .filter(([, g]) => g.lights.includes(light))
      .map(([key]) => ({ portal, nudge, key })),
  ])
}

/** Whether a holder is one of `portal`'s own goals: its nudge is the portal's, and it is a goal. */
const ownGoal = (h: LightHolder, portal: string): boolean =>
  h.key !== undefined && h.portal === portal && h.nudge.startsWith(`${portal}.`)

/** A change from the hub or `cli masters set`. `null` takes an owner's value back out. */
export const MasterPatch = z.strictObject({
  wants: z.record(z.string(), z.union([z.number(), z.boolean(), z.string(), z.null()])).optional(),
  may: z.record(z.string(), z.enum(MAY_LEVELS).nullable()).optional(),
  nudges: z
    .record(
      z.string(),
      z.strictObject({
        on: z.boolean().optional(),
        share: z.number().min(0).max(1).nullable().optional(),
        // No path writes a whole list (ADR-0037 decision 6): `addLight` and `removeLight` change
        // one id against the list as it is in the write's transaction, for every writer. A
        // `removeLight` that leaves no light and no room switches the nudge off, whatever `on`
        // the same change says (decision 2: Delete of the last rule); an `addLight` to a nudge
        // that is off clears its room unless the change sets one (decision 1).
        lock: z
          .strictObject({
            on: z.boolean().optional(),
            room: RoomId.nullable().optional(),
            addLight: LightId.optional(),
            removeLight: LightId.optional(),
            // One bulb's come-back minutes (decision 9), for a light on this nudge's list only.
            setBack: z.strictObject({ light: LightId, minutes: BackMinutes }).optional(),
          })
          .optional(),
        saying: SayingRef.nullable().optional(),
        // The owner's goals of an `ownerGoals` nudge (ADR-0094), one key at a time: a new goal
        // needs its title, its time and a light; one left with no light, or `remove`d, is gone.
        // Lights go on and off one at a time, as `lock`'s do.
        goals: z
          .record(
            GoalKey,
            z.strictObject({
              title: GoalTitle.optional(),
              time: z.string().regex(HHMM).optional(),
              addLight: LightId.optional(),
              removeLight: LightId.optional(),
              setBack: z.strictObject({ light: LightId, minutes: BackMinutes }).optional(),
              remove: z.literal(true).optional(),
            }),
          )
          .optional(),
      }),
    )
    .optional(),
  memory: z.boolean().nullable().optional(),
})
export type MasterPatch = z.output<typeof MasterPatch>

/** One portal's master as the hub and `cli masters show` see it. */
export interface MasterView {
  id: string
  name: string
  /** The plugin's note that it can break without notice, shown wherever portals are listed. */
  experimental?: string
  wants: {
    field: string
    describe: string
    value: unknown
    kind: 'number' | 'switch' | 'time' | 'enum'
    options?: string[]
  }[]
  /** `label`: the action's own few words (#812), when its contract has them. */
  may: { action: string; may: May; mutates: boolean; label?: string }[]
  nudges: {
    name: string
    title: string
    on: boolean
    share: number | null
    /** The lock's switch, room and lights; only a nudge whose ladder has a lock step uses them. */
    lock: { on: boolean; room: string | null; lights: string[] }
    /** Whether its ladder has a lock step. */
    lockStep: boolean
  }[]
  memory: boolean
  catalog: readonly string[]
}

/**
 * The owner's values for every master, cached in memory and read again with `refresh()` (at each
 * message and before a held call runs), so a change made with `cli masters` reaches a running
 * core at its next message.
 */
export class MasterStore {
  readonly #db: Db | null
  #values = new Map<string, MasterValues>()

  constructor(db: Db | null) {
    this.#db = db
  }

  static async open(db: Db): Promise<MasterStore> {
    const store = new MasterStore(db)
    await store.refresh()
    return store
  }

  async refresh(): Promise<void> {
    if (this.#db === null) return
    const rows = await this.#db.orm
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(eq(settings.owner, OWNER))
    this.#values = new Map(rows.map((r) => [r.key, cleanValues(r.value)]))
  }

  values(id: string): MasterValues {
    return this.#values.get(id) ?? noValues()
  }

  /** `core`: core's own actions' contracts (CORE_ACTION_CONTRACTS), for their rows' words. */
  view(plugin: PluginDef, toolsOff: ReadonlySet<string>, core: CoreContracts): MasterView {
    const master = plugin.manifest.master ?? {}
    const values = this.values(plugin.manifest.id)
    const wants = wantsOf(master, values)
    const shape = (master.wants?.shape ?? {}) as Record<string, z.ZodType>
    return {
      id: plugin.manifest.id,
      name: plugin.manifest.name,
      ...(plugin.manifest.experimental === undefined
        ? {}
        : { experimental: plugin.manifest.experimental }),
      wants: Object.entries(shape).map(([field, schema]) => ({
        field,
        describe: describedAs(schema) ?? field,
        value: wants[field] ?? null,
        ...(wantKind(schema) ?? { kind: 'number' as const }),
      })),
      // Silas's tools, and what an automation may call (#109): the host reads `may` for both.
      // And core's actions it names (ADR-0037), writes whose Never the owner sets here.
      may: [
        ...plugin.actions.filter(hasMay).map(({ contract: c }) => ({
          action: c.name,
          ...(c.label === undefined ? {} : { label: c.label }),
          mutates: c.mutates,
          may: mayOf({
            mutates: c.mutates,
            shipped: master.may?.[c.name],
            owner: values.may[c.name],
            toolOff: toolsOff.has(c.name),
          }),
        })),
        // By their contracts' labels, and a read marked as one; the may stays coreActionMay's.
        ...coreActionsOf(plugin).map((name) => {
          const c = core.get(name)
          return {
            action: name,
            ...(c?.label === undefined ? {} : { label: c.label }),
            mutates: c?.mutates ?? true,
            may: coreActionMay(values.may[name]),
          }
        }),
      ],
      nudges: (master.nudges ?? []).map((n) => {
        const v = values.nudges[n.name] ?? nudgeOff()
        return {
          name: n.name,
          title: n.title,
          on: v.on,
          share: v.share,
          lock: v.lock,
          lockStep: !isCheckIn(n) && hasLockStep(n),
        }
      }),
      memory: memoryOn(master, values),
      catalog: master.knows?.catalog ?? [],
    }
  }

  /**
   * Checks a change against the plugin's master and actions, then saves it. The row is read,
   * changed and written in one transaction, so the change lands on the values as they are then
   * (never a copy read earlier), and a change that doesn't fit writes nothing (ADR-0037). A
   * function patch is computed from the values as read inside that transaction.
   */
  update(
    plugin: PluginDef,
    patch: MasterPatch | ((now: MasterValues) => MasterPatch),
    at = new Date(),
  ): Promise<MasterValues> {
    return Promise.resolve().then(() => this.#update(plugin, patch, at))
  }

  /**
   * Who holds a light now, read from every stored master (its portal on, off or gone): a nudge's
   * own list, or one of its goals (ADR-0094). Null when nothing holds it.
   */
  async holderOf(light: string): Promise<LightHolder | null> {
    if (this.#db === null) return null
    const rows = await this.#db.orm
      .select({ key: settings.key, value: settings.value })
      .from(settings)
      .where(eq(settings.owner, OWNER))
    return rows.flatMap((r) => holdersIn(r.key, cleanValues(r.value), light))[0] ?? null
  }

  /**
   * Takes one light off the list of the nudge that holds it, or off the goal that holds it
   * (ADR-0094), in whichever stored master that is (its portal on, off or gone: a bulb is never
   * stuck with a rule nothing can delete), in one transaction that finds and writes it (ADR-0037
   * decision 2). A nudge whose list and room are then both empty and that has no goal left is
   * switched off; a goal left with no light is removed. With `only`, every holder must be one of
   * that portal's goals, else a MasterScopeError and nothing written. Answers the holder, or null
   * when nothing holds the light (nothing written).
   */
  clearLight(light: string, at = new Date(), only?: string): Promise<LightHolder | null> {
    return Promise.resolve().then(() => this.#clearLight(light, at, only))
  }

  #clearLight(light: string, at: Date, only: string | undefined): LightHolder | null {
    const db = this.#db
    if (db === null) throw new Error('masters are not stored in this core')
    const done = db.orm.transaction(
      (tx) => {
        const rows = tx
          .select({ key: settings.key, value: settings.value })
          .from(settings)
          .where(eq(settings.owner, OWNER))
          .all()
          .map((r) => ({ key: r.key, values: cleanValues(r.value) }))
        const holders = rows.flatMap((r) => holdersIn(r.key, r.values, light))
        if (only !== undefined && holders.some((h) => !ownGoal(h, only))) {
          throw new MasterScopeError("that light's rule isn't one of this portal's goals")
        }
        // Every holder, though the store keeps one: a clash a hand edit left is cleared too.
        const written: [string, MasterValues][] = []
        for (const { key, values } of rows) {
          let next: MasterValues | null = null
          for (const [name, n] of Object.entries(values.nudges)) {
            if (!heldLights(n).includes(light)) continue
            const lights = n.lock.lights.filter((l) => l !== light)
            // Its come-back minutes go with it (decision 9); a goal left with no light goes.
            const goals: Record<string, OwnerGoal> = {}
            for (const [k, g] of Object.entries(n.goals)) {
              const kept = g.lights.filter((l) => l !== light)
              if (kept.length > 0)
                goals[k] = { ...g, lights: kept, backAfter: backAfterOf(kept, g.backAfter) }
            }
            const none =
              lights.length === 0 && n.lock.room === null && Object.keys(goals).length === 0
            const backAfter = backAfterOf(lights, n.lock.backAfter)
            next = next ?? { ...values, nudges: { ...values.nudges } }
            next.nudges[name] = {
              ...n,
              on: none ? false : n.on,
              lock: { ...n.lock, lights, backAfter },
              goals,
            }
          }
          if (next === null) continue
          tx.update(settings)
            .set({ value: next, updatedAt: at.toISOString() })
            .where(and(eq(settings.owner, OWNER), eq(settings.key, key)))
            .run()
          written.push([key, next])
        }
        const [found] = holders
        return found === undefined ? null : { found, written }
      },
      { behavior: 'immediate' },
    )
    if (done === null) return null
    for (const [key, next] of done.written) this.#values.set(key, next)
    return done.found
  }

  /**
   * Sets one bulb's come-back minutes (ADR-0037 decision 9) on the nudge or the goal (ADR-0094)
   * whose list holds it, in whichever stored master that is, in one transaction that finds and
   * writes it: that one entry and nothing else. With `only`, the holder must be one of that
   * portal's goals, else a MasterScopeError and nothing written. Answers the holder, or null when
   * nothing holds the light (nothing written).
   */
  setBack(
    light: string,
    minutes: number | null,
    at = new Date(),
    only?: string,
  ): Promise<LightHolder | null> {
    return Promise.resolve().then(() => this.#setBack(light, BackMinutes.parse(minutes), at, only))
  }

  #setBack(
    light: string,
    minutes: number | null,
    at: Date,
    only: string | undefined,
  ): LightHolder | null {
    const db = this.#db
    if (db === null) throw new Error('masters are not stored in this core')
    const done = db.orm.transaction(
      (tx) => {
        const rows = tx
          .select({ key: settings.key, value: settings.value })
          .from(settings)
          .where(eq(settings.owner, OWNER))
          .all()
        for (const row of rows) {
          const values = cleanValues(row.value)
          const [holder] = holdersIn(row.key, values, light)
          const n = holder === undefined ? undefined : values.nudges[holder.nudge]
          if (holder === undefined || n === undefined) continue
          if (only !== undefined && !ownGoal(holder, only)) {
            throw new MasterScopeError("that light's rule isn't one of this portal's goals")
          }
          const goal = holder.key === undefined ? undefined : goalOf(n, holder.key)
          const changed: NudgeValues =
            holder.key === undefined || goal === undefined
              ? { ...n, lock: { ...n.lock, backAfter: { ...n.lock.backAfter, [light]: minutes } } }
              : {
                  ...n,
                  goals: {
                    ...n.goals,
                    [holder.key]: { ...goal, backAfter: { ...goal.backAfter, [light]: minutes } },
                  },
                }
          const next: MasterValues = {
            ...values,
            nudges: { ...values.nudges, [holder.nudge]: changed },
          }
          tx.update(settings)
            .set({ value: next, updatedAt: at.toISOString() })
            .where(and(eq(settings.owner, OWNER), eq(settings.key, row.key)))
            .run()
          return { holder, next }
        }
        return null
      },
      { behavior: 'immediate' },
    )
    if (done === null) return null
    this.#values.set(done.holder.portal, done.next)
    return done.holder
  }

  #update(
    plugin: PluginDef,
    patch: MasterPatch | ((now: MasterValues) => MasterPatch),
    at: Date,
  ): MasterValues {
    const db = this.#db
    if (db === null) throw new Error('masters are not stored in this core')
    const master = plugin.manifest.master
    if (master === undefined) throw new MasterSettingError(`"${plugin.manifest.id}" has no master`)
    const id = plugin.manifest.id
    const next = db.orm.transaction(
      (tx) => {
        const [row] = tx
          .select({ value: settings.value })
          .from(settings)
          .where(and(eq(settings.owner, OWNER), eq(settings.key, id)))
          .all()
        const now = row === undefined ? noValues() : cleanValues(row.value)
        const change = typeof patch === 'function' ? MasterPatch.parse(patch(now)) : patch
        const changed = patched(plugin, master, now, change)
        // One light, one rule (ADR-0037 condition 11): checked here, inside the write's
        // transaction, against every other master's row as it is now, so two writes at once for
        // one light leave one rule and one refusal.
        const others = tx
          .select({ key: settings.key, value: settings.value })
          .from(settings)
          .where(eq(settings.owner, OWNER))
          .all()
          .filter((r) => r.key !== id)
          .map((r) => cleanValues(r.value))
        lightClash(now, changed, others)
        const updatedAt = at.toISOString()
        tx.insert(settings)
          .values({ owner: OWNER, key: id, value: changed, updatedAt })
          .onConflictDoUpdate({
            target: [settings.owner, settings.key],
            set: { value: changed, updatedAt },
          })
          .run()
        return changed
      },
      { behavior: 'immediate' },
    )
    this.#values.set(id, next)
    return next
  }
}

/** Core's own actions' contracts by name: what their rows read as (masters/core-actions.ts). */
export type CoreContracts = ReadonlyMap<
  string,
  { readonly label?: string; readonly mutates: boolean }
>

/**
 * Core's actions this portal names (ADR-0037): `nudges` has no master, so the owner's `may` for
 * them (Never stops them) lives in the master of the portal on PORTAL_CORE_ACTIONS that names them.
 */
export const coreActionsOf = (plugin: PluginDef): string[] =>
  (plugin.manifest.uses ?? []).filter((name) => mayNameCoreAction(name, plugin.manifest.id))

/**
 * The `may` of core's action a portal names (ADR-0037 decision 2): the owner's, else `auto`. They
 * ship at `auto` (they change only what the owner already chose, on the owner's click), which
 * no manifest can ship for a write; the owner's Never stops them.
 */
export const coreActionMay = (owner: May | undefined): May => owner ?? 'auto'

/** `values` with `patch` applied, or a MasterSettingError naming what doesn't fit. */
function patched(
  plugin: PluginDef,
  master: PortalMaster,
  values: MasterValues,
  patch: MasterPatch,
): MasterValues {
  const next = structuredClone(values)
  const shape = (master.wants?.shape ?? {}) as Record<string, z.ZodType>
  for (const [field, value] of Object.entries(patch.wants ?? {})) {
    // Own fields only: "constructor" or "toString" would find the object's own methods.
    const schema = Object.hasOwn(shape, field) ? shape[field] : undefined
    if (schema === undefined) throw new MasterSettingError(`"${field}" isn't one of its wants`)
    // `null` takes the owner's value back out, so it isn't checked against the want: a switch
    // want (`z.boolean().default(false)`) never takes null itself.
    if (value !== null && !schema.safeParse(value).success) {
      throw new MasterSettingError(`"${field}" doesn't take ${JSON.stringify(value)}`)
    }
    next.wants = without(next.wants, field)
    if (value !== null) next.wants[field] = value
  }
  const actions = new Set([
    ...plugin.actions.filter(hasMay).map((a) => a.contract.name),
    ...coreActionsOf(plugin),
  ])
  for (const [action, level] of Object.entries(patch.may ?? {})) {
    if (!actions.has(action))
      throw new MasterSettingError(
        `"${action}" isn't one of its tools or the writes an automation may call`,
      )
    next.may = without(next.may, action)
    if (level !== null) next.may[action] = level
  }
  const nudges = new Map((master.nudges ?? []).map((n) => [n.name, n]))
  for (const [name, change] of Object.entries(patch.nudges ?? {})) {
    const nudge = nudges.get(name)
    if (nudge === undefined) throw new MasterSettingError(`"${name}" isn't one of its nudges`)
    if (change.lock !== undefined && (isCheckIn(nudge) || !hasLockStep(nudge))) {
      throw new MasterSettingError(`"${name}" has no lock step`)
    }
    if (change.saying !== undefined && (isCheckIn(nudge) || !hasVoiceStep(nudge))) {
      throw new MasterSettingError(`"${name}" has no voice step`)
    }
    const owned = !isCheckIn(nudge) && nudge.ownerGoals === true
    if (change.goals !== undefined && !owned) {
      throw new MasterSettingError(`"${name}" holds no owner goals`)
    }
    // An owner-goals nudge holds lights by its goals only (ADR-0094): no room, no list of its own.
    if (owned && ((change.lock?.room ?? null) !== null || change.lock?.addLight !== undefined)) {
      throw new MasterSettingError(`"${name}" holds its lights by its goals`)
    }
    const was = next.nudges[name] ?? nudgeOff()
    const add = change.lock?.addLight
    // A room left on a nudge that is off as this write lands is a deleted rule's leftover: a
    // light added to it clears the room, so the room can't come back with the bulb's rule.
    const room =
      change.lock?.room !== undefined
        ? change.lock.room
        : add !== undefined && !was.on
          ? null
          : was.lock.room
    let lights = was.lock.lights
    if (add !== undefined && !lights.includes(add)) {
      if (lights.length >= MAX_LOCK_LIGHTS) {
        throw new MasterSettingError(`"${name}" has ${String(MAX_LOCK_LIGHTS)} lights already`)
      }
      lights = [...lights, add]
    }
    const remove = change.lock?.removeLight
    let on = change.on ?? was.on
    if (remove !== undefined && lights.includes(remove)) {
      lights = lights.filter((l) => l !== remove)
      // Taking off its last target switches the nudge off in the same write (decision 2).
      if (lights.length === 0 && room === null) on = false
    }
    // Each listed light keeps its minutes; a light just added gets the default, one taken off
    // loses its entry (decision 9).
    const backAfter = backAfterOf(lights, was.lock.backAfter)
    const back = change.lock?.setBack
    if (back !== undefined) {
      if (!lights.includes(back.light)) {
        throw new MasterSettingError(`"${name}" has no rule for that light`)
      }
      backAfter[back.light] = back.minutes
    }
    const goals = patchedGoals(name, was.goals, change.goals ?? {})
    // Taking off its last goal switches an owner-goals nudge off, as a list's last light does.
    const hadGoals = Object.keys(was.goals).length > 0
    if (owned && hadGoals && Object.keys(goals).length === 0 && change.on === undefined) on = false
    next.nudges[name] = {
      on,
      share: change.share === undefined ? was.share : change.share,
      lock: { on: change.lock?.on ?? was.lock.on, room, lights, backAfter },
      saying: change.saying === undefined ? was.saying : change.saying,
      goals,
    }
  }
  if (patch.memory !== undefined) next.memory = patch.memory
  return next
}

/**
 * A nudge's goals with `changes` applied, one key at a time (ADR-0094): `remove` takes a goal
 * out; a new goal needs its title and its time; lights go on and off one at a time, each keeping
 * its come-back minutes (a light just added gets the default); a goal left with no light is gone.
 */
function patchedGoals(
  name: string,
  was: Record<string, OwnerGoal>,
  changes: NonNullable<NonNullable<MasterPatch['nudges']>[string]['goals']>,
): Record<string, OwnerGoal> {
  const goals = new Map(Object.entries(was))
  for (const [key, c] of Object.entries(changes)) {
    if (c.remove === true) {
      goals.delete(key)
      continue
    }
    const old = goals.get(key)
    const incomplete = c.title === undefined || c.time === undefined || c.addLight === undefined
    if (old === undefined && incomplete) {
      throw new MasterSettingError('a new goal needs its title, its time and a light')
    }
    if (old === undefined && goals.size >= MAX_OWNER_GOALS) {
      throw new MasterSettingError(`"${name}" has ${String(MAX_OWNER_GOALS)} goals already`)
    }
    let lights = old?.lights ?? []
    if (c.addLight !== undefined && !lights.includes(c.addLight)) {
      if (lights.length >= MAX_LOCK_LIGHTS) {
        throw new MasterSettingError(`that goal has ${String(MAX_LOCK_LIGHTS)} lights already`)
      }
      lights = [...lights, c.addLight]
    }
    if (c.removeLight !== undefined) lights = lights.filter((l) => l !== c.removeLight)
    const backAfter = backAfterOf(lights, old?.backAfter)
    if (c.setBack !== undefined) {
      if (!lights.includes(c.setBack.light)) {
        throw new MasterSettingError('that goal has no rule for that light')
      }
      backAfter[c.setBack.light] = c.setBack.minutes
    }
    if (lights.length === 0) {
      goals.delete(key)
      continue
    }
    goals.set(key, {
      title: c.title ?? old?.title ?? '',
      time: c.time ?? old?.time ?? '',
      lights,
      backAfter,
    })
  }
  return Object.fromEntries(goals)
}

/**
 * Refuses a change that puts a light on a nudge's list, or on one of its goals' (ADR-0094), while
 * another holder, in this master or in `others` (every other master's values as they are in the
 * transaction), holds it. Only lights a holder gains are checked, so a write that adds none never
 * fails here (a clash a hand edit left in a row doesn't stop every later change).
 */
function lightClash(
  before: MasterValues,
  after: MasterValues,
  others: readonly MasterValues[],
): void {
  // Who holds each light: every other master's nudges and goals, and this master's after the change.
  const holders = new Map<string, number>()
  const count = (values: MasterValues): void => {
    for (const n of Object.values(values.nudges)) {
      for (const l of heldLights(n)) holders.set(l, (holders.get(l) ?? 0) + 1)
    }
  }
  for (const values of others) count(values)
  count(after)
  const gained = (had: readonly string[], now: readonly string[]): void => {
    for (const l of now) {
      if (!had.includes(l) && (holders.get(l) ?? 0) > 1) {
        throw new MasterSettingError('that light already has a rule')
      }
    }
  }
  for (const [name, n] of Object.entries(after.nudges)) {
    const was = before.nudges[name]
    gained(was?.lock.lights ?? [], n.lock.lights)
    for (const [key, g] of Object.entries(n.goals)) {
      gained((was === undefined ? undefined : goalOf(was, key))?.lights ?? [], g.lights)
    }
  }
}

/** A copy of a record without one key. */
const without = <T>(r: Record<string, T>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(r).filter(([k]) => k !== key))

const show = (v: unknown): string => (typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v))

/**
 * The first `n` UTF-16 units of `text` and an ellipsis, never ending on the first half of a
 * character that takes two (an emoji): a lone half isn't text the hub or the AI request can carry.
 */
function cutWithEllipsis(text: string, n: number): string {
  const head = text.slice(0, Math.max(n, 0))
  const last = head.charCodeAt(head.length - 1)
  return (last >= 0xd800 && last <= 0xdbff ? head.slice(0, -1) : head) + '…'
}

/**
 * One master's text for the system prompt, from its charter and the owner's values only: no
 * plugin text beyond its descriptions, nothing that depends on the time or the message. Wants
 * with no goal are left out, and of `may` only the `ask` tools are named. Empty when there is
 * nothing to say.
 */
export function renderMaster(input: {
  name: string
  master: PortalMaster
  values: MasterValues
  /** The portal's tools whose `may` is `ask`, as Claude names them, in prompt order. */
  asks: readonly string[]
}): string {
  const { master, values } = input
  const wants = wantsOf(master, values)
  const shape = (master.wants?.shape ?? {}) as Record<string, z.ZodType>
  const goals = Object.entries(shape).flatMap(([field, schema]) => {
    const v = wants[field]
    return v === null || v === false || v === undefined
      ? []
      : [`${describedAs(schema) ?? field}: ${show(v)}`]
  })
  const lines: string[] = []
  if (goals.length > 0) lines.push(`  The owner's goals: ${goals.join('; ')}`)
  if (input.asks.length > 0) {
    lines.push(
      `  Wait for the owner's OK unless they asked in this message: ${input.asks.join(', ')}`,
    )
  }
  const checkIns = (master.nudges ?? []).filter(
    (n) => isCheckIn(n) && values.nudges[n.name]?.on === true,
  )
  if (checkIns.length > 0) {
    lines.push(
      `  Evening check-ins (the wrap-up offers them): ${checkIns.map((n) => n.title).join('; ')}`,
    )
  }
  const catalog = master.knows?.catalog ?? []
  if (catalog.length > 0) lines.push(`  Knows: ${catalog.join('; ')}`)
  return lines.length === 0 ? '' : [`- ${input.name}`, ...lines].join('\n')
}

/**
 * Keeps texts within their limits: each at most `one`, and when there are more than `total`
 * allows, an equal share of `total`. A longer text is cut at a line end (or, one line, at the
 * limit) and the plugin's id logged, never the text.
 */
/** The texts already reported cut since core started: each is logged once, not every turn. */
const reported = new Set<string>()

export function fit(
  parts: readonly { id: string; text: string }[],
  limits: { one: number; total: number },
  log: Logger,
  what: string,
): string[] {
  const each = Math.min(limits.one, Math.floor(limits.total / Math.max(parts.length, 1)))
  return parts.map(({ id, text }) => {
    if (text.length <= each) return text
    const key = `${what}:${id}:${String(each)}`
    if (!reported.has(key)) {
      reported.add(key)
      log.warn({ plugin: id, limit: each }, `${what} cut to its limit`)
    }
    const head = text.slice(0, each)
    const end = head.lastIndexOf('\n')
    return end > 0 ? head.slice(0, end) : cutWithEllipsis(head, each - 1)
  })
}

/**
 * A hook's answer within its time limit (MASTER_HOOK_TIMEOUT_MS unless the caller gives one), or
 * null when it is late or fails. `signal` stops waiting early, as when core stops.
 */
export async function hook<T>(
  host: Pick<PluginHost, 'context'>,
  log: Logger,
  id: string,
  name: string,
  run: (ctx: ReturnType<PluginHost['context']>) => Promise<T> | T,
  opts: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T | null> {
  const limit = AbortSignal.timeout(opts.timeoutMs ?? MASTER_HOOK_TIMEOUT_MS)
  const signal = opts.signal === undefined ? limit : AbortSignal.any([limit, opts.signal])
  try {
    // As a call for the assistant: a hook that asks for AI is refused (#138).
    const ctx = host.context(id, signal, { action: `${id}.${name}`, via: 'assistant' })
    return await abortable(Promise.resolve(run(ctx)), signal)
  } catch (err) {
    // The plugin's id and the error's name only: what a hook reads is the owner's data.
    log.warn(
      { plugin: id, err: err instanceof Error ? err.name : 'unknown' },
      `master ${name} left out`,
    )
    return null
  }
}

/** A daily line as stored and shown: one line, at most MAX_DAILY_LINE_CHARS; '' for none. */
export function cleanLine(line: unknown, id: string, log: Logger): string {
  const text = typeof line === 'string' ? line.replace(/\s+/g, ' ').trim() : ''
  if (text.length <= MAX_DAILY_LINE_CHARS) return text
  log.warn({ plugin: id }, 'daily line cut to its limit')
  return cutWithEllipsis(text, MAX_DAILY_LINE_CHARS - 1)
}

/**
 * The daily summary's lines for a turn (#108), by portal id: today's, computed live, and the
 * past days' stored ones, newest first. Only lines whose class may go to AI are in it (#112).
 */
export interface DayLines {
  today: ReadonlyMap<string, string>
  past: ReadonlyMap<string, readonly { day: string; line: string }[]>
}

/**
 * The user turn's part for the portals a message touches: why one that is set up isn't working
 * now (#206), each one's daily line for `day` and its last days' lines (#108), and which of the
 * owner's goals are met so far. Changes during the day, so never in the system prompt. Null when
 * no portal has anything to say.
 */
export async function todayPart(
  deps: { host: Pick<PluginHost, 'context'>; log: Logger; masters: Pick<MasterStore, 'values'> },
  plugins: readonly PluginDef[],
  day: string,
  /** The portals' states (#206): a failing one's cause comes first. */
  statuses: ReadonlyMap<string, PortalStatus> = new Map(),
  /** The daily summary's lines (#108); without them, today's lines are asked for now. */
  lines?: DayLines,
  /** The portals a plan turn names (#995): each part whole, within `wholeLimits`. */
  whole = false,
): Promise<string | null> {
  const parts = await Promise.all(
    plugins.map(async (p) => {
      const id = p.manifest.id
      const status = statuses.get(id)
      const down = status?.state === 'failing' ? `Not working now: ${status.cause}` : ''
      const knows = p.knows
      if (knows === null || p.manifest.master === undefined) {
        return down === '' ? null : { id, text: `- ${p.manifest.name}: ${down}` }
      }
      const line =
        lines === undefined
          ? await hook(deps.host, deps.log, id, 'dailyLine', (ctx) => knows.dailyLine(day, ctx))
          : (lines.today.get(id) ?? null)
      const wants = wantsOf(p.manifest.master, deps.masters.values(id))
      const goals = Object.keys(wants).filter((k) => wants[k] !== null && wants[k] !== false)
      const met = knows.met
      const results =
        met === undefined
          ? []
          : await Promise.all(
              goals.map(
                async (g) =>
                  [
                    g,
                    await hook(deps.host, deps.log, id, 'met', (ctx) =>
                      met({ name: g, value: wants[g] }, day, ctx),
                    ),
                  ] as const,
              ),
            )
      const done = results.filter(([, m]) => m === true).map(([g]) => g)
      const open = results.filter(([, m]) => m === false).map(([g]) => g)
      let text = cleanLine(line, id, deps.log)
      if (done.length > 0) text += ` Goals met: ${done.join(', ')}.`
      if (open.length > 0) text += ` Not yet: ${open.join(', ')}.`
      text = [down, text.trim()].filter((t) => t !== '').join(' ')
      // The past days, newest first, one a line, so the limit cuts the oldest first.
      const past = (lines?.past.get(id) ?? []).map((d) => `  ${dayName(d.day)} ${d.day}: ${d.line}`)
      if (text === '' && past.length === 0) return null
      const first = `- ${p.manifest.name}: ${text === '' ? 'no line yet today.' : text}`
      return { id, text: [first, ...past].join('\n') }
    }),
  )
  const kept = parts.filter((x): x is { id: string; text: string } => x !== null)
  if (kept.length === 0) return null
  const limits = whole
    ? wholeLimits(TODAY_CHARS, kept.length)
    : { one: ONE_TODAY_CHARS, total: TODAY_CHARS }
  const fitted = fit(kept, limits, deps.log, 'today part')
  const withPast = [...(lines?.past.values() ?? [])].some((d) => d.length > 0)
  const head = withPast
    ? '[Today in these portals, then their last days:]'
    : '[Today in these portals:]'
  return `${head}\n${fitted.join('\n')}`
}
