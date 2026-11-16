// What an automation may name (#291): the one function the engine checks specs with and the
// catalog marks actions with, so what the catalog lists as automatable and what the engine
// accepts can't drift.
import type { AlertDef } from '@silas/sdk'
import { refusedAction, type Targets } from '../automations/checks.ts'
import { coreEvent } from '../events/core-events.ts'
import { declaredNudges } from '../nudges/engine.ts'
import type { PluginRegistry } from '../plugins/registry.ts'

/**
 * The running portals' events (aliases resolved) and core's, their actions, the alerts and the
 * nudges (#525). An internal action is no target: it reads as one that isn't here (ADR-0036).
 */
export function targetsFor(
  registry: PluginRegistry,
  alerts: { def(name: string): AlertDef | undefined },
): Targets {
  return {
    event: (topic) => registry.event(registry.resolveTopic(topic)) ?? coreEvent(topic),
    action: (name) => {
      const action = registry.action(name)
      return action?.contract.internal === true ? undefined : action
    },
    alert: (name) => alerts.def(name),
    nudge: (name) => declaredNudges(registry.plugins).get(name)?.nudge,
  }
}

/** Whether a spec may call this action here, and why not: the engine's own refusal. */
export function automatable(
  targets: Targets,
  name: string,
): { ok: true } | { ok: false; reason: string } {
  const reason = refusedAction(targets.action(name), name)
  return reason === null ? { ok: true } : { ok: false, reason }
}
