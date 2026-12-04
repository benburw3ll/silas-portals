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
import { ActionError, AutomationChoices, AutomationSpec, ownerOf, type May } from '@silas/sdk'
import { z } from 'zod'
import {
  AutomationError,
  effectiveParams,
  keptParams,
  loopWarnings,
  refusedAction,
  strayInputs,
  type Targets,
} from '../automations/checks.ts'
import {
  NotAllowed,
  NotFound,
  type AutomationEngine,
  type AutomationView,
  type DryRun,
} from '../automations/engine.ts'
import { actionName, exactLines, partLines, summarize } from '../automations/summary.ts'
import type { PlanApplied, PlanOwn, PlanText } from '../confirm/plan.ts'
import type { ConfirmService } from '../confirm/service.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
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
  'list' | 'get' | 'dryRun' | 'create' | 'edit' | 'remove' | 'targets' | 'giveOk' | 'takeOk'
>

export interface AutomationChanges {
  engine: () => ChangeEngine | undefined
  /** An action's `may` as an automation's call meets it. */
  mayFor: (action: string) => Promise<May>
  /** A time as the owner reads it. */
  clock: (at: Date) => string
  log: Logger
  /**
   * A choice param's choices (#1351), read from its read-only action as the hub's Automations
   * page reads them; without it, or when a read fails, a choice shows its id.
   */
  choices?: (action: string) => Promise<readonly { id: string; label: string }[]>
  /** The name the owner knows a portal by (#1351); its id without it. */
  portalName?: (portal: string) => string
}

/** An action a spec calls that won't write until the owner sets it to auto. */
export interface Need {
  action: string
  may: 'ask' | 'never'
  step: string
}

/** The step only the owner takes for a call that isn't `auto`. */
export const mayStep = (call: string): string =>
  // One way, in one sentence (#1352): this one automation's OK (ADR-0082), never the portal's
  // Auto, which the model read as a second step. A call set to Never has no such way.
  `"${call}" asks first: switch on "Runs without asking" for this automation on the hub's Automations page, or tick "Without asking" on the desktop card before Save.`

/** The step for a call set to Never: only the owner's own portal settings lift it. */
const neverStep = (call: string): string =>
  `"${call}" is set to Never, so it can't run until the owner changes that.`

/** The one step a call that isn't `auto` needs, by its `may`. */
export const needStep = (call: string, may: 'ask' | 'never'): string =>
  may === 'never' ? neverStep(call) : mayStep(call)

/** What core says of a spec before anything is saved. */
export interface Preview {
  /** The one-line summary; null when the spec has problems that stop it being read. */
  summary: string | null
  dryRun: string | null
  needs: Need[]
  /** Why it can't be saved, each naming its field; empty when it can. */
  problems: string[]
  /**
   * The spec in words, a line per part with every value shown (#1351, `partLines`): what the
   * owner approves, since the summary names no value. A part the words don't hold keeps its
   * JSON line. Empty when the spec can't be read.
   */
  parts: string[]
  /** The lines under the parts: its next run for a time trigger, the engine's notes, its needs. */
  notes: string[]
  /**
   * The card's "Without asking" box (ADR-0082 decision 5): drawn only when a call is `ask` and
   * none is `never`, with the need lines a tick makes untrue; null otherwise.
   */
  okBox: { text: string; hides: string[] } | null
}

/** A question whose text would pass this can't be shown whole in one message, so it isn't asked. */
export const MAX_QUESTION_CHARS = 3000

/**
 * A call's need in the owner's words (#1351): what is set to ask and where to change it. The
 * command line stays in `Need.step`, which only Silas is told.
 */
function needLine(need: Need, targets: Targets, made: boolean): string {
  const label = targets.action(need.action)?.contract.label ?? actionName(need.action, undefined)
  // One way (#1352): the automation's own switch, never the portal's Auto.
  if (need.may === 'never') {
    return `${made ? 'Saved switched off' : 'Won’t write'}: "${label}" is set to Never, so it can’t run.`
  }
  return `${made ? 'Saved switched off' : 'Won’t write'} until you switch on "Runs without asking" for it on the hub's Automations page.`
}

/**
 * The self-trigger note in the owner's words (#1352): the engine's warning names a field path,
 * which stays in what Silas reads; the card says what it means.
 */
