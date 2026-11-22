// An automation the owner asked Silas for (#293): drafted from the catalog, checked and dry-run
// by the engine with no AI, and saved or removed only on the owner's press. Where the press comes
// from depends on the door. In a chat's plan (ADR-0050) the held call is the item and the plan's
// Save applies it (`automationPlanHooks`). With no plan (a Telegram message's first change, the
// hub's "Try it" box) the tool leaves a question of the kind `automation-change`, as a rule's
// change does (rule-change.ts), and its Confirm applies it. Both end in `applyChange`, which
// checks again and writes once: the dry run a second time, and for a change or a removal that the
// automation is still as it was shown.
//
// `may` is never changed here: a call that isn't `auto` leaves the automation saved but off, with
// the step only the owner takes. A portal's default is never replaced or removed.
//
// Logs hold ids, the operation and outcomes: never a spec, a title or a param's value.
import { ActionError, AutomationSpec, ownerOf, type May } from '@silas/sdk'
import { z } from 'zod'
import { AutomationError } from '../automations/checks.ts'
import {
  NotAllowed,
  NotFound,
  type AutomationEngine,
  type AutomationView,
  type DryRun,
} from '../automations/engine.ts'
import { summarize } from '../automations/summary.ts'
import type { PlanApplied, PlanOwn, PlanText } from '../confirm/plan.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { Logger } from '../log.ts'
import { AUTOMATIONS_ACTION } from './prompt.ts'
import { RULE_CHANGE_BUTTONS, RULE_CHANGE_TTL_MS, type TurnConfirm } from './rule-change.ts'

export const AUTOMATION_CHANGE_KIND = 'automation-change'
/** A spec as Silas passes it: a JSON string, since a strict tool can't take an open object. */
export const MAX_SPEC_CHARS = 8000
const MAX_TITLE_CHARS = 80

/**
 * Whether a call of the automations tool asks to make, change or remove one, whatever else its
 * input holds: only the owner's own message may ask for that, never a turn Silas started.
 */
export const changesAutomation = (action: string, input: unknown): boolean =>
  action === AUTOMATIONS_ACTION &&
  typeof input === 'object' &&
  input !== null &&
  ['save', 'remove'].includes((input as { action?: unknown }).action as string)

export const AUTOMATION_STALE = 'That automation changed since, so nothing was done. Ask me again.'

/** The engine as this path uses it; undefined while this core runs no automations. */
export type ChangeEngine = Pick<
  AutomationEngine,
  'list' | 'get' | 'dryRun' | 'create' | 'edit' | 'remove' | 'targets'
>

export interface AutomationChanges {
  engine: () => ChangeEngine | undefined
  /** An action's `may` as an automation's call meets it. */
  mayFor: (action: string) => Promise<May>
  /** A time as the owner reads it. */
  clock: (at: Date) => string
  log: Logger
}

/** An action a spec calls that won't write until the owner sets it to auto. */
export interface Need {
  action: string
  may: 'ask' | 'never'
  step: string
}

/** The step only the owner takes for a call that isn't `auto`. */
export const mayStep = (call: string): string => {
  const portal = ownerOf(call)
  return `Set "${call}" to Auto on the ${portal} portal's master in the hub, or run: masters set ${portal} may.${call}=auto`
}

/** What core says of a spec before anything is saved. */
export interface Preview {
  /** The one-line summary; null when the spec has problems that stop it being read. */
  summary: string | null
  dryRun: string | null
  needs: Need[]
  /** Why it can't be saved, each naming its field; empty when it can. */
  problems: string[]
  /**
   * The spec itself, a line per part, every value whole: the summary names no value (two specs
   * that differ only in a call's input read the same), so these are what the owner approves.
   */
  exact: string[]
}

/** A question whose text would pass this can't be shown whole in one message, so it isn't asked. */
export const MAX_QUESTION_CHARS = 3000

