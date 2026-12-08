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
import {
  ActionError,
  defineAction,
  implement,
  MAX_NAME_LENGTH,
  QUALIFIED_NAME,
  type ActionImpl,
  type PluginDef,
} from '@silas/sdk'
import { z } from 'zod'
import type { NudgeView } from '../http/routes/nudges.ts'
import type { Logger } from '../log.ts'
import { BackMinutes, LightId, MasterSettingError, type MasterStore } from '../masters/masters.ts'
import type { ActionSource } from '../plugins/host.ts'
import {
  allowLock as allowLockWrite,
  applyLightRule,
  LightRuleError,
  lockRefusal,
  type LockState,
} from './light-rule.ts'
import { findLockNudge, HHMM, timeProblem, type LockNudge } from './lock-rules.ts'

export const SET_TIME = 'nudges.setTime'
export const SWITCH_OFF = 'nudges.switchOff'
export const CLEAR_LIGHT = 'nudges.clearLight'
export const SET_LIGHT = 'nudges.setLight'
export const ALLOW_LOCK = 'nudges.allowLock'
export const SET_BACK = 'nudges.setBack'
export const LIST = 'nudges.list'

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
})

const list = defineAction({
  name: LIST,
  label: 'List the lock rules',
  description:
    "The lock rules (a lock nudge that holds a light or a room): each one's nudge, goal, time, next start and switch, nothing else.",
  input: z.strictObject({}),
  output: z.object({ rules: z.array(LockRule) }),
  mutates: false,
  tool: false,
  automatable: false,
})

const setTime = defineAction({
  name: SET_TIME,
  label: "Change a lock rule's time",
  description:
    "Moves the goal time a lock nudge starts at (its portal's time-of-day want) to another HH:MM.",
  input: z.strictObject({ nudge: NudgeName, time: z.string().regex(HHMM) }),
  output: z.object({ nudge: z.string(), time: z.string() }),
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
  input: z.strictObject({ nudge: NudgeName, time: z.string().regex(HHMM), light: LightId }),
  output: z.object({ nudge: z.string(), time: z.string(), light: z.string() }),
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

export class NudgeOwnerActions implements ActionSource {
  readonly actions: readonly ActionImpl[]

  constructor(deps: {
    /** The portals running now. */
    plugins: () => readonly PluginDef[]
    masters: Pick<MasterStore, 'update' | 'clearLight' | 'setBack'>
    /** The lights portal's lights now, each with what it can show, or null when it can't list them. */
    lights: () => Promise<readonly { id: string; kind: string }[] | null>
    /** The settings' lock action and why it can't run now (null when it can). */
    lock: LockState
    /** Every running portal's nudges with their next start, as GET /v1/nudges (`nudgeViews`). */
    nudges: () => Promise<readonly NudgeView[]>
    log: Logger
  }) {
    const log = deps.log.child({ component: 'nudges' })
    const lockNudge = (name: string): LockNudge => {
      const found = findLockNudge(deps.plugins(), name)
      if (typeof found === 'string') throw new ActionError('not_a_lock_nudge', found, 409)
      return found
    }
    this.actions = [
      implement(setTime, async ({ nudge, time }) => {
        const found = lockNudge(nudge)
        const problem = timeProblem(time, found)
        if (problem !== null) throw new ActionError('bad_time', problem, 422)
        // timeProblem refuses a nudge with no want, so `want` is set here.
        await deps.masters.update(found.plugin, { wants: { [found.want ?? '']: time } })
        log.info({ nudge }, "a lock rule's time changed")
        return { nudge, time }
      }),
      implement(switchOff, async ({ nudge }) => {
        const found = lockNudge(nudge)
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
      implement(clearLight, async ({ light }) => {
        const found = await deps.masters.clearLight(light)
        if (found === null) {
          log.info('a light with no rule: nothing cleared')
          return { light, cleared: false }
        }
        log.info({ nudge: found.nudge }, "a light's lock rule deleted")
        return { light, cleared: true }
      }),
      implement(setLight, async ({ nudge, time, light }) => {
        try {
          await applyLightRule(deps, { nudge, time, light })
        } catch (err) {
          if (err instanceof LightRuleError) {
            if (err.what === 'lock') throw new ActionError('lock_not_allowed', err.message, 409)
            if (err.what === 'time') throw new ActionError('bad_time', err.message, 422)
            if (err.what === 'nudge') throw new ActionError('not_a_lock_nudge', err.message, 409)
            throw new ActionError('bad_light', err.message, 409)
          }
          // The store's refusals (a light that has a rule, a full lock) are plain lines too.
          if (err instanceof MasterSettingError) {
            throw new ActionError('refused', err.message, 409)
          }
          throw err
        }
        log.info({ nudge }, "a light's lock rule set")
        return { nudge, time, light }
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
      implement(setBack, async ({ light, minutes }) => {
        const found = await deps.masters.setBack(light, minutes)
        if (found === null) throw new ActionError('no_rule', 'that light has no rule', 409)
        log.info({ nudge: found.nudge }, "a bulb's come-back time set")
        return { light, minutes }
      }),
      // A read: no log line, since a glance view asks it every few seconds.
      implement(list, async () => ({
        rules: (await deps.nudges())
          .filter((v) => v.lockStep && (v.lock.lights.length > 0 || v.lock.room !== null))
          .map((v) => ({
            name: v.name,
            goal: v.title,
            time: v.next?.time ?? null,
            nextStart: v.nextStart,
            on: v.on && v.lock.on,
          })),
      })),
    ]
  }

  action(name: string): ActionImpl | undefined {
    return this.actions.find((a) => a.contract.name === name)
  }
}
