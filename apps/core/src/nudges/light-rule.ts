// A bulb's lock rule made (ADR-0037 decision 1, condition 7): the one function both the owner's
// `nudges.setLight` (a click in Red Light's body) and the approval of a `nudge` proposal with a
// light run, so the two can't differ. It checks every value again as things are now (the nudge is
// a running portal's, with a lock step and a time want; the time can fire; the light is still the
// lights portal's and shows colour; the lights portal's lock can run or is only asking first),
// then makes ONE write of the portal master's values: the goal's want, the nudge's `on`, its
// `lock.on` and the one light (the store refuses a light that has a rule and clears a leftover
// room on a nudge that was off). Setting a rule is also the owner's OK for the lock (decision 6,
// #673): a lock action at Ask is first moved to Auto in the lights portal's master. Anything off,
// and it throws a plain reason, writing nothing. On a nudge that holds the owner's goals (ADR-0094)
// the rule is one goal's, by its key: the write makes the goal or adds the light to it, and sets
// its time (and its title when given) instead of a want.
import { ownerOf, type PluginDef } from '@silas/sdk'
import type { MasterStore } from '../masters/masters.ts'
import { findLockNudge, HHMM, timeProblem, type LockNudge } from './lock-rules.ts'
import type { LockWhy } from './settings.ts'

/** A refusal with a plain reason; `what` says which check refused it. */
export class LightRuleError extends Error {
  readonly what: 'nudge' | 'time' | 'light' | 'lock' | 'goal'
  constructor(what: 'nudge' | 'time' | 'light' | 'lock' | 'goal', message: string) {
    super(message)
    this.name = 'LightRuleError'
    this.what = what
  }
}

/** The plain lines for a lock that a rule can't make run (#673). */
export const LOCK_NEVER =
  "the lights portal's lock is set to Never on its page, so a rule can't hold a bulb red"
export const LOCK_MISSING = "the lights portal can't lock a light right now"
export const LOCK_RISKY =
  "the lights portal marks its lock as risky: make it Auto on the lights portal's page in the hub"

/** A light's rule as a click or a proposal gives it; `key` and `title` only for an owner goal. */
export interface LightRule {
  nudge: string
  time: string
  light: string
  key?: string
  title?: string
}

/**
 * Why `rule`'s key doesn't fit its nudge (ADR-0094), or null: a nudge that holds the owner's goals
 * takes its rules by a goal's key, set on the item in its own portal; any other takes no key.
 */
export function goalProblem(
  found: LockNudge,
  rule: { key?: string | undefined; title?: string | undefined },
): string | null {
  const { nudge, plugin } = found
  if (nudge.ownerGoals === true) {
    return rule.key === undefined
      ? `"${nudge.name}" holds the owner's goals: set it on the item in ${plugin.manifest.name}`
      : null
  }
  if (rule.key !== undefined || rule.title !== undefined) {
    return `"${nudge.name}" holds no goals: its rule takes no key or title`
  }
  return null
}

/** The settings' lock action and why it can't run now (null when it can), read as things are now. */
export type LockState = () => Promise<{ action: string; why: LockWhy | null }>

export interface LightRuleDeps {
  /** The portals running now. */
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update'>
  /** The lights portal's lights now, each with what it can show, or null when it can't list them. */
  lights: () => Promise<readonly { id: string; kind: string }[] | null>
  lock: LockState
}

/** The refusal for a lock that can't be allowed by a click: Never, or no lock to run. */
export function lockRefusal(why: LockWhy | null): string | null {
  return why === 'never' ? LOCK_NEVER : why === 'missing' ? LOCK_MISSING : null
}

/**
 * Moves the lock action from Ask to Auto in its own portal's master (#673), and nothing else: one
 * `may` value, through `masters.update`, which takes only an action of that portal's own. The
 * owner's value is read again inside the write's transaction, so a Never set since the check is
 * never overridden (the write throws and changes nothing). Throws a `LightRuleError('lock')` for a
 * portal that isn't running.
 */