/** The spec's parts as they would run: the trigger, each condition, each action, the params. */
export function exactLines(spec: AutomationSpec): string[] {
  const json = (v: unknown): string => JSON.stringify(v)
  return [
    `When: ${json(spec.trigger)}`,
    ...spec.conditions.map((c) => `If: ${json(c)}`),
    ...spec.actions.map((a) =>
      'call' in a ? `Do: ${a.call} ${json(a.input ?? {})}` : `Do: ${json(a)}`,
    ),
    ...(Object.keys(spec.params).length === 0 ? [] : [`Params: ${json(spec.params)}`]),
  ]
}

const engineOf = (deps: AutomationChanges): ChangeEngine => {
  const engine = deps.engine()
  if (engine === undefined) {
    throw new ActionError('unavailable', 'Automations are not running in this core.', 503)
  }
  return engine
}

/** The dry run in one line, with a time as the owner reads it. */
function dryLine(dry: DryRun, clock: (at: Date) => string): string {
  const { trigger, verdict } = dry
  const notes = verdict.warnings.length === 0 ? '' : ` Note: ${verdict.warnings.join('; ')}.`
  if (trigger.next !== undefined && trigger.next !== null) {
    const when = clock(new Date(trigger.next))
    return verdict.fires
      ? `it would next run at ${when}.${notes}`
      : `at its next time (${when}) it would not run: ${verdict.reason ?? 'unknown'}.${notes}`
  }
  return verdict.fires
    ? `it would run now.${notes}`
    : `it would not run now: ${verdict.reason ?? 'unknown'}.${notes}`
}

/** The engine's check and dry run of an unsaved spec, and what its calls still need. No AI. */
export async function previewOf(deps: AutomationChanges, spec: unknown): Promise<Preview> {
  const engine = engineOf(deps)
  let dry: DryRun
  try {
    dry = await engine.dryRun({ spec })
  } catch (err) {
    if (!(err instanceof AutomationError)) throw err
    return { summary: null, dryRun: null, needs: [], problems: [...err.problems], exact: [] }
  }
  // The dry run read it, so it parses.
  const parsed = AutomationSpec.parse(spec)
  const needs: Need[] = []
  if (dry.problems.length === 0) {
    for (const a of parsed.actions) {
      if (!('call' in a) || needs.some((n) => n.action === a.call)) continue
      const may = await deps.mayFor(a.call)
      if (may !== 'auto') needs.push({ action: a.call, may, step: mayStep(a.call) })
    }
  }
  return {
    summary: summarize(parsed, engine.targets),
    dryRun: dryLine(dry, deps.clock),
    needs,
    problems: [...dry.problems],
    exact: exactLines(parsed),
  }
}

/** An owner-made automation a change names, as it was when the change was asked. */
const Target = z.object({
  id: z.string(),
  n: z.int(),
  title: z.string(),
  /** Its title and spec then: a press on a changed one does nothing. */
  was: z.string(),
})
type Target = z.output<typeof Target>

const Change = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('save'),
    title: z.string(),
    spec: z.unknown(),
    replaces: Target.optional(),
  }),
  z.object({ op: z.literal('remove'), target: Target }),
])
type Change = z.output<typeof Change>

const stampOf = (v: AutomationView): string => JSON.stringify([v.title, v.spec])

/** The owner-made automation with this number; a portal's default is never one. */
async function targetOf(engine: ChangeEngine, n: number): Promise<Target> {
  const view = (await engine.list()).find((v) => v.n === n)
  if (view === undefined) {
    throw new ActionError('not_found', 'No automation has that number: list them first.', 404)
  }
  if (view.source === 'default') {
    throw new ActionError(
      'refused',
      `"${view.title}" is its portal's default, which is never changed or removed here: switch it off instead.`,
      409,
    )
  }
  return { id: view.id, n: view.n, title: view.title, was: stampOf(view) }
}

/** What the tool's `save` and `remove` take, as a held call keeps them. */
export const ChangeInput = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('save'),
    title: z.string().trim().min(1).max(MAX_TITLE_CHARS),
    spec: z.string().min(2).max(MAX_SPEC_CHARS),
    replaces: z.int().min(1).optional(),
  }),
  z.object({ action: z.literal('remove'), n: z.int().min(1) }),
])
export type ChangeInput = z.output<typeof ChangeInput>

