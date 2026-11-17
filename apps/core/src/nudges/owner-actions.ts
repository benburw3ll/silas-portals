// The owner's two actions on lock rules from a portal's window (ADR-0037 decision 2): change the
// time a lock nudge starts at, or switch it off. Core's own, served beside the assistant's
// through the plugin host. The host refuses them to every caller but the `http` door with an
// allow-listed portal's scope or the admin token, before reading the input, and audits every
// call (plugins/host.ts); they are no tool and no automation's. Each acts on a running portal's
// nudge with a lock step only, and writes one value of its master in one transaction. Logs hold
// the nudge's name, never a room or a time.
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
import type { QuietHours } from '../alerts/delivery.ts'
import type { Logger } from '../log.ts'
import type { MasterStore } from '../masters/masters.ts'
import type { ActionSource } from '../plugins/host.ts'
import { findLockNudge, HHMM, timeProblem, type LockNudge } from './lock-rules.ts'

export const SET_TIME = 'nudges.setTime'
export const SWITCH_OFF = 'nudges.switchOff'

const NudgeName = z.string().regex(QUALIFIED_NAME).max(MAX_NAME_LENGTH)

const setTime = defineAction({
  name: SET_TIME,
  label: "Change a lock rule's time",
  description:
    "Moves the goal time a lock nudge starts at (its portal's time-of-day want) to another HH:MM, outside quiet hours.",
  input: z.strictObject({ nudge: NudgeName, time: z.string().regex(HHMM) }),
  output: z.object({ nudge: z.string(), time: z.string() }),
  mutates: true,
  tool: false,
  automatable: false,
})

const switchOff = defineAction({
  name: SWITCH_OFF,
  label: 'Switch a lock rule off',
  description: 'Switches a lock nudge off; its goal time and room stay as they were.',
  input: z.strictObject({ nudge: NudgeName }),
  output: z.object({ nudge: z.string(), on: z.literal(false) }),
  mutates: true,
  tool: false,
  automatable: false,
})

export class NudgeOwnerActions implements ActionSource {
  readonly actions: readonly ActionImpl[]

  constructor(deps: {
    /** The portals running now. */
    plugins: () => readonly PluginDef[]
    masters: Pick<MasterStore, 'update'>
    /** The owner's quiet hours for nudges now. */
    quietHours: () => Promise<QuietHours | null>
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
        const problem = timeProblem(time, found, await deps.quietHours())
        if (problem !== null) throw new ActionError('bad_time', problem, 422)
        // timeProblem refuses a nudge with no want, so `want` is set here.
        await deps.masters.update(found.plugin, { wants: { [found.want ?? '']: time } })
        log.info({ nudge }, "a lock rule's time changed")
        return { nudge, time }
      }),
      implement(switchOff, async ({ nudge }) => {
        const found = lockNudge(nudge)
        await deps.masters.update(found.plugin, { nudges: { [nudge]: { on: false } } })
        log.info({ nudge }, 'a lock rule switched off')
        return { nudge, on: false as const }
      }),
    ]
  }

  action(name: string): ActionImpl | undefined {
    return this.actions.find((a) => a.contract.name === name)
  }
}