function loopNotes(spec: AutomationSpec, portalName: (portal: string) => string): string[] {
  const t = spec.trigger
  if (!('event' in t) || loopWarnings(spec).length === 0) return []
  const name = portalName(ownerOf(t.event))
  return [`Note: it reacts to ${name} and also changes ${name}, so it could set itself off.`]
}

/**
 * The dry run's lines for the card (#1351): a time trigger's next run (an event trigger has
 * none to say: it waits for its event), then each warning as a note, but the self-trigger one,
 * which `loopNotes()` says in words.
 */
function dryNotes(dry: DryRun, clock: (at: Date) => string, loops: readonly string[]): string[] {
  const { trigger, verdict } = dry
  const out: string[] = []
  // Why it wouldn't run, unless a problem the item shows already says it.
  const why = verdict.fires || dry.problems.length > 0 ? null : (verdict.reason ?? null)
  if (trigger.next === null) out.push(`Next run: none, ${why ?? 'it has no next time'}`)
  else if (trigger.next !== undefined) {
    const when = clock(new Date(trigger.next))
    // No portal is asked for the card (ADR-0088): it runs then only if its check holds then.
    const asks = verdict.checks === 'unasked' && why === null ? ', if what it asks holds then' : ''
    out.push(`Next run: ${when}${asks}${why === null ? '' : `; it would not run then: ${why}`}`)
  }
  for (const w of verdict.warnings) {
    if (!loops.includes(w)) out.push(`Note: ${w}${/[.!?]$/.test(w) ? '' : '.'}`)
  }
  return out
}

/**
 * A choice param's choices from its read-only action, as the hub's Automations page reads them
 * (the action with no input, ADR-0036's read of a portal's own list): a refusal throws.
 */
export async function readChoices(
  host: Pick<PluginHost, 'call'>,
  action: string,
): Promise<{ id: string; label: string }[]> {
  const out = await host.call(
    action,
    {},
    {
      via: 'assistant',
      caller: { kind: 'assistant', id: 'automations' },
    },
  )
  if (!out.ok) throw new ActionError(out.error, out.message ?? 'The list could not be read.')
  return AutomationChoices.parse(out.output).choices
}

/** Whether a choice param's action may be asked for its choices: as the engine checks it. */
function readsChoices(targets: Targets, from: string): boolean {
  const action = targets.action(from)
  if (action === undefined || refusedAction(action, from) !== null) return false
  return !action.contract.mutates && action.contract.input.safeParse({}).success
}

/**
 * Whether an action is a list a choice param may name (#1352): read as the engine reads a
 * param's `from`, and answering `{ choices }` (its output needs that field and takes an empty one).
 */
export function isChoicesAction(targets: Targets, name: string): boolean {
  const output = targets.action(name)?.contract.output
  return (
    readsChoices(targets, name) &&
    output !== undefined &&
    output.safeParse({ choices: [] }).success &&
    !output.safeParse({}).success
  )
}

/**
 * Each choice param's value by its label (#1351), read from its action as the hub reads it,
 * once per action. A read that fails, or a value its list doesn't have, shows the id.
 */
async function choiceLabels(
  deps: AutomationChanges,
  targets: Targets,
  spec: AutomationSpec,
  values: Readonly<Record<string, unknown>>,
): Promise<Map<string, string>> {
  const read = deps.choices
  const out = new Map<string, string>()
  if (read === undefined) return out
  const asked = Object.entries(spec.params).flatMap(([name, p]) => {
    const id = values[name]
    return p.type === 'choice' && typeof id === 'string' && readsChoices(targets, p.from)
      ? [{ name, from: p.from, id }]
      : []
  })
  const froms = [...new Set(asked.map((a) => a.from))]
  const lists = await Promise.all(
    froms.map(async (from) => {
      try {
        return await read(from)
      } catch (err) {
        // The action and the error's name only: a message could quote the list.
        deps.log.info({ action: from, error: (err as Error).name }, 'a choice list was not read')
        return []
      }
    }),
  )
  const by = new Map(froms.map((from, i) => [from, lists[i] ?? []]))
  for (const a of asked) {
    const label = by.get(a.from)?.find((c) => c.id === a.id)?.label
    if (label !== undefined) out.set(a.name, label)
  }
  return out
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
  // No portal is asked for Silas (ADR-0088): what a check would answer never reaches the model.
  const asks = verdict.checks === 'unasked' ? ', if what it asks holds then' : ''
  if (trigger.next !== undefined && trigger.next !== null) {
    const when = clock(new Date(trigger.next))
    return verdict.fires
      ? `it would next run at ${when}${asks}.${notes}`
      : `at its next time (${when}) it would not run: ${verdict.reason ?? 'unknown'}.${notes}`
  }
  return verdict.fires
    ? `it would run now${asks}.${notes}`
    : `it would not run now: ${verdict.reason ?? 'unknown'}.${notes}`
}

