// What each kind does on Approve (#148), registered in core.ts by the part that owns the kind.
// Each writes once: a rule is one settings write, an automation one insert, so nothing is
// half-applied. Neither calls AI.
import { ownerOf, type May, type PluginDef } from '@silas/sdk'
import type { QuietHours } from '../alerts/delivery.ts'
import type { AssistantStore } from '../assistant/store.ts'
import { AutomationError } from '../automations/checks.ts'
import type { AutomationEngine } from '../automations/engine.ts'
import type { MasterStore } from '../masters/masters.ts'
import { findLockNudge, timeProblem } from '../nudges/lock-rules.ts'
import { onCoreAllowList } from '../plugins/registry.ts'
import { neverReason, MAY_FROM, type TrustChecks } from '../coach/trust.ts'
import { AutomationPayload, MayPayload, NudgePayload, RulePayload } from './kinds.ts'
import type { ProposalKindDef } from './service.ts'

/**
 * A lock rule (ADR-0037 decision 1, conditions 6 and 7): taken only from a portal on the
 * allow-list. On Approve it checks everything again as things are then (the nudge is a running
 * portal's, with a lock step and a time want; the room is still one of the lights portal's; the
 * time is still one that can fire), then writes the goal's time, the nudge's switch and its lock's
 * switch and room in one masters transaction against the values as they are then. Anything off,
 * and it fails with a plain reason, writing nothing.
 */
export function nudgeKind(deps: {
  /** The portals running now. */
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update'>
  /** The owner's quiet hours for nudges now. */
  quietHours: () => Promise<QuietHours | null>
  /** The lights portal's room and zone ids now, or null when it can't list them. */
  rooms: () => Promise<readonly string[] | null>
}): ProposalKindDef {
  return {
    schema: NudgePayload,
    takesFrom: (from) => from.startsWith('portal:') && onCoreAllowList(from.slice(7)),
    apply: async (payload) => {
      const { nudge, time, room } = payload as NudgePayload
      const found = findLockNudge(deps.plugins(), nudge)
      if (typeof found === 'string') throw new Error(found)
      const late = timeProblem(time, found, await deps.quietHours())
      if (late !== null) throw new Error(late)
      const rooms = await deps.rooms()
      if (rooms === null) throw new Error("the lights portal couldn't list its rooms")
      if (!rooms.includes(room)) throw new Error("the room is no longer one of the lights portal's")
      // `want` is set: timeProblem refuses a nudge without one.
      await deps.masters.update(found.plugin, {
        wants: { [found.want ?? '']: time },
        nudges: { [nudge]: { on: true, lock: { on: true, room } } },
      })
      return { reason: null }
    },
  }
}

/**
 * Let one action run without asking (#515): taken only from core's own count (`from: core`), so
 * no tool, portal or door can file one. On Approve it checks the never-list again as things are
 * then (the action is still a running portal's write, still `ask`, not risky, not `never`),
 * then writes the owner's `auto` through the masters store. Anything off fails with the reason
 * and writes nothing.
 */
export function mayKind(deps: {
  checks: TrustChecks
  masters: Pick<MasterStore, 'update'>
}): ProposalKindDef {
  return {
    schema: MayPayload,
    takesFrom: (from) => from === MAY_FROM,
    apply: async (payload) => {
      const { action } = payload as MayPayload
      const never = await neverReason(deps.checks, action)
      if (never !== null) throw new Error(`${action} can't run without asking: ${never}`)
      const plugin = deps.checks.plugin(ownerOf(action))
      if (plugin === undefined) throw new Error(`${action} is not an action of a portal that is on`)
      await deps.masters.update(plugin, { may: { [action]: 'auto' } })
      return { reason: null }
    },
  }
}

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
