// The owner's six actions on lock rules from a portal's window (ADR-0037 decision 2): change the
// time a lock nudge starts at, delete its room rule, delete one light's rule (`clearLight`, which
// reaches a stored master whose portal is off too), set one light's rule (`setLight`, the
// checks and write a light proposal's approval runs, from one function), or let the lights
// portal's lock run without asking (`allowLock`, #673: Ask to Auto and nothing else, never over
// Never), or set one bulb's come-back minutes (`setBack`, #674, any stored master as
// `clearLight`). Core's own, served beside the assistant's
// through the plugin host. The host refuses them to every caller but the `http` door with an
// allow-listed portal's scope or the admin token, before reading the input, and audits every
// call (plugins/host.ts); they are no tool and no automation's. Each acts on a running portal's
// nudge with a lock step only, and writes one value of its master in one transaction. Logs hold
// the nudge's name, never a room, a light or a time. Beside them one read, `nudges.list` (#740):
// the lock rules' goals, times and next starts, which Red Light's own server code may call too
// (PORTAL_CODE_READS); a read that succeeds is not audited.
//
// Owner goals (ADR-0094): on a nudge that holds them, `setLight` and `setTime` take a goal's
// `key`, and `removeGoal` takes one away and ends its open run. Red Light, the lock rules' keeper,
// and the admin token reach every lock rule; any other paired portal (To-do) only its own nudges
// and the lights its own goals hold, or none: anything else is refused `not_allowed`, which the
// host audits. Logs hold nudge names and key lengths, never a title, a key or a light.
import {
  ActionError,
  defineAction,
  implement,
  MAX_NAME_LENGTH,
  ownerOf,
  QUALIFIED_NAME,
  type ActionImpl,
  type PluginContext,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import { ADMIN } from '../auth/scopes.ts'
import type { NudgeView } from '../http/routes/nudges.ts'
import type { Logger } from '../log.ts'
import {
  BackMinutes,
  GoalKey,
  GoalTitle,
  goalOf,
  LightId,
  MasterScopeError,
  MasterSettingError,
  nudgeOff,
  type MasterStore,
} from '../masters/masters.ts'
import { callerOf, type ActionSource } from '../plugins/host.ts'
import {
  allowLock as allowLockWrite,
  applyLightRule,
  goalProblem,
  LightRuleError,
  lockRefusal,
  type LockState,
} from './light-rule.ts'
import { findLockNudge, HHMM, timeProblem, type LockNudge } from './lock-rules.ts'
import type { LockPauseDoor } from './pause.ts'

export const SET_TIME = 'nudges.setTime'
export const SWITCH_OFF = 'nudges.switchOff'
export const CLEAR_LIGHT = 'nudges.clearLight'
export const SET_LIGHT = 'nudges.setLight'
export const ALLOW_LOCK = 'nudges.allowLock'
export const SET_BACK = 'nudges.setBack'
export const LIST = 'nudges.list'
export const REMOVE_GOAL = 'nudges.removeGoal'
export const PAUSE = 'nudges.pause'

/**
 * The portal that keeps the lock rules (ADR-0037): with the admin token, it reaches every lock rule
 * (ADR-0094 decision 8), and it alone files a `nudge` proposal from a portal.
 */
export const LOCK_RULES_PORTAL = 'red-light'

const NudgeName = z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH)

/**
 * One lock rule as `nudges.list` answers it (#740): its nudge, its goal's title, its time of day
 * ("HH:MM", null with none set), its next start as an instant (null with no time or switched
 * off) and whether it is on (the nudge and its lock). Nothing else: no text, no ladder, no ids.
 */
const LockRule = z.strictObject({
  name: z.string(),
  goal: z.string(),
  time: z.string().nullable(),
  nextStart: z.iso.datetime().nullable(),
  on: z.boolean(),
  // ADR-0094: an owner goal's key (null for a nudge's own rule), and the lights the rule holds
  // with their come-back minutes.
  key: z.string().nullable(),
  lights: z.array(z.string()),
  backAfter: z.record(z.string(), z.int().nullable()),
})

