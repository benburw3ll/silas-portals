// Silas's tools stay bounded (ADR-0057 decision 5, #1147): the shipped plugins' every-portal tool
// list fits ALL_TOOLS_CHARS, and the same check fails once a portal pushes it past. So does what
// such a turn loads in full now that it defers the rest (#1148). `toolLoad()` is checked against
// the definitions `claudeTools()` sends. Synthetic portals only.
import { defineAction, defineManifest, definePlugin, implement, type ActionImpl } from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { rulesAction } from '../src/assistant/actions.ts'
import {
  ALL_TOOLS_CHARS,
  everyPortalLoad,
  formatToolLoad,
  loadedAtMost,
  loadedOverBudget,
  overBudget,
  toolLoad,
} from '../src/assistant/budget.ts'
import { claudeTools, toolGroups } from '../src/assistant/prompt.ts'
import { MAX_PORTALS } from '../src/assistant/select.ts'
import { defaultSettings } from '../src/assistant/settings.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'

const TODAY = '2026-11-03'

const notRun = (): never => {
  throw new Error('not run')
}

/** A synthetic portal's action, "zorbulon.<name>". */
const zorb = (
  name: string,
  more: { input?: z.ZodObject; mutates?: boolean; tool?: boolean; description?: string } = {},
): ActionImpl =>
  implement(
    defineAction({
      name: `zorbulon.${name}`,
      label: `Zorbulon ${name}`,
      description: more.description ?? `What the zorbulon's ${name} is, read fresh each time.`,
      input: more.input ?? z.object({}),
      output: z.unknown(),
      mutates: more.mutates ?? false,
      tool: more.tool ?? true,
    }),
    notRun,
  )

/** A synthetic portal with these actions. */
const zorbulon = (actions: readonly ActionImpl[]) =>
  definePlugin({
    manifest: defineManifest({
      id: 'zorbulon',
      name: 'Zorbulon',
      version: '0.1.0',
      description: 'A made-up glowing gadget.',
      apiVersion: 1,
    }),
    actions,
  })

/** The characters of the sent definitions with these names, as the request's JSON carries them. */
const sentChars = (sent: readonly { name: string }[], names: readonly string[]): number =>
  sent
    .filter((t) => names.includes(t.name))
    .reduce((n, t) => {
      const { name, description, input_schema } = t as {
        name: string
        description?: string
        input_schema: unknown
      }
      return n + JSON.stringify({ name, description, input_schema }).length
    }, 0)

describe('toolLoad (#1147)', () => {
  it('counts each group’s tools and characters from the definitions claudeTools() sends', () => {
    const level = z.number().int().min(0).max(9).describe('How bright, from 0 to 9.')
    const plugin = zorbulon([
      zorb('status'),
      zorb('glow', { input: z.object({ level }), mutates: true }),
      // Not a tool, and a tool the owner switched off: neither is sent, so neither counts.
      zorb('widget', { tool: false }),
      zorb('dim', { mutates: true }),
    ])
    const actions = [...plugin.actions, implement(rulesAction, notRun)]
    const action = (name: string) => actions.find((a) => a.contract.name === name)
    const groups = toolGroups({
      plugins: [plugin],
      actions,
      settings: { ...defaultSettings(TODAY), tools: { 'zorbulon.dim': false } },
    })
    const sent = claudeTools(groups, action)
    const load = toolLoad(groups, action)

    expect(load.portals).toEqual([
      {
        key: 'zorbulon',
        name: 'Zorbulon',
        tools: 2,
        chars: sentChars(sent, ['zorbulon_status', 'zorbulon_glow']),
      },
    ])
    expect(load.core).toMatchObject({
      key: 'assistant',
      tools: 1,
      chars: sentChars(sent, ['assistant_rules']),
    })
    expect(load.tools).toBe(sent.length)
    expect(load.chars).toBe(
      sentChars(
        sent,
        sent.map((t) => t.name),
      ),
    )
    expect(load.chars).toBeGreaterThan(0)
  })
})

describe('the every-portal tool list (ADR-0057)', () => {
  it('fits ALL_TOOLS_CHARS for the shipped plugins, in a plain turn and a plan turn', () => {
    const load = everyPortalLoad(PLUGINS)
    expect(load.portals.map((p) => p.key)).toEqual(PLUGINS.map((p) => p.manifest.id))
    expect(load.core?.tools).toBeGreaterThan(0)
    expect(overBudget(load)).toBeNull()
    expect(overBudget(everyPortalLoad(PLUGINS, { plan: true }))).toBeNull()
  })

  it('fails once a portal pushes the list past ALL_TOOLS_CHARS', () => {
    const room = ALL_TOOLS_CHARS - everyPortalLoad(PLUGINS).chars
    const words = 'The zorbulon glows. '
    const big = zorbulon([
      zorb('lore', { description: words.repeat(Math.ceil((room + 1) / words.length)) }),
    ])
    const load = everyPortalLoad([...PLUGINS, big])
    expect(load.chars).toBeGreaterThan(ALL_TOOLS_CHARS)
    expect(overBudget(load)).toMatch(/past ALL_TOOLS_CHARS \(122,000, ADR-0057\)/)
  })
})

describe('what an every-portal turn loads in full (ADR-0057, #1148)', () => {
  it('fits ALL_TOOLS_CHARS for the shipped plugins: core’s own tools and the largest portals’', () => {
    const load = everyPortalLoad(PLUGINS)
    const most = loadedAtMost(load)
    const largest = [...load.portals].sort((a, b) => b.chars - a.chars).slice(0, MAX_PORTALS)
    expect(most).toEqual({
      tools: (load.core?.tools ?? 0) + largest.reduce((n, p) => n + p.tools, 0),
      chars: (load.core?.chars ?? 0) + largest.reduce((n, p) => n + p.chars, 0),
    })
    // The rest go deferred, so this is less than the whole list.
    expect(most.chars).toBeLessThan(load.chars)
    expect(loadedOverBudget(load)).toBeNull()
    expect(loadedOverBudget(everyPortalLoad(PLUGINS, { plan: true }))).toBeNull()
  })

  it('fails once the loaded part alone passes ALL_TOOLS_CHARS', () => {
    const words = 'The zorbulon glows. '
    const big = zorbulon([
      zorb('lore', { description: words.repeat(Math.ceil(ALL_TOOLS_CHARS / words.length)) }),
    ])
    const load = everyPortalLoad([...PLUGINS, big])
    expect(loadedAtMost(load).chars).toBeGreaterThan(ALL_TOOLS_CHARS)
    expect(loadedOverBudget(load)).toMatch(
      /loads in full .+ past ALL_TOOLS_CHARS \(122,000, ADR-0057\)/,
    )
  })
})

describe('cli assistant tools', () => {
  it('prints one line per portal and core’s own, largest first, then the total', () => {
    const lines = formatToolLoad({
      portals: [
        { key: 'zorbulon', name: 'Zorbulon', tools: 1, chars: 300 },
        { key: 'glimmer', name: 'Glimmer', tools: 3, chars: 2_400 },
      ],
      core: { key: 'assistant', name: 'Assistant rules', tools: 2, chars: 900 },
      tools: 6,
      chars: 3_600,
    })
    expect(lines).toEqual([
      'glimmer     3 tools  2,400 characters',
      "core's own  2 tools    900 characters",
      'zorbulon    1 tool     300 characters',
      'total       6 tools  3,600 characters  (3% of ALL_TOOLS_CHARS, 122,000)',
    ])
  })
})
