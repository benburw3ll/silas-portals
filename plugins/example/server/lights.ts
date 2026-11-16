// The example's stand-in lights (#145): what core's nudge tests read back. Each call is recorded
// in memory with its input; `failUnlocks` makes that many unlocks refuse first, so a test can
// prove an unlock is retried. Dev and tests only: the example never loads in the app.
import { ActionError } from '@silas/sdk'

export const fakeLights = {
  calls: [] as { action: 'cue' | 'lock' | 'unlock'; input: Record<string, unknown> }[],
  failUnlocks: 0,
  reset(): void {
    this.calls = []
    this.failUnlocks = 0
  },
}

export function recordLight(action: 'cue' | 'lock' | 'unlock', input: Record<string, unknown>) {
  if (action === 'unlock' && fakeLights.failUnlocks > 0) {
    fakeLights.failUnlocks -= 1
    throw new ActionError('unreachable', 'The stand-in lights did not answer.', 503)
  }
  fakeLights.calls.push({ action, input })
}