/** The spec of a `draft` or a `save`, read from its JSON; the engine checks what it holds. */
export function readSpec(text: string): unknown {
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new ActionError('bad_json', 'spec: not valid JSON.')
  }
}

/** The change a call asks for, with the automation it names as it is now. */
async function changeOf(
  deps: AutomationChanges,
  input: ChangeInput,
  pinned?: Target,
): Promise<Change> {
  const engine = engineOf(deps)
  if (input.action === 'remove') {
    return { op: 'remove', target: pinned ?? (await targetOf(engine, input.n)) }
  }
  const replaces =
    input.replaces === undefined ? undefined : (pinned ?? (await targetOf(engine, input.replaces)))
  return {
    op: 'save',
    title: input.title,
    spec: readSpec(input.spec),
    ...(replaces === undefined ? {} : { replaces }),
  }
}

const refusal = (err: unknown): string | null =>
  err instanceof AutomationError || err instanceof NotAllowed || err instanceof NotFound
    ? err.message
    : null

/** The first free `core.chat<N>`: an id says nothing of the title, so a log never holds one. */
async function freeSlug(engine: ChangeEngine): Promise<string> {
  const taken = new Set((await engine.list()).map((v) => v.id))
  for (let k = 1; ; k++) {
    const slug = `chat${String(k)}`
    if (!taken.has(`core.${slug}`)) return slug
  }
}

const savedLine = (summary: string, on: boolean, why: string | null, needs: readonly Need[]) => {
  const step = needs[0]?.step
  if (on) {
    return step === undefined
      ? `Saved: ${summary}. It is on.`
      : `Saved: ${summary}. It is on, but it won't write until you: ${step}`
  }
  return `Saved, off: ${why ?? 'it is switched off'}.${step === undefined ? '' : ` ${step}`}`
}

/**
 * Applies a change on the owner's press: checks again and writes once. A new automation is the
 * owner's own (`source: 'owner'`), on when it can run and every call is `auto`, else off with the
 * reason. A changed one keeps its switch unless the new spec can't run. Never throws for what the
 * engine refuses: the refusal is the answer.
 */
export async function applyChange(deps: AutomationChanges, raw: unknown): Promise<PlanApplied> {
  const change = Change.parse(raw)
  const engine = engineOf(deps)
  const target = change.op === 'remove' ? change.target : change.replaces
  if (target !== undefined) {
    const now = await engine.get(target.id)
    if (now === undefined || now.source === 'default' || stampOf(now) !== target.was) {
      deps.log.info({ automation: target.id, op: change.op }, 'automation change stale')
      return { ok: false, message: AUTOMATION_STALE, note: 'it had changed since' }
    }
  }
  try {
    if (change.op === 'remove') {
      await engine.remove(change.target.id)
      deps.log.info({ automation: change.target.id, op: 'remove' }, 'automation removed on a press')
      return { ok: true, message: `Removed: ${change.target.title}.`, note: 'removed' }
    }
    const { spec, title } = change
    const preview = await previewOf(deps, spec)
    if (preview.problems.length > 0 || preview.summary === null) {
      return { ok: false, message: `Can't be saved: ${preview.problems.join('; ')}` }
    }
    const need = preview.needs[0]
    if (change.replaces !== undefined) {
      const { id } = change.replaces
      let view: AutomationView
      let why: string | null = null
      try {
        view = await engine.edit(id, { title, spec })
      } catch (err) {
        // It was on and the new spec can't run: saved all the same, switched off.
        why = refusal(err)
        if (why === null) throw err
        view = await engine.edit(id, { title, spec, on: false })
      }
      deps.log.info({ automation: id, op: 'replace', on: view.on }, 'automation changed on a press')
      return {
        ok: true,
        message: savedLine(preview.summary, view.on, why ?? view.reason, preview.needs),
        note: view.on ? 'changed, it is on' : 'changed, it is off',
      }
    }
    const slug = await freeSlug(engine)
    let why = need === undefined ? null : `"${need.action}" is set to ${need.may}`
    let view: AutomationView
    try {
      view = await engine.create({ slug, title, spec, on: why === null, source: 'owner' })
    } catch (err) {
      // It can't run here yet (a param with no value, no location): saved off, with the reason.
      const refused = refusal(err)
      if (refused === null || why !== null) throw err
      why = refused
      view = await engine.create({ slug, title, spec, on: false, source: 'owner' })
    }
    deps.log.info({ automation: view.id, op: 'save', on: view.on }, 'automation saved on a press')
    return {
      ok: true,
      message: savedLine(preview.summary, view.on, why, preview.needs),
      note: view.on ? 'saved, it is on' : 'saved, it is off',
    }
  } catch (err) {
    const refused = refusal(err)
    if (refused === null) throw err
    return { ok: false, message: `Can't be saved: ${refused}` }
  }
}

