// What each kind does on Approve (#148), registered in core.ts by the part that owns the kind.
// Each writes once: a rule is one settings write, an automation one insert, so nothing is
// half-applied. Neither calls AI.
import { ownerOf, squash, type May, type PluginDef } from '@silas/sdk'
import type { z } from 'zod'
import type { AssistantStore } from '../assistant/store.ts'
import { AutomationError } from '../automations/checks.ts'
import type { AutomationEngine } from '../automations/engine.ts'
import { CheckinPayload } from '../coach/quiet.ts'
import { wantsOf, type MasterStore, type MasterValues } from '../masters/masters.ts'
import type { MemoryStore } from '../memory/store.ts'
import { applyLightRule, type LockState } from '../nudges/light-rule.ts'
import { findLockNudge, timeProblem } from '../nudges/lock-rules.ts'
import { onCoreAllowList } from '../plugins/registry.ts'
import { neverReason, MAY_FROM, type TrustChecks } from '../coach/trust.ts'
import {
  AutomationPayload,
  GoalPayload,
  MayPayload,
  MemoryPayload,
  NudgePayload,
  ReminderPayload,
  RulePayload,
} from './kinds.ts'
import type { ProposalButton, ProposalKindDef } from './service.ts'

/**
 * A lock rule (ADR-0037 decision 1, conditions 6, 7 and 17): taken only from a portal on the
 * allow-list and from Silas's checked tool. On Approve it checks everything again as things are then (the nudge is a running
 * portal's, with a lock step and a time want; the room is still one of the lights portal's, or
 * the light still is and shows colour; the time is still one that can fire), then writes the
 * goal's time, the nudge's switch and its lock's switch and room, or adds the one light, in one
 * masters transaction against the values as they are then (where the store also refuses a light
 * that has a rule). Anything off, and it fails with a plain reason, writing nothing.
 */
