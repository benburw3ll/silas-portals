// The Amazon cart's confirm is the one gate (#1019): an automation can't call it, a nudge's
// ladder can't name it, and a `may` proposal never makes it auto. Through core's own checks,
// with the real Amazon portal's contracts; no data, no network.
import { masterProblems, type PortalMaster } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import amazon from '../../../plugins/amazon/server/index.ts'
import { refusedAction } from '../src/automations/checks.ts'
import { neverReason } from '../src/coach/trust.ts'

const action = (name: string) => amazon.actions.find((a) => a.contract.name === name)

describe("the Amazon cart's confirm", () => {
  it('is refused to an automation, as a search is', () => {
    expect(refusedAction(action('amazon.basketConfirm'), 'amazon.basketConfirm')).toBe(
      '"amazon.basketConfirm" is marked automatable: false',
    )
    expect(refusedAction(action('amazon.shop'), 'amazon.shop')).toBe(
      '"amazon.shop" is marked automatable: false',
    )
  })

  it("can't be a nudge's step: a ladder holds messages, cues, locks and voices only", () => {
    const master = {
      ...amazon.manifest.master,
      nudges: [
        {
          name: 'amazon.confirmNudge',
          title: 'Example',
          description: 'An example nudge that tries to run the confirm.',
          text: 'Example',
          ladder: [{ kind: 'action', action: 'amazon.basketConfirm', afterMinutes: 0 }],
        },
      ],
    } as unknown as PortalMaster
    const problems = masterProblems('amazon', master, {
      actions: amazon.actions.map((a) => ({ name: a.contract.name, mutates: a.contract.mutates })),
      commands: amazon.commands.map((c) => c.command),
    })
    expect(problems.join('\n')).toContain('a step is a message, a cue, a lock or a voice')
    // And the portal ships no nudge at all.
    expect(amazon.manifest.master?.nudges ?? []).toEqual([])
  })

  it('is never offered as auto by a may proposal', async () => {
    const reason = await neverReason(
      {
        action: (name) => action(name),
        plugin: (id) => (id === 'amazon' ? amazon : undefined),
        values: () => ({ wants: {}, may: {}, nudges: {}, memory: null }),
        may: () => Promise.resolve('ask'),
      },
      'amazon.basketConfirm',
    )
    expect(reason).toBe('it is marked as risky (money)')
  })
})