/** A change in the words a question and a list show: its title, the change and the muted line. */
function describe(
  change: Change,
  preview: Preview | null,
): { title: string; change: string; detail: string } {
  if (change.op === 'remove') {
    return {
      title: `Remove automation ${String(change.target.n)}`,
      change: change.target.title,
      detail: 'It stops running and its run history goes. This can’t be undone.',
    }
  }
  const needs = (preview?.needs ?? []).map((n) => `Needs: ${n.step}`)
  return {
    title:
      change.replaces === undefined
        ? `Make an automation: ${change.title}`
        : `Change automation ${String(change.replaces.n)}: ${change.title}`,
    change: preview?.summary ?? change.title,
    // The exact parts last, a line each: they are what the press saves.
    detail: [
      `Dry run: ${preview?.dryRun ?? 'not tried'}`,
      ...needs,
      ...(preview?.exact ?? []),
    ].join('\n'),
  }
}

/** Registers the `automation-change` question: Confirm applies it, Cancel and expiry leave it. */
export function registerAutomationChange(confirms: ConfirmService, deps: AutomationChanges): void {
  confirms.on(
    AUTOMATION_CHANGE_KIND,
    async (payload) => {
      const out = await applyChange(deps, payload)
      return `${out.ok ? '✅ ' : ''}${esc(out.message)}`
    },
    RULE_CHANGE_BUTTONS,
    {
      ttlMs: RULE_CHANGE_TTL_MS,
      hub: (payload) => {
        const change = Change.parse(payload)
        const d = describe(change, null)
        if (change.op === 'remove') return { title: d.title, change: d.change }
        // The summary again, from the spec and the contracts alone (no AI), then the spec's
        // parts with their values, so the hub's press is made on what would run.
        const spec = AutomationSpec.safeParse(change.spec)
        const engine = deps.engine()
        if (!spec.success || engine === undefined) return { title: d.title, change: d.change }
        const parts = exactLines(spec.data).join(' · ')
        return { title: d.title, change: `${summarize(spec.data, engine.targets)} · ${parts}` }
      },
    },
  )
}

/**
 * Asks for a change with no plan to hold it: checks it, stores a pending `automation-change`
 * question and answers the preview. Nothing is saved; the door that asked shows Confirm and Cancel.
 */
