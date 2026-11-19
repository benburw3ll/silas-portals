// A bulb's lock rule made (ADR-0037 decision 1, condition 7): the one function both the owner's
// `nudges.setLight` (a click in Red Light's body) and the approval of a `nudge` proposal with a
// light run, so the two can't differ. It checks every value again as things are now (the nudge is
// a running portal's, with a lock step and a time want; the time can fire; the light is still the
// lights portal's and shows colour), then makes ONE write of the portal master's values: the
// goal's want, the nudge's `on`, its `lock.on` and the one light (the store refuses a light that
// has a rule and clears a leftover room on a nudge that was off). Anything off, and it throws a
// plain reason, writing nothing.
import type { QuietHours } from '../alerts/delivery.ts'
import type { MasterStore } from '../masters/masters.ts'
import type { PluginDef } from '@silas/sdk'
import { findLockNudge, timeProblem, type LockNudge } from './lock-rules.ts'

/** A refusal with a plain reason; `what` says which check refused it. */
export class LightRuleError extends Error {
  readonly what: 'nudge' | 'time' | 'light'
  constructor(what: 'nudge' | 'time' | 'light', message: string) {
    super(message)
    this.name = 'LightRuleError'
    this.what = what
  }
}

export interface LightRuleDeps {
  /** The portals running now. */
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update'>
  /** The owner's quiet hours for nudges now. */
  quietHours: () => Promise<QuietHours | null>
  /** The lights portal's lights now, each with what it can show, or null when it can't list them. */
  lights: () => Promise<readonly { id: string; kind: string }[] | null>
}

/**
 * The checks alone (#671): what the write needs (the lock nudge and the light as the lights portal
 * lists it), or a `LightRuleError`. It writes nothing; Silas's `assistant.lightRule` runs it before
 * filing a proposal, and `applyLightRule` before its write.
 */
export async function checkLightRule<L extends { id: string; kind: string }>(
  deps: {
    plugins: LightRuleDeps['plugins']
    quietHours: LightRuleDeps['quietHours']
    lights: () => Promise<readonly L[] | null>
  },
  rule: { nudge: string; time: string; light: string },
): Promise<{ found: LockNudge; light: L }> {
  const found = findLockNudge(deps.plugins(), rule.nudge)
  if (typeof found === 'string') throw new LightRuleError('nudge', found)
  const late = timeProblem(rule.time, found, await deps.quietHours())
  if (late !== null) throw new LightRuleError('time', late)
  const lights = await deps.lights()
  if (lights === null)
    throw new LightRuleError('light', "the lights portal couldn't list its lights")
  const light = lights.find((l) => l.id === rule.light)
  if (light === undefined)
    throw new LightRuleError('light', "the light is no longer one of the lights portal's")
  if (light.kind !== 'color') throw new LightRuleError('light', "the light can't show a colour")
  return { found, light }
}

/** Sets `light`'s rule on `nudge` at `time`, after every check, in one write. */
export async function applyLightRule(
  deps: LightRuleDeps,
  rule: { nudge: string; time: string; light: string },
): Promise<void> {
  const { found } = await checkLightRule(deps, rule)
  // `want` is set: timeProblem refuses a nudge without one.
  await deps.masters.update(found.plugin, {
    wants: { [found.want ?? '']: rule.time },
    nudges: { [rule.nudge]: { on: true, lock: { on: true, addLight: rule.light } } },
  })
}