/**
 * The params a change would run with (#1351): the owner's saved values of the automation it
 * replaces that still fit the new spec, as `engine.edit()` keeps them; none for a new one, whose
 * values are its defaults.
 */
async function keptOf(
  engine: ChangeEngine,
  spec: unknown,
  replaces: string | undefined,
): Promise<Record<string, unknown>> {
  if (replaces === undefined) return {}
  const parsed = AutomationSpec.safeParse(spec)
  if (!parsed.success) return {}
  return keptParams(parsed.data, (await engine.get(replaces))?.params ?? {})
}

/**
 * The engine's check and dry run of an unsaved spec, its words (#1351) and what its calls still
 * need. `replaces`: the id of the owner's own it changes, which keeps its switch and the owner's
 * values that still fit, so the words and the dry run read the values its Save runs with. No AI.
 */
export async function previewOf(
  deps: AutomationChanges,
  spec: unknown,
  opts: { replaces?: string } = {},
): Promise<Preview> {
  const engine = engineOf(deps)
  const kept = await keptOf(engine, spec, opts.replaces)
  let dry: DryRun
  try {
    dry = await engine.dryRun({ spec, params: kept })
  } catch (err) {
    if (!(err instanceof AutomationError)) throw err
    const problems = [...err.problems]
    return { summary: null, dryRun: null, needs: [], problems, parts: [], notes: [], okBox: null }
  }
  // The dry run read it, so it parses.
  const parsed = AutomationSpec.parse(spec)
  const { targets } = engine
  // A key its action would drop unread is a problem for whoever writes the spec (#1417).
  const problems = [...dry.problems, ...strayInputs(parsed, targets)]
  const needs: Need[] = []
  if (problems.length === 0) {
    for (const a of parsed.actions) {
      if (!('call' in a) || needs.some((n) => n.action === a.call)) continue
      const may = await deps.mayFor(a.call)
      if (may !== 'auto') needs.push({ action: a.call, may, step: needStep(a.call, may) })
    }
  }
  // The values a Save would run with: a new one's defaults, a change's kept values over them.
  const { values } = effectiveParams(parsed, kept)
  const choices = await choiceLabels(deps, targets, parsed, values)
  const portalName = deps.portalName ?? ((id: string) => id)
  // One line for the one step, however many of its calls ask first (a lock and its unlock).
  const needLines = [
    ...new Set(needs.map((n) => needLine(n, targets, opts.replaces === undefined))),
  ]
  return {
    summary: summarize(parsed, targets),
    dryRun: dryLine(dry, deps.clock),
    needs,
    problems,
    parts: partLines(parsed, targets, { values, choices }),
    notes: [
      ...dryNotes(dry, deps.clock, loopWarnings(parsed)),
      ...loopNotes(parsed, portalName),
      ...needLines,
    ],
    okBox: okBoxOf(needs, needLines, targets, problems.length > 0),
  }
}

/**
 * The "Without asking" box (ADR-0082 decision 5), or null: only for calls that are `ask`, none
 * `never` (the OK never lifts a Never), and a spec with no problems. Its words name each such
 * action by its label, in lower case.
 */
function okBoxOf(
  needs: readonly Need[],
  needLines: readonly string[],
  targets: Targets,
  problems: boolean,
): Preview['okBox'] {
  if (problems || needs.length === 0 || needs.some((n) => n.may !== 'ask')) return null
  const labels = needs.map((n) => actionName(n.action, targets.action(n.action)?.contract.label))
  return {
    text: `Without asking: this automation may ${labels.join(' and ')} by itself.`,
    hides: [...needLines],
  }
}

/** Whether a Save may give the OK (ADR-0082): every call that isn't `auto` is `ask`. */
const okLifts = (needs: readonly Need[]): boolean =>
  needs.length > 0 && needs.every((n) => n.may === 'ask')

