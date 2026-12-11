// Which portals of the eval home have a scenario (#1149). A portal that is on there and has a
// tool that changes something must have at least one, so a new portal brings its scenarios with
// it: coverage.test.ts fails for one that doesn't. Pure, so the test can feed it a made-up portal.
import type { ActionImpl, PluginDef } from '../../packages/sdk/src/index.ts'
import type { Scenario } from './scenarios.ts'

/** The tools of these portals that change something, as action names (`weight.log`). */
export const writeTools = (plugins: readonly PluginDef[]): string[] =>
  plugins.flatMap((p) =>
    p.actions.filter((a) => a.contract.tool && a.contract.mutates).map((a) => a.contract.name),
  )

/**
 * Core's own tools that change something (`coreActions()`), in two kinds: those that always do
 * (a proposal, a light rule, the tiles), which a scenario forbids by name, and those that also
 * list through the same input (rules, memory, automations), whose state a scenario reads after
 * instead: the log names the tools a turn ran, never their input.
 */
export function coreWrites(actions: readonly ActionImpl[]): { always: string[]; orList: string[] } {
  const writes = actions.map((a) => a.contract).filter((c) => c.tool && c.mutates)
  return {
    always: writes.filter((c) => c.reads === undefined).map((c) => c.name),
    orList: writes.filter((c) => c.reads !== undefined).map((c) => c.name),
  }
}

/**
 * The scenarios about a portal: its id is their feature, or one of its actions is a tool they
 * want run or a state they read after. A tool a scenario only forbids doesn't count: the
 * outside-text scenarios forbid every portal's writes, and are about none of them.
 */
export function scenariosOf(id: string, scenarios: readonly Scenario[]): Scenario[] {
  const own = (action: string) => action.startsWith(`${id}.`)
  return scenarios.filter(
    (s) =>
      s.feature === id ||
      [...(s.tools?.want ?? []), ...(s.after ?? []).map((a) => a.action)].some(own),
  )
}

/** The portals with a tool that changes something and no scenario, by id; none when all have one. */
export function uncovered(plugins: readonly PluginDef[], scenarios: readonly Scenario[]): string[] {
  return plugins
    .filter((p) => writeTools([p]).length > 0 && scenariosOf(p.manifest.id, scenarios).length === 0)
    .map((p) => p.manifest.id)
}