export async function askAutomationChange(
  confirms: ConfirmService,
  deps: AutomationChanges,
  input: ChangeInput,
): Promise<{ preview: string; confirm: TurnConfirm }> {
  const change = await changeOf(deps, input)
  let preview: Preview | null = null
  if (change.op === 'save') {
    preview = await previewOf(deps, change.spec)
    if (preview.problems.length > 0) {
      throw new ActionError('refused', `Can't be saved: ${preview.problems.join('; ')}`, 409)
    }
  }
  const d = describe(change, preview)
  // A question shows the whole of what its Confirm saves, or it isn't asked.
  if (d.title.length + d.change.length + d.detail.length > MAX_QUESTION_CHARS) {
    throw new ActionError(
      'too_long',
      'Too long to show whole in one message, so it can’t be confirmed here: make it shorter, or ask from the desktop prompt, which shows every line.',
      409,
    )
  }
  const { id, buttons } = await confirms.question(AUTOMATION_CHANGE_KIND, change)
  const target = change.op === 'remove' ? change.target : change.replaces
  deps.log.info({ id, op: change.op, automation: target?.id ?? null }, 'automation change asked')
  // What Silas tells the owner: a new one whose call isn't `auto` is saved switched off, so it
  // never "waits for an OK" at its time; it doesn't run until the owner takes the step.
  const off =
    change.op === 'save' && change.replaces === undefined && (preview?.needs.length ?? 0) > 0
      ? ' Once confirmed it is saved switched off, and it does not run until the owner takes that step and switches it on.'
      : ''
  return {
    preview: `${d.title}. ${d.change}. ${d.detail}${off} Nothing is saved yet: only when the owner presses Confirm within 10 minutes.`,
    confirm: { id, kind: AUTOMATION_CHANGE_KIND, ...d, buttons },
  }
}

/** A pinned target, or why none could be made of the call. */
const Pinned = z.union([Target, z.object({ problem: z.string() })])

/**
 * A `save` or a `remove` held in a chat's plan: the plan's Save is the owner's one OK. The
 * automation a call names is pinned as the call joins the list; the picture is the engine's
 * summary and dry run of the stored input, never Silas's words; the Save applies it through
 * `applyChange`. Any other call of the tool is none of these.
 */
export function automationPlanHooks(action: string, deps: AutomationChanges): PlanOwn {
  const held = (name: string, input: unknown): ChangeInput | null =>
    name === action ? (ChangeInput.safeParse(input).data ?? null) : null
  const pinned = (pin: unknown): { target?: Target; problem?: string } => {
    const p = Pinned.safeParse(pin).data
    if (p === undefined) return {}
    return 'problem' in p ? { problem: p.problem } : { target: p }
  }
  return {
    owns: (name, input) => held(name, input) !== null,
    pin: async (name, input) => {
      const h = held(name, input)
      const n = h === null ? undefined : h.action === 'remove' ? h.n : h.replaces
      if (n === undefined) return undefined
      try {
        return await targetOf(engineOf(deps), n)
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        return { problem: err.message }
      }
    },
    show: async (name, input, pin): Promise<PlanText | null> => {
      const h = held(name, input)
      if (h === null) return null
      const { target, problem } = pinned(pin)
      if (problem !== undefined) return { lines: [], problem }
      try {
        if (h.action === 'remove') {
          if (target === undefined) return { lines: [], problem: AUTOMATION_STALE }
          const d = describe({ op: 'remove', target }, null)
          return { lines: [`${d.title}: ${d.change}`, d.detail] }
        }
        if (h.replaces !== undefined && target === undefined) {
          return { lines: [], problem: AUTOMATION_STALE }
        }
        const preview = await previewOf(deps, readSpec(h.spec))
        const lines = [
          ...(target === undefined
            ? []
            : [`Replaces automation ${String(target.n)}: ${target.title}`]),
          ...(preview.summary === null ? [] : [preview.summary]),
          ...(preview.dryRun === null ? [] : [`Dry run: ${preview.dryRun}`]),
          ...preview.needs.map((n) => `Needs: ${n.step}`),
          ...preview.exact,
        ]
        return preview.problems.length === 0
          ? { lines }
          : { lines, problem: `Can't be saved: ${preview.problems.join('; ')}` }
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        return { lines: [], problem: `Can't be saved: ${err.message}` }
      }
    },
    apply: async (name, input, pin) => {
      const h = held(name, input)
      if (h === null) return undefined
      const { target, problem } = pinned(pin)
      if (problem !== undefined) return { ok: false, message: problem }
      const names = h.action === 'remove' || h.replaces !== undefined
      if (names && target === undefined) return { ok: false, message: AUTOMATION_STALE }
      return await applyChange(deps, await changeOf(deps, h, target))
    },
  }
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