export async function allowLock(
  deps: Pick<LightRuleDeps, 'plugins' | 'masters'>,
  action: string,
): Promise<void> {
  const portal = deps.plugins().find((p) => p.manifest.id === ownerOf(action))
  const contract = portal?.actions.find((a) => a.contract.name === action)?.contract
  if (portal === undefined || contract === undefined) {
    throw new LightRuleError('lock', LOCK_MISSING)
  }
  // A write its portal marks risky is never raised by a click here (as `mayKind` refuses it).
  if (contract.risk !== undefined) throw new LightRuleError('lock', LOCK_RISKY)
  await deps.masters.update(portal, (now) => {
    if (now.may[action] === 'never') throw new LightRuleError('lock', LOCK_NEVER)
    return { may: { [action]: 'auto' } }
  })
}

/**
 * The checks alone (#671): what the write needs (the lock nudge, the light as the lights portal
 * lists it, and the lock's state), or a `LightRuleError`. It writes nothing; Silas's
 * `assistant.lightRule` runs it before filing a proposal, and `applyLightRule` before its write.
 */
export async function checkLightRule<L extends { id: string; kind: string }>(
  deps: {
    plugins: LightRuleDeps['plugins']
    lights: () => Promise<readonly L[] | null>
    lock: LockState
  },
  rule: LightRule,
): Promise<{ found: LockNudge; light: L; lock: { action: string; why: LockWhy | null } }> {
  const found = findLockNudge(deps.plugins(), rule.nudge)
  if (typeof found === 'string') throw new LightRuleError('nudge', found)
  const misfit = goalProblem(found, rule)
  if (misfit !== null) throw new LightRuleError('goal', misfit)
  // A goal's time is its own (any HH:MM); any other rule's is its nudge's want.
  const late =
    found.nudge.ownerGoals === true
      ? HHMM.test(rule.time)
        ? null
        : 'the time must be "HH:MM"'
      : timeProblem(rule.time, found)
  if (late !== null) throw new LightRuleError('time', late)
  const lights = await deps.lights()
  if (lights === null)
    throw new LightRuleError('light', "the lights portal couldn't list its lights")
  const light = lights.find((l) => l.id === rule.light)
  if (light === undefined)
    throw new LightRuleError('light', "the light is no longer one of the lights portal's")
  if (light.kind !== 'color') throw new LightRuleError('light', "the light can't show a colour")
  const lock = await deps.lock()
  const refused = lockRefusal(lock.why)
  if (refused !== null) throw new LightRuleError('lock', refused)
  return { found, light, lock }
}

/**
 * Sets `light`'s rule on `nudge` at `time`, after every check: when the lock action asks first,
 * one write moves it to Auto (the owner's click is the OK, ADR-0037 decision 6), then one write
 * sets the rule. If the rule's write then fails, the lock stays allowed: the owner's click either
 * way, and `nudges.allowLock` is the same one step.
 */
export async function applyLightRule(deps: LightRuleDeps, rule: LightRule): Promise<void> {
  const { found, lock } = await checkLightRule(deps, rule)
  if (lock.why === 'ask') await allowLock(deps, lock.action)
  if (rule.key !== undefined) {
    // One goal's rule (ADR-0094): the store makes the goal (a new one needs its title) or adds the
    // light, and refuses a light another rule holds, in the one write.
    const title = rule.title === undefined ? {} : { title: rule.title }
    const goal = { ...title, time: rule.time, addLight: rule.light }
    await deps.masters.update(found.plugin, {
      nudges: { [rule.nudge]: { on: true, lock: { on: true }, goals: { [rule.key]: goal } } },
    })
    return
  }
  // `want` is set: timeProblem refuses a nudge without one.
  await deps.masters.update(found.plugin, {
    wants: { [found.want ?? '']: rule.time },
    nudges: { [rule.nudge]: { on: true, lock: { on: true, addLight: rule.light } } },
  })
}