/** Whether a lock could run now, and why not: the readiness GET /v1/nudges gives (#673). */
const LockReady = z.strictObject({
  ready: z.boolean(),
  why: z.enum(['ask', 'never', 'missing']).nullable(),
})

/** The pause of the lock rules (ADR-0097): since when, or null while they apply. */
const Paused = z.strictObject({ since: z.iso.datetime() })

const list = defineAction({
  name: LIST,
  label: 'List the lock rules',
  description:
    "The lock rules (a lock nudge that holds a light or a room, or an owner goal): each one's nudge, goal, time, next start, switch, key and lights, whether a lock can run now, and whether the rules are paused; nothing else.",
  input: z.strictObject({}),
  output: z.object({
    rules: z.array(LockRule),
    lock: LockReady.nullable(),
    paused: Paused.nullable(),
  }),
  mutates: false,
  tool: false,
  automatable: false,
})

const setTime = defineAction({
  name: SET_TIME,
  label: "Change a lock rule's time",
  description:
    "Moves the goal time a lock nudge starts at (its portal's time-of-day want) to another HH:MM.",
  input: z.strictObject({
    nudge: NudgeName,
    time: z.string().regex(HHMM),
    // ADR-0094: one owner goal's time, and its new title with it.
    key: GoalKey.optional(),
    title: GoalTitle.optional(),
  }),
  output: z.object({ nudge: z.string(), time: z.string(), key: z.string().optional() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const switchOff = defineAction({
  name: SWITCH_OFF,
  label: "Delete a lock rule's room",
  description:
    "Delete for a room rule: clears a lock nudge's room, and switches the nudge off unless it still drives a light; its goal time stays.",
  input: z.strictObject({ nudge: NudgeName }),
  output: z.object({ nudge: z.string(), on: z.boolean() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const clearLight = defineAction({
  name: CLEAR_LIGHT,
  label: "Delete a light's lock rule",
  description:
    'Takes one light off the lock nudge that holds it, in any stored master; the nudge switches off when it has no light and no room left.',
  input: z.strictObject({ light: LightId }),
  output: z.object({ light: z.string(), cleared: z.boolean() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const setLight = defineAction({
  name: SET_LIGHT,
  label: "Set a light's lock rule",
  description:
    'Makes one colour light turn red when a lock nudge fires: sets the goal time, switches the nudge and its lock on, and adds the light, after checking each value again.',
  input: z.strictObject({
    nudge: NudgeName,
    time: z.string().regex(HHMM),
    light: LightId,
    // ADR-0094: the owner goal the light is for; a new goal needs its title.
    key: GoalKey.optional(),
    title: GoalTitle.optional(),
  }),
  output: z.object({
    nudge: z.string(),
    time: z.string(),
    light: z.string(),
    key: z.string().optional(),
  }),
  mutates: true,
  tool: false,
  automatable: false,
})

const allowLock = defineAction({
  name: ALLOW_LOCK,
  label: "Let the lights portal's lock run",
  description:
    "Moves the lights portal's lock action from Ask to Auto, so a rule can hold a bulb red; nothing else. Refused when the owner set it to Never.",
  input: z.strictObject({}),
  output: z.object({ allowed: z.literal(true) }),
  mutates: true,
  tool: false,
  automatable: false,
})

const setBack = defineAction({
  name: SET_BACK,
  label: "Set when a bulb's rule turns it red again",
  description:
    'Sets the minutes (0 to 120, or null for never) before a bulb held red by its rule turns red again after it is switched off or changed; the one entry for that bulb, and nothing else.',
  input: z.strictObject({ light: LightId, minutes: BackMinutes }),
  output: z.object({ light: z.string(), minutes: z.int().nullable() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const removeGoal = defineAction({
  name: REMOVE_GOAL,
  label: "Delete an owner goal's rule",
  description:
    "Takes one owner goal off the lock nudge that holds it (ADR-0094), with its lights' rules; its open run ends and lets its lights go. The nudge switches off with no goal left.",
  input: z.strictObject({ nudge: NudgeName, key: GoalKey }),
  output: z.object({ nudge: z.string(), key: z.string(), removed: z.boolean() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const pause = defineAction({
  name: PAUSE,
  label: 'Pause or resume the lock rules',
  description:
    'Pauses every lock rule (ADR-0097): no light turns red until it is resumed, and each light held red goes back at once. Resuming clears the pause, and each rule applies again from its next deadline. It changes no rule, time or bulb.',
  input: z.strictObject({ paused: z.boolean() }),
  output: z.object({
    paused: z.boolean(),
    since: z.iso.datetime().nullable(),
    released: z.int().min(0),
  }),
  mutates: true,
  tool: false,
  automatable: false,
})

/** These actions' contracts: their labels and `mutates` name their rows in the master (#1492). */
export const NUDGE_OWNER_CONTRACTS = [
  list,
  setTime,
  switchOff,
  clearLight,
  setLight,
  allowLock,
  setBack,
  removeGoal,
  pause,
]

/** The refusal for a rule outside the calling portal's own (ADR-0094 decision 8). */
const notOwn = (what: string): ActionError =>
  new ActionError('not_allowed', `${what} isn't one of this portal's own rules`, 409)

/**
 * Whose lock rules a call may touch (ADR-0094 decision 8): null (every portal's) for the admin
 * token and Red Light, the paired portal's id for any other, whose window reaches only its own
 * nudges and the lights its own goals hold. A call no caller made reaches nothing: the host
 * refused it already, and this refuses again in case one reaches the action another way.
 */
function scopeOf(ctx: PluginContext, name: string): string | null {
  const caller = callerOf(ctx)
  if (caller === undefined) {
    throw new ActionError(
      'not_allowed',
      `"${name}" is the owner's, from a portal's own window.`,
      409,
    )
  }
  return caller.id === ADMIN || caller.id === LOCK_RULES_PORTAL ? null : caller.id
}

export class NudgeOwnerActions implements ActionSource {
  readonly actions: readonly ActionImpl[]

  constructor(deps: {
    /** The portals running now. */
    plugins: () => readonly PluginDef[]
    masters: Pick<MasterStore, 'update' | 'clearLight' | 'setBack' | 'holderOf'>
    /** The lights portal's lights now, each with what it can show, or null when it can't list them. */
    lights: () => Promise<readonly { id: string; kind: string }[] | null>
    /** The settings' lock action and why it can't run now (null when it can). */
    lock: LockState
    /**
     * Every running portal's nudges with their next start, as GET /v1/nudges gives a portal
     * (`nudgeViews` with `goals`: one view per owner goal).
     */
    nudges: () => Promise<readonly NudgeView[]>
    /** The nudge engine, read at call time: a removed goal's open run ends at once (ADR-0094). */
    engine?: () => { endGoal: (name: string, key: string) => Promise<boolean> } | undefined
    /** The pause of the lock rules (ADR-0097): read for the list, set by `nudges.pause`. */
    pause: LockPauseDoor
    log: Logger
  }) {
    const log = deps.log.child({ component: 'nudges' })
    const lockNudge = (name: string): LockNudge => {
      const found = findLockNudge(deps.plugins(), name)
      if (typeof found === 'string') throw new ActionError('not_a_lock_nudge', found, 409)
      return found
    }
    /** The nudge, after the caller's scope: a portal other than Red Light names only its own. */
    const ownNudge = (scope: string | null, name: string): LockNudge => {
      if (scope !== null && ownerOf(name) !== scope) throw notOwn(`"${name}"`)
      return lockNudge(name)
    }
    /** A key's length for the log, never the key (an item's id). */
    const keyed = (key: string | undefined) => (key === undefined ? {} : { keyLength: key.length })
    this.actions = [
      implement(setTime, async ({ nudge, time, key, title }, ctx) => {
        const found = ownNudge(scopeOf(ctx, SET_TIME), nudge)
        const misfit = goalProblem(found, { key, title })
        if (misfit !== null) throw new ActionError('bad_goal', misfit, 409)
        if (key !== undefined) {
          // One owner goal's time, and its title with it (a renamed item): never a new goal.
          const named = title === undefined ? {} : { title }
          try {
            await deps.masters.update(found.plugin, (now) => {
              if (goalOf(now.nudges[nudge] ?? nudgeOff(), key) === undefined) {
                throw new MasterSettingError('that goal has no rule')
              }
              return { nudges: { [nudge]: { goals: { [key]: { ...named, time } } } } }
            })
          } catch (err) {
            if (err instanceof MasterSettingError)
              throw new ActionError('no_rule', err.message, 409)
            throw err
          }
          log.info({ nudge, ...keyed(key) }, "an owner goal's time changed")
          return { nudge, time, key }
        }
        const problem = timeProblem(time, found)
        if (problem !== null) throw new ActionError('bad_time', problem, 422)
        // timeProblem refuses a nudge with no want, so `want` is set here.
        await deps.masters.update(found.plugin, { wants: { [found.want ?? '']: time } })
        log.info({ nudge }, "a lock rule's time changed")
        return { nudge, time }
      }),
      implement(switchOff, async ({ nudge }, ctx) => {
        const found = ownNudge(scopeOf(ctx, SWITCH_OFF), nudge)
        // A nudge that holds the owner's goals has no room, and is switched by its goals.
        const misfit = goalProblem(found, {})
        if (misfit !== null) throw new ActionError('bad_goal', misfit, 409)
        // Computed from the values inside the write's transaction: off only with no light left.
        const after = await deps.masters.update(found.plugin, (now) => ({
          nudges: {
            [nudge]: {
              lock: { room: null },
              ...((now.nudges[nudge]?.lock.lights.length ?? 0) === 0 ? { on: false } : {}),
            },
          },
        }))
        const on = after.nudges[nudge]?.on ?? false
        log.info({ nudge, on }, "a lock rule's room deleted")
        return { nudge, on }
      }),
      implement(clearLight, async ({ light }, ctx) => {
        const scope = scopeOf(ctx, CLEAR_LIGHT)
        let found
        try {
          found = await deps.masters.clearLight(light, undefined, scope ?? undefined)
        } catch (err) {
          if (err instanceof MasterScopeError) throw notOwn('that light')
          throw err
        }
        if (found === null) {
          log.info('a light with no rule: nothing cleared')
          return { light, cleared: false }
        }
        log.info({ nudge: found.nudge, ...keyed(found.key) }, "a light's lock rule deleted")
        return { light, cleared: true }
      }),
      implement(setLight, async ({ nudge, time, light, key, title }, ctx) => {
        const scope = scopeOf(ctx, SET_LIGHT)
        if (scope !== null) {
          if (ownerOf(nudge) !== scope) throw notOwn(`"${nudge}"`)
          // A light another portal's rule holds, or a rule that is none of its own goals, is
          // never its to move; one of its own goals' lights the store refuses as it does today.
          const holder = await deps.masters.holderOf(light)
          const own = holder?.key !== undefined && ownerOf(holder.nudge) === scope
          if (holder !== null && !own) throw notOwn('that light')
        }
        const goal = {
          ...(key === undefined ? {} : { key }),
          ...(title === undefined ? {} : { title }),
        }
        try {
          await applyLightRule(deps, { nudge, time, light, ...goal })
        } catch (err) {
          if (err instanceof LightRuleError) {
            if (err.what === 'lock') throw new ActionError('lock_not_allowed', err.message, 409)
            if (err.what === 'time') throw new ActionError('bad_time', err.message, 422)
            if (err.what === 'nudge') throw new ActionError('not_a_lock_nudge', err.message, 409)
            if (err.what === 'goal') throw new ActionError('bad_goal', err.message, 409)
            throw new ActionError('bad_light', err.message, 409)
          }
          // The store's refusals (a light that has a rule, a full lock, a new goal with no
          // title) are plain lines too.
          if (err instanceof MasterSettingError) {
            throw new ActionError('refused', err.message, 409)
          }
          throw err
        }
        log.info({ nudge, ...keyed(key) }, "a light's lock rule set")
        return key === undefined ? { nudge, time, light } : { nudge, time, light, key }
      }),
      implement(allowLock, async () => {
        const { action, why } = await deps.lock()
        if (why === null) return { allowed: true as const }
        const refused = lockRefusal(why)
        if (refused !== null) throw new ActionError('lock_not_allowed', refused, 409)
        try {
          await allowLockWrite(deps, action)
        } catch (err) {
          if (err instanceof LightRuleError || err instanceof MasterSettingError) {
            throw new ActionError('lock_not_allowed', err.message, 409)
          }
          throw err
        }
        log.info("the lights portal's lock allowed")
        return { allowed: true as const }
      }),
      implement(setBack, async ({ light, minutes }, ctx) => {
        const scope = scopeOf(ctx, SET_BACK)
        let found
        try {
          found = await deps.masters.setBack(light, minutes, undefined, scope ?? undefined)
        } catch (err) {
          if (err instanceof MasterScopeError) throw notOwn('that light')
          throw err
        }
        if (found === null) throw new ActionError('no_rule', 'that light has no rule', 409)
        log.info({ nudge: found.nudge, ...keyed(found.key) }, "a bulb's come-back time set")
        return { light, minutes }
      }),
      implement(removeGoal, async ({ nudge, key }, ctx) => {
        const found = ownNudge(scopeOf(ctx, REMOVE_GOAL), nudge)
        if (found.nudge.ownerGoals !== true) {
          throw new ActionError('bad_goal', `"${nudge}" holds no goals`, 409)
        }
        // Read inside the write's transaction: a goal already gone writes nothing.
        const seen = { removed: false }
        await deps.masters.update(found.plugin, (now) => {
          seen.removed = goalOf(now.nudges[nudge] ?? nudgeOff(), key) !== undefined
          return seen.removed ? { nudges: { [nudge]: { goals: { [key]: { remove: true } } } } } : {}
        })
        // Its open run ends now and lets its lights go; the next tick would end it too.
        const ended = (await deps.engine?.()?.endGoal(nudge, key)) ?? false
        log.info({ nudge, ...keyed(key), removed: seen.removed, ended }, 'an owner goal removed')
        return { nudge, key, removed: seen.removed }
      }),
      // A read: no log line, since a glance view asks it every few seconds.
      implement(list, async (_input, ctx) => {
        const scope = scopeOf(ctx, LIST)
        const rules = (await deps.nudges())
          .filter((v) => v.lockStep && (v.lock.lights.length > 0 || v.lock.room !== null))
          .filter((v) => scope === null || v.portal === scope)
          .map((v) => ({
            name: v.name,
            goal: v.title,
            time: v.next?.time ?? null,
            nextStart: v.nextStart,
            on: v.on && v.lock.on,
            key: v.key,
            lights: v.lock.lights,
            backAfter: v.lock.backAfter,
          }))
        // The readiness GET /v1/nudges gives, for a portal whose token can't read that view.
        const lock = await deps.lock().then(
          ({ why }) => ({ ready: why === null, why }),
          () => null,
        )
        // The pause is the whole home's (ADR-0097): every portal that lists its rules reads it.
        const { paused, since } = await deps.pause.get()
        return { rules, lock, paused: paused && since !== null ? { since } : null }
      }),
      // The whole home's switch, so only the lock rules' keeper and the admin token reach it.
      implement(pause, async ({ paused }, ctx) => {
        if (scopeOf(ctx, PAUSE) !== null) throw notOwn('the pause')
        return await deps.pause.set(paused)
      }),
    ]
  }

  action(name: string): ActionImpl | undefined {
    return this.actions.find((a) => a.contract.name === name)
  }
}
