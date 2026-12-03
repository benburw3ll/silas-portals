// What Silas's tools weigh (ADR-0058, ADR-0060): each portal's tool count and the characters of
// the exact definitions `claudeTools()` sends, so the numbers measure the tool list instead of a
// hand count. The budget test (test/assistant-tool-budget.test.ts) holds what one turn loads in
// full (`loadedAtMost`) under ALL_TOOLS_CHARS, and `cli assistant tools` prints it all. A portal
// may have any number of tools and the catalogue any size (ADR-0060). Nothing here calls AI or
// runs a tool.
import type Anthropic from '@anthropic-ai/sdk'
import type { ActionImpl, PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import type { ConfirmService } from '../confirm/service.ts'
import type { MemoryStore } from '../memory/store.ts'
import { AssistantActions } from './actions.ts'
import type { AutomationChanges } from './automation-change.ts'
import {
  ASSISTANT_PLUGIN,
  claudeTools,
  PLAN_EDIT_ACTION,
  toolGroups,
  type ToolGroup,
} from './prompt.ts'
import { MAX_PORTALS } from './select.ts'
import { defaultSettings } from './settings.ts'
import type { AssistantStore } from './store.ts'

/**
 * The most characters of tool definitions one turn may load in full (ADR-0058, ADR-0060): core's
 * own tools and the portals the turn loads, never the whole catalogue, which has no ceiling. The
 * figure came from the every-portal list on 2026-11-22 (101,638 characters with core's own tools,
 * measured with `everyPortalLoad()`), plus 20%, rounded up to the next thousand. Raising it is a
 * decision: it changes in an ADR first, with the measurement that justifies it.
 */
export const ALL_TOOLS_CHARS = 122_000

/** One group's share of a tool list: a portal's, or core's own. */
export interface GroupLoad {
  /** The plugin's id, or "assistant" for core's own. */
  key: string
  name: string
  /** How many tools of it the list sends. */
  tools: number
  /** The characters of those tools' definitions (`toolChars`). */
  chars: number
}

export interface ToolLoad {
  /** Each portal's, in the groups' order; one that sends no tools counts 0. */
  portals: GroupLoad[]
  /** Core's own tools; null when the groups have none. */
  core: GroupLoad | null
  /** The whole list `claudeTools()` sends for these groups. */
  tools: number
  chars: number
}

/**
 * The characters one tool takes on the wire: its name, description and input schema as the
 * request's JSON carries them, without the `strict` flag. Strict mode goes to the first tools
 * that fit (prompt.ts `claudeTools`; none since #1387), and a strict tool can list more fields
 * as required than its plain form does (tools.ts `orderSafe`), so it can weigh a few characters
 * more where it is strict.
 */
export const toolChars = (tool: Anthropic.Tool): number =>
  JSON.stringify({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }).length

/**
 * What these groups' tools weigh, from the exact definitions `claudeTools()` sends for them: per
 * portal, for core's own, and in all.
 */
export function toolLoad(
  groups: readonly ToolGroup[],
  action: (name: string) => ActionImpl | undefined,
): ToolLoad {
  const owner = new Map(groups.flatMap((g) => g.tools.map((t) => [t.tool, g.key] as const)))
  const loads = new Map(
    groups.map((g): [string, GroupLoad] => [
      g.key,
      { key: g.key, name: g.name, tools: 0, chars: 0 },
    ]),
  )
  const sent = claudeTools(groups, action)
  let chars = 0
  for (const tool of sent) {
    const n = toolChars(tool)
    chars += n
    const load = loads.get(owner.get(tool.name) ?? '')
    if (load === undefined) continue
    load.tools++
    load.chars += n
  }
  const all = [...loads.values()]
  return {
    portals: all.filter((l) => l.key !== ASSISTANT_PLUGIN),
    core: loads.get(ASSISTANT_PLUGIN) ?? null,
    tools: sent.length,
    chars,
  }
}

/**
 * The most a turn that would send every portal loads in full (ADR-0058): core's own tools and
 * the tools of the MAX_PORTALS largest portals, whichever ones the turn points at. Every other
 * portal's tools go deferred and weigh nothing until a search finds one.
 */
export function loadedAtMost(load: ToolLoad): { tools: number; chars: number } {
  const largest = [...load.portals].sort((a, b) => b.chars - a.chars).slice(0, MAX_PORTALS)
  const parts = [...largest, ...(load.core === null ? [] : [load.core])]
  return {
    tools: parts.reduce((n, p) => n + p.tools, 0),
    chars: parts.reduce((n, p) => n + p.chars, 0),
  }
}

/** Why the loaded part of an every-portal turn is over the budget, in one line; null while it fits. */
export function loadedOverBudget(load: ToolLoad, max = ALL_TOOLS_CHARS): string | null {
  const { chars } = loadedAtMost(load)
  if (chars <= max) return null
  return `what an every-portal turn loads in full (core's own tools and the ${String(MAX_PORTALS)} largest portals') takes ${chars.toLocaleString('en-US')} characters, past ALL_TOOLS_CHARS (${max.toLocaleString('en-US')}, ADR-0058): widen or split a portal's tools, or raise the figure in the ADR with the measurement`
}

const notRun = (): never => {
  throw new Error('the tool budget only reads definitions; it never runs a tool')
}

/**
 * Core's own actions as core.ts wires them, with every optional part given, so each of its
 * tools is there. Only their contracts are read: none of them ever runs from here.
 */
export function coreActions(): readonly ActionImpl[] {
  const log = pino({ level: 'silent' })
  const confirms = {} as ConfirmService
  return new AssistantActions({
    store: {} as AssistantStore,
    assistant: notRun,
    proposals: { propose: notRun },
    ruleChanges: { confirms, log },
    nudgeStats: { lastDays: notRun },
    lightRules: {
      plugins: notRun,
      lights: notRun,
      lock: notRun,
      nudges: notRun,
      pending: notRun,
    },
    automations: {
      engine: notRun,
      mayFor: notRun,
      catalog: notRun,
      changes: { confirms, deps: {} as AutomationChanges },
    },
    desktop: { store: notRun, portals: notRun, views: notRun, publish: notRun, log },
    days: { daily: notRun, off: notRun, log },
    memory: { store: {} as MemoryStore, confirms, log },
  }).actions
}

/**
 * The every-portal tool list for these plugins as shipped: what a turn that carries every portal
 * sends (`Assistant.prompt` with no selection, or a plan turn's with `plan`), with each portal
 * ready, the shipped `may` values and no tool switched off. A plain turn leaves out the plan
 * turn's own tool, as the assistant does.
 */
export function everyPortal(
  plugins: readonly PluginDef[],
  opts: { plan?: boolean; own?: readonly ActionImpl[] } = {},
): { groups: ToolGroup[]; action: (name: string) => ActionImpl | undefined } {
  const own = (opts.own ?? coreActions()).filter(
    (a) => opts.plan === true || a.contract.name !== PLAN_EDIT_ACTION,
  )
  const actions = [...plugins.flatMap((p) => p.actions), ...own]
  const byName = new Map(actions.map((a) => [a.contract.name, a]))
  const groups = toolGroups({
    plugins,
    actions,
    settings: defaultSettings(new Date().toISOString().slice(0, 10)),
  })
  return { groups, action: (name) => byName.get(name) }
}

/** The every-portal list's load for these plugins (`everyPortal`, then `toolLoad`). */
export function everyPortalLoad(
  plugins: readonly PluginDef[],
  opts: { plan?: boolean; own?: readonly ActionImpl[] } = {},
): ToolLoad {
  const { groups, action } = everyPortal(plugins, opts)
  return toolLoad(groups, action)
}

/**
 * `cli assistant tools`: one line per portal and one for core's own, largest first, with the
 * tool count and the characters, then the total, then what the largest turn loads in full
 * (`loadedAtMost`) against ALL_TOOLS_CHARS. The total has no ceiling (ADR-0060).
 */
export function formatToolLoad(load: ToolLoad): string[] {
  const rows = [...load.portals, ...(load.core === null ? [] : [load.core])]
    .map((l) => ({ ...l, label: l.key === ASSISTANT_PLUGIN ? "core's own" : l.key }))
    .sort((a, b) => b.chars - a.chars || b.tools - a.tools || a.label.localeCompare(b.label))
  const num = (n: number) => n.toLocaleString('en-US')
  const width = Math.max(7, ...rows.map((r) => r.label.length))
  const count = Math.max(...[load.tools, ...rows.map((r) => r.tools)].map((n) => num(n).length))
  const size = Math.max(...[load.chars, ...rows.map((r) => r.chars)].map((n) => num(n).length))
  const line = (label: string, tools: number, chars: number) =>
    `${label.padEnd(width)}  ${num(tools).padStart(count)} ${tools === 1 ? 'tool ' : 'tools'}  ${num(chars).padStart(size)} characters`
  const most = loadedAtMost(load)
  const pct = Math.round((most.chars / ALL_TOOLS_CHARS) * 100)
  return [
    ...rows.map((r) => line(r.label, r.tools, r.chars)),
    line('total', load.tools, load.chars),
    `${line('in full', most.tools, most.chars)}  (${String(pct)}% of ALL_TOOLS_CHARS, ${num(ALL_TOOLS_CHARS)}): the largest turn, core's own and the ${String(MAX_PORTALS)} largest portals`,
  ]
}