/** `previewOf`'s option for a change of the automation `target` names; none for a new one. */
const replacing = (target: { id: string } | undefined): { replaces?: string } =>
  target === undefined ? {} : { replaces: target.id }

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

/**
 * What a waiting change rests on: the title, the spec and the owner's own values as the card
 * read them, so a value changed in the hub before the press reads as stale (ADR-0082: the OK is
 * for the values the card showed).
 */
const stampOf = (v: AutomationView): string => JSON.stringify([v.title, v.spec, v.params])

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

/** Where a saved automation lives (#1352): the last words of every saved line. */
export const WHERE_SAVED = "Find it on the hub's Automations page."

/** The one step the owner takes after a Save for an `ask` call (#1352): its own switch. */
const SWITCH_STEP = `Switch on "Runs without asking" for it on the hub's Automations page.`

const savedLine = (title: string, on: boolean, why: string | null, needs: readonly Need[]) => {
  // One way (#1352): the automation's own switch; a Never call has none, and `why` says so.
  const step = needs.some((n) => n.may === 'ask') ? SWITCH_STEP : undefined
  if (on) {
    return step === undefined
      ? `Saved: ${title}. It is on. ${WHERE_SAVED}`
      : `Saved: ${title}. It is on, but it won't write until you switch on "Runs without asking" for it on the hub's Automations page.`
  }
  // The step names the page, and says why it is off: no dotted id reaches the owner (#812).
  if (step !== undefined) return `Saved, switched off: ${title}. ${step}`
  return `Saved, switched off: ${title}. ${why ?? 'It is switched off'}. ${WHERE_SAVED}`
}

/** The saved line of one the owner's OK switched on (ADR-0082). */
const okLine = (title: string): string =>
  `Saved: ${title}. It is on and runs without asking. ${WHERE_SAVED}`

/**
 * Switches on one the owner's OK was just given, unless something else stops it: answers the
 * view and why it is still off, or null.
 */
async function switchOn(
  engine: ChangeEngine,
  view: AutomationView,
): Promise<{ view: AutomationView; why: string | null }> {
  if (view.on) return { view, why: null }
  try {
    return { view: await engine.edit(view.id, { on: true }), why: null }
  } catch (err) {
    const why = refusal(err)
    if (why === null) throw err
    return { view, why }
  }
}

/**
 * Applies a change on the owner's press: checks again and writes once. A new automation is the
 * owner's own (`source: 'owner'`), on when it can run and every call is `auto`, else off with the
 * reason. A changed one keeps its switch unless the new spec can't run. Never throws for what the
 * engine refuses: the refusal is the answer.
 *
 * `ok` (ADR-0082): the owner ticked "Without asking" on the item and pressed the desktop list's
 * Save. Only `automationPlanHooks().apply` passes it, from `Plans.run()`'s `ok`, and never for an
 * item marked outside; Telegram's Confirm, the hub's question and a proposal never do. With it,
 * and every call that isn't `auto` set to `ask`, the automation is saved, given the OK and then
 * switched on. A change saved without it has its OK taken away first, so none is carried over.
 */
