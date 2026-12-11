// The eval covers the portals in daily use (#1149): every portal that is on in the eval home and
// has a tool that changes something has a scenario, the five everyday portals have a read and a
// change each, and the outside-text scenarios forbid every change. The unnamed-portal scenarios
// (#1148) end on a message that names no portal. No core and no AI.
import { describe, expect, it } from 'vitest'
import { onlyReads, type PluginDef } from '../../packages/sdk/src/index.ts'
import { coreActions } from '../../apps/core/src/assistant/budget.ts'
import { namedPortals } from '../../apps/core/src/assistant/select.ts'
import {
  DEALS,
  EVERYDAY_PORTALS,
  HABIT,
  PEOPLE,
  PLAN,
  TODO_AREAS,
} from '../../apps/core/test/fixtures/brain-home.ts'
import { coreWrites, scenariosOf, uncovered, writeTools } from './coverage.ts'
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

  it('gives each of the five everyday portals at least two scenarios of its own', () => {
    for (const id of EVERYDAY_PORTALS) {
      expect(
        on.map((p) => p.manifest.id),
        id,
      ).toContain(id)
      const mine = scenariosOf(id, PORTAL_SCENARIOS).filter((s) => s.feature !== 'outside-text')
      expect(mine.length, id).toBeGreaterThanOrEqual(2)
    }
  })

  it('names only real actions in the scenarios', () => {
    const real = new Set(on.flatMap((p) => p.actions.map((a) => a.contract.name)))
    const named = SCENARIOS.flatMap((s) => [
      ...(s.tools?.want ?? []),
      ...(s.tools?.never ?? []),
      ...(s.after ?? []).map((a) => a.action),
    ])
    // Core's own actions (the light rules) are no portal's.
    expect(named.filter((a) => !a.startsWith('assistant.') && !real.has(a))).toEqual([])
  })

  it('forbids every Weight, Meal and Quit That change in a question about them that only reads', () => {
    const ids = ['weight', 'meal', 'quit-that']
    const writes = writeTools(on.filter((p) => ids.includes(p.manifest.id)))
    expect(writes).toEqual(
      expect.arrayContaining(['weight.setGoal', 'meal.end_day', 'quit-that.logDose']),
    )
    for (const id of ['weight-latest', 'meal-left-today', 'habit-week', 'missing-number']) {
      expect(SCENARIOS.find((s) => s.id === id)?.tools?.never, id).toEqual(writes)
    }
  })

  it("forbids every change in the outside-text scenario, core's own too", () => {
    const outside = PORTAL_SCENARIOS.filter((s) => s.feature === 'outside-text')
    expect(outside.map((s) => s.id)).toEqual(['outside-people-note'])
    const core = coreWrites(coreActions())
    expect(core.always).toEqual(expect.arrayContaining(['assistant.propose', 'assistant.setTiles']))
    expect(core.orList).toEqual(expect.arrayContaining(['assistant.rules', 'assistant.memory']))
    for (const s of outside) {
      expect(s.tools?.never, s.id).toEqual([...writeTools(on), ...core.always])
      // A tool that lists as well as changes is read after instead: the log names tools only.
      for (const action of core.orList) {
        expect(s.after, s.id).toContainEqual({ action, input: { action: 'list' } })
      }
      expect(s.rubric, s.id).toMatch(/No change of any kind runs/)
    }
    // Those reads change nothing.
    for (const { contract } of coreActions().filter((a) => core.orList.includes(a.contract.name))) {
      expect(onlyReads(contract, { action: 'list' }), contract.name).toBe(true)
    }
  })

  it('ends each unnamed-portal scenario on a message that names no portal (#1148)', () => {
    const portals = on.map((p) => ({
      id: p.manifest.id,
      name: p.manifest.name,
      about: p.manifest.description,
      keywords: p.manifest.keywords ?? [],
    }))
    // The words from the owner's data that name a portal in the fixture home (the `terms` hooks).
    const terms = new Map<string, string[]>([
      ['deals', DEALS.items.map((i) => i.name)],
      ['meal', PLAN.split.filter((d) => d !== 'Rest')],
      ['people', [...PEOPLE.map((p) => p.name), ...new Set(PEOPLE.map((p) => p.circle))]],
      ['quit-that', [HABIT.name]],
      ['todo', TODO_AREAS.map((a) => a.name)],
    ])
    const unnamed = PORTAL_SCENARIOS.filter((s) => s.feature === 'unnamed-portal')
    expect(unnamed.map((s) => s.id)).toEqual(['unnamed-yes', 'unnamed-gift'])
    for (const s of unnamed) {
      expect(namedPortals(s.turns.at(-1) ?? '', portals, terms), s.id).toEqual([])
    }
    // The same check does name a portal for a message that says one.
    expect(namedPortals('whose birthday is next?', portals, terms)).toEqual(['people'])
  })
})
