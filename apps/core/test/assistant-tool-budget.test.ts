// Silas's tools stay bounded where it counts (ADR-0058, ADR-0060, #1147): what one turn loads in
// full fits ALL_TOOLS_CHARS, and the same check fails once the loaded part alone passes it. The
// whole catalogue has no ceiling and a portal no tool cap (ADR-0060). `toolLoad()` is checked
// against the definitions `claudeTools()` sends. Synthetic portals only.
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
  loadedPart,
  PORTAL_LOADED_TOOLS,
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

describe('what an every-portal turn loads in full (ADR-0058, #1148)', () => {
  it('fits ALL_TOOLS_CHARS for the shipped plugins: core’s own tools and the largest portals’', () => {
    const load = everyPortalLoad(PLUGINS)
    const most = loadedAtMost(load)
    // What each loads in full: a big portal's everyday part only (ADR-0085).
    const largest = load.portals
      .map(loadedPart)
      .sort((a, b) => b.chars - a.chars)
      .slice(0, MAX_PORTALS)
    expect(most).toEqual({
      tools: (load.core?.tools ?? 0) + largest.reduce((n, p) => n + p.tools, 0),
      chars: (load.core?.chars ?? 0) + largest.reduce((n, p) => n + p.chars, 0),
    })
    // The rest go deferred, so this is less than the whole list.
    expect(most.chars).toBeLessThan(load.chars)
    expect(loadedOverBudget(load)).toBeNull()
    expect(loadedOverBudget(everyPortalLoad(PLUGINS, { plan: true }))).toBeNull()
  })

  it('the largest list any turn can load in full stays under ALL_TOOLS_CHARS, with a made-up portal of 200 tools among the largest', () => {
    // 200 tools, each larger than To-do's average (about 800 characters), none marked: a turn
    // that loads it loads its first PORTAL_LOADED_TOOLS (ADR-0085).
    const words = 'The zorbulon dial reads a number. '
    const big = zorbulon(
      Array.from({ length: 200 }, (_, i) =>
        zorb(`dial${String(i)}`, { description: words.repeat(30) }),
      ),
    )
    const load = everyPortalLoad([...PLUGINS, big])
    const zorb200 = load.portals.find((p) => p.key === 'zorbulon')
    expect(zorb200?.tools).toBe(200)
    expect(zorb200?.inFull?.tools).toBe(PORTAL_LOADED_TOOLS)
    // No portal loads more than the limit in full; the largest turn is core's own tools and
    // MAX_PORTALS portals at the limit, the made-up one among them.
    expect(load.portals.every((p) => loadedPart(p).tools <= PORTAL_LOADED_TOOLS)).toBe(true)
    const largest = [...load.portals]
      .sort((a, b) => loadedPart(b).chars - loadedPart(a).chars)
      .slice(0, MAX_PORTALS)
    expect(largest.map((p) => p.key)).toContain('zorbulon')
    const most = loadedAtMost(load)
    expect(most.tools).toBeLessThanOrEqual(
      (load.core?.tools ?? 0) + MAX_PORTALS * PORTAL_LOADED_TOOLS,
    )
    expect(most.chars).toBe(
      (load.core?.chars ?? 0) + largest.reduce((n, p) => n + loadedPart(p).chars, 0),
    )
    expect(most.chars).toBeLessThan(ALL_TOOLS_CHARS)
    expect(loadedOverBudget(load)).toBeNull()
  })

  it('fails once the loaded part alone passes ALL_TOOLS_CHARS', () => {
    const words = 'The zorbulon glows. '
    const big = zorbulon([
      zorb('lore', { description: words.repeat(Math.ceil(ALL_TOOLS_CHARS / words.length)) }),
    ])
    const load = everyPortalLoad([...PLUGINS, big])
    expect(loadedAtMost(load).chars).toBeGreaterThan(ALL_TOOLS_CHARS)
    expect(loadedOverBudget(load)).toMatch(
      /loads in full .+ past ALL_TOOLS_CHARS \(122,000, ADR-0058\)/,
    )
  })
})

describe('To-do’s everyday tools (ADR-0085, #1176)', () => {
  it('marks exactly its 20 everyday tools, and cli assistant tools shows what a To-do turn loads in full', () => {
    const todo = PLUGINS.find((p) => p.manifest.id === 'todo')
    const marked = (todo?.actions ?? [])
      .filter((a) => a.contract.everyday === true)
      .map((a) => a.contract.name.replace('todo.', ''))
    expect(marked).toEqual([
      'board',
      'next',
      'days',
      'areas',
      'shopping',
      'add',
      'addMany',
      'update',
      'done',
      'reopen',
      'plan',
      'settle',
      'skip',
      'remove',
      'shopAdd',
      'shopBought',
      // A Daily item ticked by telling Silas (#1473); `resume` stopped being everyday for it.
      'dailyTick',
      'start',
      'stop',
      'pause',
    ])
    const load = everyPortalLoad(PLUGINS)
    const line = load.portals.find((p) => p.key === 'todo')
    expect(line?.tools).toBeGreaterThan(PORTAL_LOADED_TOOLS)
    expect(line?.inFull?.tools).toBe(PORTAL_LOADED_TOOLS)
    expect(line?.inFull?.chars).toBeLessThan(line?.chars ?? 0)
    const printed = formatToolLoad(load).find((l) => l.startsWith('todo '))
    expect(printed).toMatch(
      new RegExp(
        `^todo +${String(line?.tools)} tools +[\\d,]+ characters  \\(20 tools, ${(line?.inFull?.chars ?? 0).toLocaleString('en-US')} characters in full\\)$`,
      ),
    )
  })
})

describe('cli assistant tools', () => {
  it('prints one line per portal and core’s own, largest first, the total, then the largest turn', () => {
    const lines = formatToolLoad({
      portals: [
        { key: 'zorbulon', name: 'Zorbulon', tools: 1, chars: 300 },
        { key: 'glimmer', name: 'Glimmer', tools: 3, chars: 2_400 },
        { key: 'quix', name: 'Quix', tools: 1, chars: 100 },
        { key: 'fizz', name: 'Fizz', tools: 1, chars: 1_000 },
        { key: 'wob', name: 'Wob', tools: 1, chars: 500 },
      ],
      core: { key: 'assistant', name: 'Core', tools: 2, chars: 900 },
      tools: 9,
      chars: 5_200,
    })
    // The total has no percent: only what one turn loads in full is bounded (ADR-0060). With
    // MAX_PORTALS at 4, the smallest portal (quix) is left out of the largest turn.
    expect(MAX_PORTALS).toBe(4)
    expect(lines).toEqual([
      'glimmer     3 tools  2,400 characters',
      'fizz        1 tool   1,000 characters',
      "core's own  2 tools    900 characters",
      'wob         1 tool     500 characters',
      'zorbulon    1 tool     300 characters',
      'quix        1 tool     100 characters',
      'total       9 tools  5,200 characters',
      "in full     8 tools  5,100 characters  (4% of ALL_TOOLS_CHARS, 122,000): the largest turn, core's own and the 4 largest portals",
    ])
  })
})