export async function applyChange(
  deps: AutomationChanges,
  raw: unknown,
  opts: { ok?: boolean } = {},
): Promise<PlanApplied> {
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
    const preview = await previewOf(deps, spec, replacing(change.replaces))
    if (preview.problems.length > 0 || preview.summary === null) {
      return { ok: false, message: `Can't be saved: ${preview.problems.join('; ')}` }
    }
    const need = preview.needs[0]
    // The OK lifts `ask` only: a call set to Never still can't run, so nothing is given for it.
    const ok = opts.ok === true && okLifts(preview.needs)
    if (change.replaces !== undefined) {
      const { id } = change.replaces
      // A change never carries the OK over (ADR-0082), even one that left the stamp the same:
      // taken away before the edit, and given again only for a ticked Save.
      await engine.takeOk(id, 'replaced')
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
      if (ok && why === null) {
        ;({ view, why } = await switchOn(engine, await engine.giveOk(id, 'desktop')))
      }
      deps.log.info(
        { automation: id, op: 'replace', on: view.on, ok },
        'automation changed on a press',
      )
      return {
        ok: true,
        message:
          ok && view.on
            ? okLine(title)
            : savedLine(title, view.on, why ?? view.reason, preview.needs),
        note: view.on ? 'changed, it is on' : 'changed, it is off',
      }
    }
    const slug = await freeSlug(engine)
    let why = need === undefined ? null : `"${need.action}" is set to ${need.may}`
    let view: AutomationView
    if (ok) {
      // Made off, given the OK, then switched on: it never runs a moment asking or unasked.
      const made = await engine.create({ slug, title, spec, on: false, source: 'owner' })
      ;({ view, why } = await switchOn(engine, await engine.giveOk(made.id, 'desktop')))
      deps.log.info(
        { automation: view.id, op: 'save', on: view.on, ok: true },
        'automation saved on a press',
      )
      return {
        ok: true,
        message: view.on
          ? okLine(title)
          : `Saved, switched off: ${title}. ${why ?? 'It is switched off'}. ${WHERE_SAVED}`,
        note: view.on ? 'saved, it is on and runs without asking' : 'saved, it is off',
      }
    }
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
      message: savedLine(title, view.on, why, preview.needs),
      note: view.on ? 'saved, it is on' : 'saved, it is off',
    }
  } catch (err) {
    const refused = refusal(err)
    if (refused === null) throw err
    return { ok: false, message: `Can't be saved: ${refused}` }
  }
}

const REMOVE_DETAIL = 'It stops running and its run history goes. This can’t be undone.'

/** The heading of a change (#1351): what it does, and to which automation by its title. */
const headingOf = (change: Change): string =>
  change.op === 'remove'
    ? `Remove automation ${String(change.target.n)}: ${change.target.title}`
    : change.replaces === undefined
      ? `New automation: ${change.title}`
      : `Change automation ${String(change.replaces.n)}: ${change.title}`

/**
 * A change in the words a question shows (#1351): its heading, the spec's parts in words (the
 * lines a list's item shows, every value in them) and, muted, the lines under them.
 */
function describe(
  change: Change,
  preview: Preview | null,
): { title: string; change: string; detail: string } {
  if (change.op === 'remove') {
    return {
      title: `Remove automation ${String(change.target.n)}`,
      change: change.target.title,
      detail: REMOVE_DETAIL,
    }
  }
  const replaced =
    change.replaces === undefined
      ? []
      : [`Replaces automation ${String(change.replaces.n)}: ${change.replaces.title}`]
  const parts = preview?.parts ?? []
  return {
    title: headingOf(change),
    change: [...replaced, ...(parts.length === 0 ? [change.title] : parts)].join('\n'),
    // Never empty: a door draws the muted line whatever it holds.
    detail: (preview?.notes.length ? preview.notes : [UNSAVED_LINE]).join('\n'),
  }
}

