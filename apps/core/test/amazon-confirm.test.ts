// The Amazon cart's confirm is the one gate (#1019): an automation can't call it, a nudge's
// ladder can't name it, and a `may` proposal never makes it auto. Through core's own checks,
// with the real Amazon portal's contracts; no data, no network.
import { masterProblems, type PortalMaster } from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it } from 'vitest'
import amazon from '../../../plugins/amazon/server/index.ts'
import { refusedAction } from '../src/automations/checks.ts'
import { neverReason } from '../src/coach/trust.ts'
import { fit, MASTERS_CHARS, ONE_MASTER_CHARS, renderMaster } from '../src/masters/masters.ts'
import { toolName } from '../src/plugins/tools.ts'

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
    // And the nudges the portal ships (the price rise, #1039) only send a message.
    const shipped = amazon.manifest.master?.nudges ?? []
    expect(shipped.map((n) => n.name)).toEqual(['amazon.priceRose'])
    expect(
      shipped.flatMap((n) => ('ladder' in n ? n.ladder.map((s) => s.kind) : ['check-in'])),
    ).toEqual(['message'])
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

  it("is still in the master's text once ten portals' masters are cut to their share (#1040)", () => {
    const master = amazon.manifest.master
    if (master === undefined) throw new Error('amazon ships a master')
    // The longest it renders: the longest store as the goal, and every shipped ask listed.
    const asks = Object.entries(master.may ?? {})
      .filter(([, may]) => may === 'ask')
      .map(([name]) => toolName(name))
    const text = renderMaster({
      name: amazon.manifest.name,
      master,
      values: { wants: { store: 'amazon.com.au' }, may: {}, nudges: {}, memory: null },
      asks,
    })
    const parts = Array.from({ length: 10 }, (_, i) => ({ id: `p${String(i)}`, text }))
    const log = pino({ level: 'silent' })
    const [cut = ''] = fit(parts, { one: ONE_MASTER_CHARS, total: MASTERS_CHARS }, log, 'test')
    expect(cut).toContain(
      'only a proposal until the owner confirms; only their own Buy now press places an order',
    )
    expect(cut).toContain(toolName('amazon.basketConfirm'))
  })
})
