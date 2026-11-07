// What each kind does on Approve (#148), registered in core.ts by the part that owns the kind.
// Each writes once: a rule is one settings write, an automation one insert, so nothing is
// half-applied. Neither calls AI.
import type { May } from '@silas/sdk'
import type { AssistantStore } from '../assistant/store.ts'
import { AutomationError } from '../automations/checks.ts'
import type { AutomationEngine } from '../automations/engine.ts'
import { AutomationPayload, RulePayload } from './kinds.ts'
import type { ProposalKindDef } from './service.ts'

/** A rule: added as Silas's (`from: silas`). A full list's error is the failure reason. */
export function ruleKind(store: Pick<AssistantStore, 'addRule'>): ProposalKindDef {
  return {
    schema: RulePayload,
    apply: async (payload) => {
      const { text } = payload as RulePayload
      const { note } = await store.addRule(text, 'silas')
      return { reason: note ?? null }
    },
  }
}

/**
 * An automation: the dry run first (#158; it checks every action against the registry and its
 * input), then created switched on only when every call's `may` is `auto`, otherwise off with
 * the first call that isn't named in the reason.
 */
export function automationKind(deps: {
  engine: Pick<AutomationEngine, 'dryRun' | 'create'>
  mayFor: (action: string) => Promise<May>
}): ProposalKindDef {
  return {
    schema: AutomationPayload,
    apply: async (payload) => {
      const p = payload as AutomationPayload
      const dry = await deps.engine.dryRun({
        spec: p.spec,
        ...(p.params === undefined ? {} : { params: p.params }),
      })
      if (dry.problems.length > 0) throw new AutomationError(dry.problems)
      let reason: string | null = null
      for (const a of p.spec.actions) {
        if (!('call' in a)) continue
        const may = await deps.mayFor(a.call)
        if (may !== 'auto') {
          reason = `created switched off: ${a.call} needs an OK (may: ${may})`
          break
        }
      }
      await deps.engine.create({
        slug: p.slug,
        title: p.title,
        ...(p.description === undefined ? {} : { description: p.description }),
        spec: p.spec,
        ...(p.params === undefined ? {} : { params: p.params }),
        on: reason === null,
        source: 'proposal',
      })
      return { reason }
    },
  }
}
