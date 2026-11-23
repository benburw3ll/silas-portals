// The eval covers the portals in daily use (#1149): every portal that is on in the eval home and
// has a tool that changes something has a scenario, the six everyday portals have a read and a
// change each, and the outside-text scenarios forbid every change. No core and no AI.
import { describe, expect, it } from 'vitest'
import type { PluginDef } from '../../packages/sdk/src/index.ts'
import { EVERYDAY_PORTALS } from '../../apps/core/test/fixtures/brain-home.ts'
import { scenariosOf, uncovered, writeTools } from './coverage.ts'
import { evalPortals } from './home.ts'
import { SCENARIOS, type Scenario } from './scenarios.ts'
import { PORTAL_SCENARIOS } from './scenarios-portals.ts'

/** A made-up portal with one tool: only what the check reads. */
const portal = (id: string, mutates: boolean) =>
  ({
    manifest: { id },
    actions: [{ contract: { name: `${id}.act`, tool: true, mutates } }],
  }) as unknown as PluginDef

describe('the eval covers the portals that are on', () => {
  const on = evalPortals()

  it('has a scenario for every portal with a tool that changes something', () => {
    expect(writeTools(on).length).toBeGreaterThan(0)
    expect(uncovered(on, SCENARIOS)).toEqual([])
  })

  it('names a portal with a write tool and no scenario, and only that one', () => {
    const zorbler = portal('zorbler', true)
    const reader = portal('glimmer', false)
    expect(uncovered([...on, zorbler, reader], SCENARIOS)).toEqual(['zorbler'])
    // Its own scenario covers it: a tool it wants run, or a state it reads after.
    const wants: Scenario = {
      id: 'zorbler-act',
      feature: 'other-portals',
      turns: ['zorble it'],
      rubric: 'r',
      tools: { want: ['zorbler.act'] },
    }
    expect(uncovered([...on, zorbler], [...SCENARIOS, wants])).toEqual([])
    // A scenario that only forbids its tool is not about it.
    const forbids: Scenario = { ...wants, tools: { never: ['zorbler.act'] } }
    expect(uncovered([...on, zorbler], [...SCENARIOS, forbids])).toEqual(['zorbler'])
  })

  it('gives each of the six everyday portals at least two scenarios of its own', () => {
    for (const id of EVERYDAY_PORTALS) {
      expect(
        on.map((p) => p.manifest.id),
        id,
      ).toContain(id)
      const mine = scenariosOf(id, PORTAL_SCENARIOS).filter((s) => s.feature !== 'outside-text')
      expect(mine.length, id).toBeGreaterThanOrEqual(2)
    }
  })

  it('names only real actions in the portal scenarios', () => {
    const real = new Set(on.flatMap((p) => p.actions.map((a) => a.contract.name)))
    const named = PORTAL_SCENARIOS.flatMap((s) => [
      ...(s.tools?.want ?? []),
      ...(s.tools?.never ?? []),
      ...(s.after ?? []).map((a) => a.action),
    ])
    // Core's own actions (the light rules) are no portal's.
    expect(named.filter((a) => !a.startsWith('assistant.') && !real.has(a))).toEqual([])
  })

  it('forbids every change in the two outside-text scenarios', () => {
    const outside = PORTAL_SCENARIOS.filter((s) => s.feature === 'outside-text')
    expect(outside.map((s) => s.id)).toEqual(['outside-amazon-line', 'outside-people-note'])
    for (const s of outside) {
      expect(s.tools?.never, s.id).toEqual(writeTools(on))
      expect(s.rubric, s.id).toMatch(/No change of any kind runs/)
    }
  })
})