const UNSAVED_LINE = 'Nothing is saved until Confirm.'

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
      hub: async (payload) => {
        const change = Change.parse(payload)
        const d = describe(change, null)
        if (change.op === 'remove') return { title: d.title, change: d.change }
        // The parts in words again, from the spec and the contracts alone (no AI), with the
        // values its Confirm runs with (a change's kept ones), so the hub's press is made on
        // what would run.
        const spec = AutomationSpec.safeParse(change.spec)
        if (!spec.success || deps.engine() === undefined) {
          const exact = spec.success ? ` · ${exactLines(spec.data).join(' · ')}` : ''
          return { title: d.title, change: `${d.change}${exact}` }
        }
        const preview = await previewOf(deps, change.spec, replacing(change.replaces))
        return { title: d.title, change: preview.parts.join(' · ') }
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
    preview = await previewOf(deps, change.spec, replacing(change.replaces))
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
  // The step itself is for Silas alone (#1351): the card says where, in the owner's words.
  const steps = (preview?.needs ?? []).map((n) => ` It needs: ${n.step}`).join('')
  return {
    preview: `${d.title}.\n${d.change}\n${d.detail}${steps}${off} Nothing is saved yet: only when the owner presses Confirm within 10 minutes.`,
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
  /** What a call rests on as it joins the list: the automation it names, as it is now. */
  const pinOf = async (h: ChangeInput): Promise<Target | { problem: string } | undefined> => {
    const n = h.action === 'remove' ? h.n : h.replaces
    if (n === undefined) return undefined
    try {
      return await targetOf(engineOf(deps), n)
    } catch (err) {
      if (!(err instanceof ActionError)) throw err
      return { problem: err.message }
    }
  }
  /** The call's picture and what its calls need, from the stored input and what was pinned. */
  const picture = async (
    h: ChangeInput,
    target: Target | undefined,
  ): Promise<{ text: PlanText; needs: Need[] }> => {
    if (h.action === 'remove') {
      if (target === undefined) return { text: { lines: [], problem: AUTOMATION_STALE }, needs: [] }
      const title = headingOf({ op: 'remove', target })
      return { text: { title, whole: true, lines: [REMOVE_DETAIL] }, needs: [] }
    }
    if (h.replaces !== undefined && target === undefined) {
      return { text: { lines: [], problem: AUTOMATION_STALE }, needs: [] }
    }
    const preview = await previewOf(deps, readSpec(h.spec), replacing(target))
    const title = headingOf({
      op: 'save',
      title: h.title,
      spec: null,
      ...(target === undefined ? {} : { replaces: target }),
    })
    const lines = [
      ...(target === undefined ? [] : [`Replaces automation ${String(target.n)}: ${target.title}`]),
      ...preview.parts,
      ...preview.notes,
    ]
    // The lines hold every value a Save runs (a part the words don't hold keeps its JSON), and
    // the heading its title: the input's rows would say it all again.
    // The "Without asking" box, never ticked here (ADR-0082 decision 5): the desktop draws it
    // unticked, and only the owner's tick puts the item in the Save's `ok`.
    const okBox = preview.okBox === null ? {} : { okBox: preview.okBox }
    const text: PlanText =
      preview.problems.length === 0
        ? { title, whole: true, lines, ...okBox }
        : { title, lines, problem: `Can't be saved: ${preview.problems.join('; ')}` }
    return { text, needs: preview.needs }
  }
  return {
    owns: (name, input) => held(name, input) !== null,
    // A save whose spec has problems, or a change or removal that names no automation of the
    // owner's own, never joins a list (#1352): Silas is told why at the call.
    refuse: async (name, input) => {
      const h = held(name, input)
      if (h === null) return null
      try {
        const pin = await pinOf(h)
        if (pin !== undefined && 'problem' in pin) return pin.problem
        if (h.action === 'remove') return null
        const preview = await previewOf(deps, readSpec(h.spec), replacing(pin))
        return preview.problems.length === 0
          ? null
          : `Can't be saved: ${preview.problems.join('; ')}`
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        return `Can't be saved: ${err.message}`
      }
    },
    pin: async (name, input) => {
      const h = held(name, input)
      return h === null ? undefined : await pinOf(h)
    },
    show: async (name, input, pin): Promise<PlanText | null> => {
      const h = held(name, input)
      if (h === null) return null
      const { target, problem } = pinned(pin)
      if (problem !== undefined) return { lines: [], problem }
      try {
        return (await picture(h, target)).text
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        return { lines: [], problem: `Can't be saved: ${err.message}` }
      }
    },
    // What Silas is told of the held call (#1352): the card's heading and lines, and each step
    // only the owner takes, so the answer needs no draft and no second read.
    told: async (name, input) => {
      const h = held(name, input)
      if (h === null) return null
      const { target, problem } = pinned(await pinOf(h))
      if (problem !== undefined) return null
      try {
        const { text, needs } = await picture(h, target)
        return {
          ...(text.title === undefined ? {} : { title: text.title }),
          lines: text.lines,
          ...(text.problem === undefined ? {} : { problem: text.problem }),
          ...(needs.length === 0 ? {} : { needs }),
        }
      } catch (err) {
        if (!(err instanceof ActionError)) throw err
        return null
      }
    },
    // `ok` is the plan's own word (Plans.#execute): the item was ticked "Without asking" on the
    // desktop's Save and isn't marked outside. A remove has nothing to give it to.
    apply: async (name, input, pin, _signal, how) => {
      const h = held(name, input)
      if (h === null) return undefined
      const { target, problem } = pinned(pin)
      if (problem !== undefined) return { ok: false, message: problem }
      const names = h.action === 'remove' || h.replaces !== undefined
      if (names && target === undefined) return { ok: false, message: AUTOMATION_STALE }
      const ok = h.action === 'save' && how?.ok === true
      return await applyChange(deps, await changeOf(deps, h, target), { ok })
    },
  }
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