export function nudgeKind(deps: {
  /** The portals running now. */
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update'>
  /** The lights portal's room and zone ids now, or null when it can't list them. */
  rooms: () => Promise<readonly string[] | null>
  /** The lights portal's lights now, each with what it can show, or null when it can't list them. */
  lights: () => Promise<readonly { id: string; kind: string }[] | null>
  /** The lock action and why it can't run now: a bulb's rule moves Ask to Auto (#673). */
  lock: LockState
  /** The lock action, its portal's name and its `may` now: a lock runs only at `auto`. */
  lockMay: () => Promise<{ action: string; portal: string; may: May }>
}): ProposalKindDef {
  // Approving a room's rule never raises a `may` (ADR-0033 decision 4: `hue.lock` at auto lets an
  // automation call it too), so the approval says when the rule can't turn anything red yet; a
  // bulb's rule moves Ask to Auto itself (ADR-0037 decision 6, #673), so it has no note then. It
  // runs after the write: a `may` that can't be read leaves no note, never a failed approval.
  const note = async (what: string): Promise<string | null> => {
    const read = await deps.lockMay().catch(() => null)
    if (read === null) return null
    const { action, portal, may } = read
    if (may === 'auto') return null
    const now = may === 'ask' ? 'Ask' : 'Never'
    return `${what} won't turn red until ${action} is Auto on ${portal}'s page (it is ${now} now)`
  }
  return {
    schema: NudgePayload,
    // Silas files one only through `assistant.lightRule` (condition 17): `assistant.propose`
    // takes no `nudge`, and a portal always files as `portal:<id>` (plugins/host.ts).
    takesFrom: (from) =>
      from === 'silas' || (from.startsWith('portal:') && onCoreAllowList(from.slice(7))),
    // A rule the owner asked Silas for isn't one of Silas's own ideas: not in its daily count.
    uncounted: true,
    apply: async (payload) => {
      const p = payload as NudgePayload
      if ('light' in p) {
        // The same checks and write as the owner's `nudges.setLight` (condition 7).
        await applyLightRule(deps, p)
        return { reason: await note('the bulb') }
      }
      const found = findLockNudge(deps.plugins(), p.nudge)
      if (typeof found === 'string') throw new Error(found)
      const late = timeProblem(p.time, found)
      if (late !== null) throw new Error(late)
      // `want` is set: timeProblem refuses a nudge without one.
      const wants = { [found.want ?? '']: p.time }
      const rooms = await deps.rooms()
      if (rooms === null) throw new Error("the lights portal couldn't list its rooms")
      if (!rooms.includes(p.room)) {
        throw new Error("the room is no longer one of the lights portal's")
      }
      await deps.masters.update(found.plugin, {
        wants,
        nudges: { [p.nudge]: { on: true, lock: { on: true, room: p.room } } },
      })
      return { reason: await note('the room') }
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

/** What the two fixes (#305) read and write: the running portals and the owner's values. */
interface FixDeps {
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update' | 'values'>
}

/**
 * A goal's new value (#305), filed by core alone with what Silas noticed. On Approve the portal,
 * the goal and the value are checked again, and the goal must still have the value it had when
 * this was filed: that one is checked inside the write, so a change made meanwhile always wins.
 * Anything off fails with a plain reason and writes nothing.
 */
export function goalKind(deps: FixDeps): ProposalKindDef {
  const find = (p: GoalPayload) => deps.plugins().find((x) => x.manifest.id === p.portal)
  const problem = (p: GoalPayload, values: MasterValues): string | null => {
    const master = find(p)?.manifest.master
    if (master === undefined) return 'that portal is not running'
    const shape = (master.wants?.shape ?? {}) as Record<string, z.ZodType>
    const schema = shape[p.want]
    if (schema === undefined) return 'that goal is gone'
    if (!schema.safeParse(p.value).success) return `that goal can't be ${String(p.value)}`
    if (wantsOf(master, values)[p.want] !== p.was) return 'you changed that goal since'
    return null
  }
  return {
    schema: GoalPayload,
    coreOnly: true,
    uncounted: true,
    takesFrom: (from) => from === 'silas',
    check: (payload) => {
      const p = payload as GoalPayload
      return problem(p, deps.masters.values(p.portal))
    },
    apply: async (payload) => {
      const p = payload as GoalPayload
      const plugin = find(p)
      if (plugin === undefined) throw new Error('that portal is not running')
      await deps.masters.update(plugin, (now) => {
        const no = problem(p, now)
        if (no !== null) throw new Error(no)
        return { wants: { [p.want]: p.value } }
      })
      return { reason: null }
    },
  }
}

/**
 * One reminder switched off (#305), filed by core alone with what Silas noticed. Approve switches
 * that one off and nothing else: its time, its light and its share stay for when the owner turns it
 * back on. One that is gone, or off already, fails with that reason.
 */
export function reminderKind(deps: FixDeps): ProposalKindDef {
  const find = (p: ReminderPayload) =>
    deps.plugins().find((x) => (x.manifest.master?.nudges ?? []).some((n) => n.name === p.nudge))
  const on = (p: ReminderPayload, values: MasterValues) => values.nudges[p.nudge]?.on === true
  const GONE = 'that reminder is gone'
  const OFF = 'that reminder is off already'
  return {
    schema: ReminderPayload,
    coreOnly: true,
    uncounted: true,
    takesFrom: (from) => from === 'silas',
    check: (payload) => {
      const p = payload as ReminderPayload
      const plugin = find(p)
      if (plugin === undefined) return GONE
      return on(p, deps.masters.values(plugin.manifest.id)) ? null : OFF
    },
    apply: async (payload) => {
      const p = payload as ReminderPayload
      const plugin = find(p)
      if (plugin === undefined) throw new Error(GONE)
      await deps.masters.update(plugin, (now) => {
        if (!on(p, now)) throw new Error(OFF)
        return { nudges: { [p.nudge]: { on: false } } }
      })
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

/**
 * A memory fact (#151): Approve saves the payload (as the owner left it after any Edit) with its
 * source and the proposal's id, through the store's every check; one that fails (a portal that is
 * off, the 1,000 facts) fails with the store's reason and saves nothing. Reject saves nothing: the
 * applier never runs. The store's secret check is part of the schema, so text holding a stored
 * secret is refused at propose and at edit too, and never waits in the inbox or reaches a door.
 * A fact the owner declined is never suggested again (#1390): the same words, whatever their case
 * or spacing, under any portal. Silas is checked against every source's declines; a portal only
 * against its own, so a refusal never tells it what the owner declined elsewhere.
 */
export function memoryKind(store: Pick<MemoryStore, 'add' | 'secretIn'>): ProposalKindDef {
  return {
    declinedKey: (payload) => squash((payload as MemoryPayload).text).toLowerCase(),
    schema: MemoryPayload.superRefine((p, ctx) => {
      const secret = store.secretIn(p.text)
      if (secret !== null) ctx.addIssue({ code: 'custom', path: ['text'], message: secret })
    }),
    apply: async (payload, { proposal }) => {
      const p = payload as MemoryPayload
      const fact = await store.add({
        text: p.text,
        portal: p.portal,
        source: p.source ?? 'chat',
        ...(p.sensitivity === undefined ? {} : { sensitivity: p.sensitivity }),
        ...(p.confidence === undefined ? {} : { confidence: p.confidence }),
        finding: p.finding ?? null,
        proposal: proposal.id,
      })
      return { reason: `saved to memory under ${fact.portal}` }
    },
  }
}

/** The quiet check's buttons (#513), in the order both doors show them. */
const CHECKIN_BUTTONS: readonly ProposalButton[] = [
  { id: 'easier', text: 'Make it easier', settles: 'approved' },
  { id: 'pause', text: 'Pause it', settles: 'approved' },
  { id: 'leave', text: 'Leave it', settles: 'rejected' },
]

/**
 * The quiet check's question (#513), filed by core alone. Make it easier writes nothing (the door
 * then asks what would help, and the owner's answer goes to Silas). Pause it switches every nudge
 * and check-in of the portal's master off, in one masters write; a portal no longer running fails
 * with that reason, writing nothing. Leave it declines. No AI.
 */
export function checkinKind(deps: {
  plugins: () => readonly PluginDef[]
  masters: Pick<MasterStore, 'update'>
}): ProposalKindDef {
  return {
    schema: CheckinPayload,
    buttons: CHECKIN_BUTTONS,
    coreOnly: true,
    takesFrom: (from) => from === 'silas',
    apply: async (payload, { proposal, choice }) => {
      const { portal } = payload as CheckinPayload
      if (proposal.portal !== portal) throw new Error('it names another portal than its own')
      // The question goes to the owner's Telegram chat; the answer goes to Silas.
      if (choice === 'easier') return { reason: 'Silas asks on Telegram what would make it easier' }
      if (choice !== 'pause') throw new Error('not one of its buttons')
      const plugin = deps.plugins().find((p) => p.manifest.id === portal)
      if (plugin === undefined) throw new Error('that portal is not running')
      const names = (plugin.manifest.master?.nudges ?? []).map((n) => n.name)
      if (names.length === 0) return { reason: 'it has no reminders to pause' }
      await deps.masters.update(plugin, {
        nudges: Object.fromEntries(names.map((n) => [n, { on: false }])),
      })
      return { reason: `paused its ${String(names.length)} reminders and check-ins` }
    },
  }
}
