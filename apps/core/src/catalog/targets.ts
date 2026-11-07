// What an automation may name (#291): the one function the engine checks specs with and the
// catalog marks actions with, so what the catalog lists as automatable and what the engine
// accepts can't drift.
import type { AlertDef } from '@silas/sdk'
import { refusedAction, type Targets } from '../automations/checks.ts'
import { coreEvent } from '../events/core-events.ts'
import type { PluginRegistry } from '../plugins/registry.ts'

/** The running portals' events (aliases resolved) and core's, their actions, and the alerts. */
export function targetsFor(
  registry: PluginRegistry,
  alerts: { def(name: string): AlertDef | undefined },
): Targets {
  return {
    event: (topic) => registry.event(registry.resolveTopic(topic)) ?? coreEvent(topic),
    action: (name) => registry.action(name),
    alert: (name) => alerts.def(name),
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
