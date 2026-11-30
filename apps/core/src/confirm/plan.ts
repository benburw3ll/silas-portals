// A chat's open plan (ADR-0049, ADR-0050; #975, #999): the calls its plan turns held, kept as a
// question of the kind `plan` until the owner's Save. A chat (a channel and its chat id) has at
// most one waiting. A later turn adds to it, and Silas takes items out of it when the owner says
// so; each change stores the list as a new row and retires the old one (`replaced`), so a row's
// calls never change and a press names exactly the list it was drawn from. Items keep their
// numbers for the plan's life. Each plan turn renews its time.
//
// Save runs the items the owner kept, in the order Silas asked, through the plugin host with no
// AI; each is checked again as it runs (its contract, its portal still on, `may` not `never`).
// The press claims the row once, within its time, as every question's does, so a plan runs once
// and an item left out never runs. What is shown is what runs: the items are the stored calls,
// never Silas's words. The desktop prompt presses through its routes; a Telegram chat presses
// core's question buttons, which claim the row and hand it here (`pressed`).
//
// An item says in words what it would change, beside the input that runs: its portal's own line
// (#992) or core's picture. A line that says every word and number of the input stands alone
// (#1117: "Tick Food A"), and a Save's result is the action's own line for what it did ("Ticked
// Food A"), so neither the list nor the chat's note shows an action's name or raw input. A rule's
// change and an automation's are core's own calls (`PlanOwn`, #293, #1054): the Save applies
// them itself, so it is their one OK.
//
// Logs hold the plan's id, the actions' names, counts and times: never an input or a result.
import type { May } from '@silas/sdk'
import { ActionError, ownerOf } from '@silas/sdk'
import { z } from 'zod'
import type { HeldCall } from '../assistant/loop.ts'
import { OUTSIDE_NOTE } from '../assistant/outside.ts'
import type { MayTrust } from '../coach/trust.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { CONFIRM_TTL_MS, ConfirmStore, type ConfirmRow } from './store.ts'

export const PLAN_KIND = 'plan'

/** The most items a plan may hold; a turn holds far fewer (six rounds of tool calls). */
export const MAX_PLAN_ITEMS = 100

/** How much of an item's input a line shows (Silas's list, a Telegram list). */
export const PLAN_INPUT_CHARS = 200

/** The chat a plan belongs to: the door's channel and its chat id. */
export interface PlanChat {
  channel: string
  chat: string
}

const Call = z.object({
  /** Its number, kept for the plan's whole life: one taken out is never given again. */
  n: z.int().min(1),
  action: z.string(),
  label: z.string(),
  input: z.unknown(),
  /** It ran in the turn that opened the plan (Telegram's first change): shown, never run again. */
  done: z.literal(true).optional(),
  /** What one of core's own calls rested on as it joined the list (`PlanOwn.pin`). */
  pin: z.unknown().optional(),
  /** It may come from text the owner didn't type (#306, `HeldCall.outside`): the list marks it. */
  outside: z.literal(true).optional(),
})
type Call = z.output<typeof Call>

const Payload = z.object({
  channel: z.string(),
  chat: z.string(),
  /** The number the next new item gets. */
  next: z.int().min(1),
  calls: z.array(Call),
  /** The Telegram message that shows the list, once it was sent; no press reads it. */
  msg: z.int().optional(),
})
type Payload = z.output<typeof Payload>

/** One entry of a plan as a door shows it. `input` is exactly what will run. */
export const PlanItemShape = z.object({
  /** Its number in the plan, from 1, in the order Silas asked; a gap is an item taken out. */
  n: z.int(),
  /** The portal's id, or "assistant" for one of Silas's own tools. */
  portal: z.string(),
  portalName: z.string(),
  action: z.string(),
  label: z.string(),
  input: z.unknown(),
  /**
   * The portal's own line for what the input would change (#992: a task's title for an input that
   * is only its id); absent when the action has none. It never replaces the input.
   */
  line: z.string().optional(),
  /**
   * The line says every word and number of the input (#1117, `lineCovers`), so a door may show
   * the line alone; absent when there is no line or the input holds more than it says.
   */
  covers: z.literal(true).optional(),
  /**
   * Core's picture of what the input would do, for an action whose input alone reads badly
   * (#977: the desktop's tiles with what is new and what goes; #293, #1054: a `PlanText`);
   * absent for every other.
   */
  show: z.unknown().optional(),
  /** It already ran, before the list was made; a Save leaves it alone. */
  done: z.literal(true).optional(),
  /**
   * It may come from text the owner didn't type (#306): Silas asked for it in a turn that read
   * some, or while the chat's memory held some and the owner's words didn't name it. Every door
   * marks it (OUTSIDE_MARK) and shows its input whole, so the owner sees it before a Save runs it.
   */
  outside: z.literal(true).optional(),
})
export type PlanItem = z.output<typeof PlanItemShape>

export const PlanShape = z.object({
  id: z.int(),
  /** When a Save stops counting, as an ISO time. */
  expires: z.string(),
  items: z.array(PlanItemShape),
  /** A Telegram chat's plan: the message that shows it, once sent. */
  msg: z.int().optional(),
})
export type Plan = z.output<typeof PlanShape>

/** What one kept item came to. */
export interface PlanResult {
  n: number
  ok: boolean
  /** "Done", or the failure in plain words. */
  message: string
}

/** Why a press ran nothing. */
export class PlanError extends Error {
  override name = 'PlanError'
  readonly code: 'unknown_plan' | 'expired' | 'not_pending' | 'bad_keep' | 'changed'
  constructor(code: PlanError['code']) {
    super(code)
    this.code = code
  }
}

export const DONE_LINE = 'Done'
export const NEVER_LINE = 'Not run: you set this to Never.'
/** A save of core's own that failed where it can't be told whether the write landed. */
export const UNSURE_LINE =
  'Failed, and it may have been saved all the same: check before asking again.'

/** How long a portal's line for an item may be (#992). */
export const PLAN_LINE_CHARS = 200

/**
 * Core's picture of one of its own held calls in words (#293, #1054): what the call would change,
 * line by line, or why it can't be saved. Built by core from the stored input and what was
 * pinned, never from Silas's words.
 */
export const PlanText = z.object({
  /** The item's heading in place of the action's label (#1351): "New automation: <title>". */
  title: z.string().optional(),
  /**
   * The lines say every word and number the input holds that a Save runs (#1351), so a door
   * draws no raw rows of it, unless the item is marked `outside`, which always shows them.
   */
  whole: z.literal(true).optional(),
  lines: z.array(z.string()),
  problem: z.string().optional(),
  /**
   * The "Without asking" box (ADR-0082 decision 5): its words, and the lines a tick makes untrue
   * (a need's "Saved switched off"). Drawn unticked; never for an item marked outside, which a
   * Save never gives the OK to whatever its request says.
   */
  okBox: z.object({ text: z.string(), hides: z.array(z.string()) }).optional(),
})
export type PlanText = z.output<typeof PlanText>

/** What a Save of one of core's own calls came to; `note` is for the chat's memory. */
export interface PlanApplied {
  ok: boolean
  message: string
  note?: string
}

/**
 * Core's own held calls that a Save applies itself (#293, #1054): a rule's change and an
 * automation's are standing changes whose tools ask with a question of their own. In a plan the
 * owner's Save is that one OK, and an action can't see its caller, so the Save reaches them here
 * and never through the plugin host, where the question would come back a second time.
 */
export interface PlanOwn {
  /** Whether the call is one of these: its Save is `apply`, never the plugin host. */
  owns: (action: string, input: unknown) => boolean
  /**
   * Why the call can't join a list (#1352: a save whose spec has problems, a change or a removal
   * that names no automation of the owner's), asked as the turn holds it and again before `pin`;
   * null when it may. A call it refuses is answered with the reason and joins no list.
   */
  refuse?: (action: string, input: unknown) => Promise<string | null>
  /**
   * What Silas is told of the held call beside `held: true` (#1352): the item's heading and
   * lines and the steps only the owner takes; null for nothing more.
   */
  told?: (action: string, input: unknown) => Promise<Record<string, unknown> | null>
  /**
   * What the call rests on as it joins the list (the rule as it reads, the automation it
   * replaces), kept with it; undefined when the call is none of these.
   */
  pin: (action: string, input: unknown) => Promise<unknown>
  /** The picture from the input and what was pinned; null when the call is none of these. */
  show: (action: string, input: unknown, pin: unknown) => Promise<PlanText | null>
  /**
   * Applies the call as the owner's Save, after checking that what was pinned still holds;
   * undefined when the call is none of these, and it runs through the plugin host as ever.
   * `how.ok` (ADR-0082): the owner ticked its "Without asking" box on the desktop's Save, and
   * the item isn't marked outside; false for every other press.
   */
  apply: (
    action: string,
    input: unknown,
    pin: unknown,
    signal: AbortSignal,
    how?: { ok: boolean },
  ) => Promise<PlanApplied | undefined>
}

/**
 * The words and numbers of an input, as a door would have to show them (#1117): every text and
 * number at any depth but an op's name (`op`), which the line's verb says. Booleans and nulls say
 * nothing on their own.
 */
export const inputValues = (input: unknown, key = ''): string[] => {
  if (typeof input === 'string') return key === 'op' ? [] : [input]
  if (typeof input === 'number') return [String(input)]
  if (Array.isArray(input)) return input.flatMap((v) => inputValues(v))
  if (typeof input === 'object' && input !== null) {
    return Object.entries(input).flatMap(([k, v]) => inputValues(v, k))
  }
  return []
}

/**
 * Whether a portal's line says everything its input holds (#1117): each text and number of the
 * input is in the line, in any case. Then the line alone is what will run, in words; otherwise a
 * door shows the input beside it, as ever (ADR-0050 decision 2).
 */
export function lineCovers(line: string, input: unknown): boolean {
  const said = line.toLowerCase()
  return inputValues(input).every((v) => said.includes(v.trim().toLowerCase()))
}

/**
 * An item in words: core's heading for one of its own (#1351), else its portal's line when it
 * has one, else the action's label.
 */
export const itemWords = (item: Pick<PlanItem, 'line' | 'label'> & { show?: unknown }): string =>
  PlanText.safeParse(item.show).data?.title ?? item.line ?? item.label

/**
 * An input as words for a list (#1117): "field: value" for a flat input, JSON for a nested one,
 * cut at `max`; '' for an empty one.
 */
export function inputText(input: unknown, max = PLAN_INPUT_CHARS): string {
  const flat =
    typeof input === 'object' &&
    input !== null &&
    !Array.isArray(input) &&
    Object.values(input).every((v) => v === null || typeof v !== 'object')
  const text = flat
    ? Object.entries(input)
        .map(([k, v]) => `${k}: ${String(v)}`)
        .join(', ')
    : JSON.stringify(input ?? {})
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * An item on one line, for Silas's own read of the list: its number, portal and words, then its
 * input unless the line says it all.
 */
export function planLine(item: PlanItem, max = PLAN_INPUT_CHARS): string {
  const input = item.covers === true ? '' : inputText(item.input, max)
  const mark = item.outside === true ? ` [${OUTSIDE_NOTE}]` : ''
  return `${String(item.n)}. ${item.portalName} · ${itemWords(item)}${input === '' ? '' : ` (${input})`}${mark}`
}

/** What `edit` takes: the tool's input (`assistant.planEdit`). */
export interface PlanEdit {
  drop?: readonly number[] | undefined
  clear?: boolean | undefined
}

export interface PlanDeps {
  db: Db
  host: Pick<PluginHost, 'call' | 'action' | 'watched'>
  /** What the owner lets the action do now (ADR-0025); a stored tool switch-off is `never`. */
  may: (action: string) => Promise<May>
  /** The name the owner knows an action's portal by; Silas's own tools are under its name. */
  portalName: (portal: string) => string
  log: Logger
  now?: () => Date
  /** Counts the owner's Save and Cancel per action (#515); none without it. */
  trust?: Pick<MayTrust, 'answered'>
  /**
   * Told what a Save ran or that the owner cancelled, in core's words, one line per item, for
   * the chat's memory (labels and outcomes, never an input); never throws.
   */
  noted?: (chat: PlanChat, what: 'saved' | 'cancelled', lines: readonly string[]) => Promise<void>
  /** A line about one action's result for `noted`, when the next turn needs more than "done". */
  remember?: (action: string, output: unknown) => string | null
  /** Core's picture of a held call for the checklist (`PlanItem.show`); null for none. */
  show?: (action: string, input: unknown) => Promise<unknown>
  /** The portal's own line for a held call (`PlanItem.line`, #992); null for none. */
  describe?: (action: string, input: unknown) => Promise<string | null>
  /** Core's own held calls, which a Save applies itself (#293, #1054). */
  own?: PlanOwn
  /**
   * Told what became of a plan, by its row id (#1200): the turns that joined it keep the answer.
   * A failure is logged by its name and never stops a Save.
   */
  settled?: (plan: number, answer: 'saved' | 'cancel' | 'plan-cancelled') => Promise<void>
}

/** Several parts' own calls as one: the first part that knows a call answers for it. */
export function ownOf(...parts: readonly PlanOwn[]): PlanOwn {
  const owner = (action: string, input: unknown) => parts.find((p) => p.owns(action, input))
  return {
    owns: (action, input) => parts.some((p) => p.owns(action, input)),
    refuse: async (action, input) => (await owner(action, input)?.refuse?.(action, input)) ?? null,
    told: async (action, input) => (await owner(action, input)?.told?.(action, input)) ?? null,
    pin: async (action, input) => {
      for (const p of parts) {
        const pin = await p.pin(action, input)
        if (pin !== undefined) return pin
      }
      return undefined
    },
    show: async (action, input, pin) => {
      for (const p of parts) {
        const show = await p.show(action, input, pin)
        if (show !== null) return show
      }
      return null
    },
    apply: async (action, input, pin, signal, how) => {
      for (const p of parts) {
        const applied = await p.apply(action, input, pin, signal, how)
        if (applied !== undefined) return applied
      }
      return undefined
    },
  }
}

/** Core's picture with no "Without asking" box (ADR-0082): for an item marked outside. */
function withoutOkBox(text: PlanText): PlanText {
  const rest = { ...text }
  delete rest.okBox
  return rest
}

/** One line of at most PLAN_LINE_CHARS, with no angle brackets; '' for none. */
const lineOf = (s: string | null | undefined): string => {
  const one = (s ?? '')
    .replace(/[<>]/g, (c) => (c === '<' ? '‹' : '›'))
    .replace(/\s+/g, ' ')
    .trim()
  return one.length > PLAN_LINE_CHARS ? `${one.slice(0, PLAN_LINE_CHARS - 1)}…` : one
}

/**
 * The action's own line for what it did (#1117): the `result` text an output carries ("Ticked
 * Food A for Mon …"), as one line; null for an output without one.
 */
const resultLine = (output: unknown): string | null => {
  const result =
    typeof output === 'object' && output !== null && 'result' in output ? output.result : null
  const line = typeof result === 'string' ? lineOf(result) : ''
  return line === '' ? null : line
}

/**
 * Whether the owner's Save or Cancel of an item counts toward its action's trust (#515). One
 * that may come from text the owner didn't type never does (#306): the answer is about where the
 * words came from, not about the action.
 */
const counts = (c: Call): boolean => c.outside !== true

const sameChat = (p: Payload, chat: PlanChat): boolean =>
  p.channel === chat.channel && p.chat === chat.chat

const sameCall = (a: { action: string; input: unknown }, b: HeldCall): boolean =>
  a.action === b.action && JSON.stringify(a.input) === JSON.stringify(b.input)

export class Plans {
  readonly #store: ConfirmStore
  readonly #deps: PlanDeps
  readonly #log: Logger
  readonly #now: () => Date

  constructor(deps: PlanDeps) {
    this.#store = new ConfirmStore(deps.db)
    this.#deps = deps
    this.#log = deps.log.child({ component: 'plan' })
    this.#now = deps.now ?? (() => new Date())
  }

  /** Tells `settled` what became of a plan (#1200); never throws. */
  async #settle(id: number, answer: 'saved' | 'cancel' | 'plan-cancelled'): Promise<void> {
    try {
      await this.#deps.settled?.(id, answer)
    } catch (err) {
      // Its name only: a database error can quote the row it was writing.
      this.#log.warn({ id, error: (err as Error).name }, "could not keep a plan's answer")
    }
  }

  /** Why one of core's own calls can't join a list (#1352), or null; a check that fails is none. */
  async #refused(action: string, input: unknown): Promise<string | null> {
    try {
      return (await this.#deps.own?.refuse?.(action, input)) ?? null
    } catch (err) {
      // Its name only: the message could quote the input.
      this.#log.warn({ action, error: (err as Error).name }, 'a held call could not be checked')
      return null
    }
  }

  /**
   * What a call comes to as a turn holds it (#1352): one of core's own that can't join a list is
   * refused with why; else what Silas is told of it beside `held: true` (core's heading, lines
   * and needs), or null for nothing more. Nothing is stored here.
   */
  async held(
    action: string,
    input: unknown,
  ): Promise<{ refused: string } | { told: Record<string, unknown> } | null> {
    const refused = await this.#refused(action, input)
    if (refused !== null) return { refused }
    try {
      const told = (await this.#deps.own?.told?.(action, input)) ?? null
      return told === null ? null : { told }
    } catch (err) {
      this.#log.warn({ action, error: (err as Error).name }, 'a held call could not be described')
      return null
    }
  }

  /** A row's payload, when it is a plan's; a row from another build's shape is no plan. */
  #payload(row: ConfirmRow | undefined): Payload | undefined {
    if (row?.kind !== PLAN_KIND) return undefined
    try {
      const parsed = Payload.safeParse(JSON.parse(row.payload))
      return parsed.success ? parsed.data : undefined
    } catch {
      return undefined
    }
  }

  /** The chat's waiting row, the newest should a race have left two. */
  async #open(chat: PlanChat): Promise<{ row: ConfirmRow; payload: Payload } | null> {
    const rows = await this.#store.pendingOf([PLAN_KIND], this.#now())
    for (const row of rows.reverse()) {
      const payload = this.#payload(row)
      if (payload !== undefined && sameChat(payload, chat)) return { row, payload }
    }
    return null
  }

  /** The plan as a door shows it. A picture that can't be made leaves the item as its input. */
  async #plan(id: number, expires: string, payload: Payload): Promise<Plan> {
    const { own, show: other, describe } = this.#deps
    const none = (): null => null
    // Each item's picture and line are read at once: a slow hook holds only its own item back.
    const items = await Promise.all(
      payload.calls.map(async (c): Promise<PlanItem> => {
        const portal = ownerOf(c.action)
        const waits = c.done !== true
        const [mine, line] = await Promise.all([
          waits ? (own?.show(c.action, c.input, c.pin).catch(none) ?? null) : null,
          describe?.(c.action, c.input).catch(none) ?? null,
        ])
        const picture = mine ?? (waits ? await other?.(c.action, c.input).catch(none) : null)
        // An item that may come from text the owner didn't type gets no "Without asking" box
        // (ADR-0082 decision 5); its Save never gives the OK either (#execute).
        const show = c.outside === true && mine !== null ? withoutOkBox(mine) : picture
        const said = lineOf(line)
        return {
          n: c.n,
          portal,
          portalName: this.#deps.portalName(portal),
          action: c.action,
          label: c.label,
          input: c.input,
          ...(said === '' ? {} : { line: said }),
          ...(said !== '' && lineCovers(said, c.input) ? { covers: true as const } : {}),
          ...(show === undefined || show === null ? {} : { show }),
          ...(c.done === true ? { done: true as const } : {}),
          ...(c.outside === true ? { outside: true as const } : {}),
        }
      }),
    )
    return { id, expires, items, ...(payload.msg === undefined ? {} : { msg: payload.msg }) }
  }

  /** The chat's waiting plan, or null. Reading it renews nothing. */
  async open(chat: PlanChat): Promise<Plan | null> {
    const found = await this.#open(chat)
    return found === null ? null : await this.#plan(found.row.id, found.row.expires, found.payload)
  }

  /** Stores a list as a new row; the old one, if any, was retired by the caller. */
  async #keep(payload: Payload, why: string): Promise<Plan> {
    const now = this.#now()
    const id = await this.#store.create(PLAN_KIND, payload, now, CONFIRM_TTL_MS)
    // Names and counts only: the inputs are the owner's.
    this.#log.info(
      {
        id,
        channel: payload.channel,
        actions: payload.calls.filter((c) => c.done !== true).map((c) => c.action),
        items: payload.calls.length,
      },
      why,
    )
    return await this.#plan(id, new Date(now.getTime() + CONFIRM_TTL_MS).toISOString(), payload)
  }

  /**
   * A plan turn's end: its held calls join the chat's waiting plan, the same call once, or make a
   * new one; with a plan waiting and nothing new, its time is renewed. Nothing runs. `ran` are
   * the changes that ran before the turn began to hold (Telegram's first, ADR-0050): a new plan
   * shows them as done. Answers the plan as it stands (null when none waits) and how many calls a
   * full list could not take.
   */
  async add(
    chat: PlanChat,
    held: readonly HeldCall[],
    opts: { ran?: readonly HeldCall[] } = {},
  ): Promise<{ plan: Plan | null; skipped: number }> {
    const found = await this.#open(chat)
    const calls: Call[] = found === null ? [] : [...found.payload.calls]
    let next = found === null ? 1 : found.payload.next
    if (found === null && held.length > 0) {
      for (const r of opts.ran ?? []) {
        calls.push({ n: next++, action: r.action, label: r.label, input: r.input, done: true })
      }
    }
    let added = 0
    let skipped = 0
    let refused = 0
    for (const h of held) {
      if (calls.some((c) => c.done !== true && sameCall(c, h))) continue
      if (calls.length >= MAX_PLAN_ITEMS) {
        skipped++
        continue
      }
      // One of core's own calls that can't be saved joins no list (#1352): the turn told Silas.
      if ((await this.#refused(h.action, h.input)) !== null) {
        refused++
        continue
      }
      // What one of core's own calls rests on is kept with it, so its Save can tell a change.
      const pin = await this.#deps.own?.pin(h.action, h.input).catch(() => undefined)
      calls.push({
        n: next++,
        action: h.action,
        label: h.label,
        input: h.input,
        ...(pin === undefined ? {} : { pin }),
        ...(h.outside === true ? { outside: true as const } : {}),
      })
      added++
    }
    if (skipped > 0) this.#log.warn({ skipped }, 'a plan is full; held calls were left off it')
    if (refused > 0) this.#log.info({ refused }, 'held calls that cannot be saved joined no plan')
    if (found === null) {
      if (added === 0) return { plan: null, skipped }
      const plan = await this.#keep({ ...chat, next, calls }, 'a plan waits for Save')
      return { plan, skipped }
    }
    const now = this.#now()
    if (added === 0) {
      // The conversation goes on: the list keeps its row and gets its time again.
      const expires = await this.#store.extend(found.row.id, now)
      if (expires === undefined) return { plan: null, skipped }
      return { plan: await this.#plan(found.row.id, expires, found.payload), skipped }
    }
    const payload: Payload = { ...found.payload, next, calls }
    if ((await this.#store.claim(found.row.id, 'replaced', now)) === undefined) {
      // Saved, cancelled or out of time while the turn ran: what it held starts a list of its own.
      const fresh: Call[] = calls
        .filter((c) => !found.payload.calls.some((o) => o.n === c.n))
        .map((c, i) => ({ ...c, n: i + 1 }))
      const plan = await this.#keep(
        { ...chat, next: fresh.length + 1, calls: fresh },
        'a plan waits for Save',
      )
      return { plan, skipped }
    }
    return { plan: await this.#keep(payload, 'a plan grew'), skipped }
  }

  /**
   * Silas's change to the waiting list inside a plan turn (`assistant.planEdit`): takes items out
   * by number, or empties it. It never adds an item and never changes an input, and an item that
   * already ran stays. A number the list doesn't have refuses the whole call. An emptied list
   * ends the plan, and nothing on it runs.
   */
  async edit(chat: PlanChat, input: PlanEdit): Promise<{ dropped: number[]; list: string[] }> {
    const found = await this.#open(chat)
    if (found === null)
      throw new ActionError('no_list', 'No list is waiting: nothing to change.', 409)
    const waiting = found.payload.calls.filter((c) => c.done !== true)
    const drop = input.clear === true ? waiting.map((c) => c.n) : [...new Set(input.drop ?? [])]
    if (drop.length === 0 && input.clear !== true) {
      throw new ActionError('nothing_to_drop', 'Pass the numbers to take out, or clear: true.')
    }
    const missing = drop.filter((n) => !waiting.some((c) => c.n === n))
    if (missing.length > 0) {
      const has = waiting.map((c) => String(c.n)).join(', ')
      throw new ActionError(
        'no_such_item',
        `The list has no item ${missing.join(', ')} to take out. It has: ${has === '' ? 'none' : has}.`,
        409,
      )
    }
    const calls = found.payload.calls.filter((c) => !drop.includes(c.n))
    const left = calls.filter((c) => c.done !== true)
    const now = this.#now()
    const gone = await this.#store.claim(
      found.row.id,
      left.length === 0 ? 'cancelled' : 'replaced',
      now,
    )
    if (gone === undefined) {
      throw new ActionError(
        'no_list',
        'The list was just saved or cancelled: nothing to change.',
        409,
      )
    }
    if (left.length === 0) {
      this.#log.info({ id: found.row.id, dropped: drop.length }, 'a plan was emptied by talking')
      return { dropped: drop, list: [] }
    }
    const plan = await this.#keep({ ...found.payload, calls }, 'a plan shrank')
    return {
      dropped: drop,
      list: plan.items.filter((i) => i.done !== true).map((i) => planLine(i)),
    }
  }

  /** Whether a stored question is a plan of `chat`: asked before a press may claim it. */
  belongs(payload: unknown, chat: PlanChat): boolean {
    const parsed = Payload.safeParse(payload)
    return parsed.success && sameChat(parsed.data, chat)
  }

  /** Notes which Telegram message shows a waiting plan, so a later change edits it in place. */
  async sent(id: number, msg: number): Promise<void> {
    const payload = this.#payload(await this.#store.byId(id))
    if (payload === undefined) return
    await this.#store.setPayload(id, { ...payload, msg }, this.#now())
  }

  /** The plan's row for a press: its payload, when it is a plan of `only` (any chat's without). */
  async #found(id: number, only: PlanChat | undefined) {
    const row = await this.#store.byId(id)
    const payload = this.#payload(row)
    if (row === undefined || payload === undefined) return undefined
    return only !== undefined && !sameChat(payload, only) ? undefined : { row, payload }
  }

  /** Claims the plan for this press, or says why it can't be: gone, changed, used or out of time. */
  async #claim(id: number, state: 'done' | 'cancelled') {
    const row = await this.#store.claim(id, state, this.#now())
    if (row !== undefined) return row
    const again = await this.#store.byId(id)
    if (again === undefined) throw new PlanError('unknown_plan')
    if (again.state === 'replaced') throw new PlanError('changed')
    throw new PlanError(again.state === 'pending' ? 'expired' : 'not_pending')
  }

  /**
   * The owner's Save from a door that names what it keeps (the desktop): runs the items numbered
   * in `keep`, in the plan's order, once. A number the plan doesn't have, or one that already
   * ran, refuses the press before anything is claimed, so the plan still stands. `only`: the one
   * chat whose plan this door may press; another chat's is unknown to it.
   */
  async run(
    id: number,
    keep: readonly number[],
    signal: AbortSignal,
    only?: PlanChat,
    /**
     * The kept items whose "Without asking" box the owner ticked (ADR-0082): the desktop's Save
     * alone passes it (`POST /v1/commands/plan/:id/run`). A number not kept runs nothing, so it
     * gives nothing; an item marked outside never gets it (#execute).
     */
    ok: readonly number[] = [],
  ): Promise<PlanResult[]> {
    const found = await this.#found(id, only)
    if (found === undefined) throw new PlanError('unknown_plan')
    const waiting = found.payload.calls.filter((c) => c.done !== true)
    const kept = new Set(keep)
    if (kept.size === 0 || kept.size !== keep.length) throw new PlanError('bad_keep')
    for (const n of kept) {
      if (!waiting.some((c) => c.n === n)) throw new PlanError('bad_keep')
    }
    // A row's calls never change, so the claimed row holds what was read above; what runs is
    // the row this press claimed all the same.
    const claimed = this.#payload(await this.#claim(id, 'done')) ?? found.payload
    return await this.#execute(id, claimed, kept, signal, new Set(ok.filter((n) => kept.has(n))))
  }

  /**
   * A Save pressed on one of core's question buttons (Telegram), which claimed the row before it
   * came here: runs every item still waiting. Answers the plan beside the results, for the
   * message that replaces the list. A payload that is no plan of `chat` runs nothing.
   */
  async pressed(
    payload: unknown,
    chat: PlanChat,
    signal: AbortSignal,
    /** The question's row id, so the turns that joined it keep the Save (#1200). */
    id?: number,
  ): Promise<{ items: PlanItem[]; results: PlanResult[] } | null> {
    const parsed = Payload.safeParse(payload)
    if (!parsed.success || !sameChat(parsed.data, chat)) return null
    const kept = new Set(parsed.data.calls.filter((c) => c.done !== true).map((c) => c.n))
    const results = await this.#execute(id ?? null, parsed.data, kept, signal)
    return { items: (await this.#plan(0, '', parsed.data)).items, results }
  }

  /** Runs the kept items of a claimed plan, in order, and tells trust and the chat's memory. */
  async #execute(
    id: number | null,
    payload: Payload,
    kept: ReadonlySet<number>,
    signal: AbortSignal,
    /** The kept items the owner ticked "Without asking" for (ADR-0082); none from Telegram. */
    ok: ReadonlySet<number> = new Set(),
  ): Promise<PlanResult[]> {
    const t0 = performance.now()
    // The press is the owner's answer, whatever the items come to: kept first (#1200).
    if (id !== null) await this.#settle(id, 'saved')
    const results: PlanResult[] = []
    const ran: string[] = []
    const lines: string[] = []
    // Each item in the words the list showed (#1117), read before anything runs.
    const said = await this.#words(payload.calls)
    for (const [i, call] of payload.calls.entries()) {
      const { n } = call
      const words = said[i] ?? call.label
      // What ran before the list was made is in the turn's own record.
      if (call.done === true) continue
      if (!kept.has(n)) {
        lines.push(`${words}: left out by the owner, not saved`)
        continue
      }
      // A portal switched off since answers for itself below; `may` would read it as Never.
      const known = this.#deps.host.action(call.action) !== undefined
      if (known && (await this.#deps.may(call.action)) === 'never') {
        results.push({ n, ok: false, message: NEVER_LINE })
        lines.push(`${words}: not run, the owner set it to Never`)
        continue
      }
      // One of core's own calls is applied here: the Save is its one OK (#293, #1054). Watched
      // as a call through the host is (#202), so a Save cut off halfway is told to the owner.
      const own = this.#deps.own
      if (own?.owns(call.action, call.input) === true) {
        // The owner's tick gives the OK (ADR-0082), decided here from the stored call: an item
        // that may come from text the owner didn't type never gets it, whatever the press said.
        const how = { ok: ok.has(n) && call.outside !== true }
        let mine: PlanApplied
        try {
          mine = await this.#deps.host.watched(
            { action: call.action, label: call.label, writes: true },
            signal,
            async () =>
              (await own.apply(call.action, call.input, call.pin, signal, how)) ?? {
                ok: false,
                message: 'Not saved: ask me again.',
              },
          )
        } catch (err) {
          // Its name only: the message could hold the owner's words.
          this.#log.warn({ action: call.action, error: (err as Error).name }, 'a save failed')
          // An error that is no refusal may have come after the write: never "nothing was saved".
          mine = {
            ok: false,
            message: err instanceof ActionError ? err.message : UNSURE_LINE,
            ...(err instanceof ActionError ? {} : { note: 'unclear, it may have been saved' }),
          }
        }
        if (mine.ok && counts(call)) ran.push(call.action)
        results.push({ n, ok: mine.ok, message: mine.message })
        const more = mine.note === undefined ? '' : ` (${mine.note})`
        lines.push(`${words}: ${mine.ok ? 'saved' : 'not saved'}${more}`)
        continue
      }
      const outcome = await this.#deps.host.call(call.action, call.input, {
        via: 'assistant',
        signal,
        caller: { kind: 'assistant', id: 'plan' },
      })
      if (outcome.ok) {
        if (counts(call)) ran.push(call.action)
        // The action's own line for what it did ("Ticked Food A"), when it gives one (#1117).
        const did = resultLine(outcome.output)
        results.push({ n, ok: true, message: did ?? DONE_LINE })
        const more = this.#deps.remember?.(call.action, outcome.output) ?? null
        const note = did === null ? `${words}: saved` : did.replace(/\.$/, '')
        lines.push(`${note}${more === null ? '' : ` (${more})`}`)
      } else {
        const message = outcome.message ?? `Failed (${outcome.error}).`
        results.push({ n, ok: false, message })
        lines.push(`${words}: failed (${outcome.error})`)
      }
    }
    const waiting = payload.calls.filter((c) => c.done !== true)
    // Names and counts only: the inputs and results are the owner's.
    this.#log.info(
      {
        ...(id === null ? {} : { id }),
        channel: payload.channel,
        actions: waiting.filter((c) => kept.has(c.n)).map((c) => c.action),
        kept: kept.size,
        left: waiting.length - kept.size,
        withoutAsking: waiting.filter((c) => ok.has(c.n) && c.outside !== true).length,
        failed: results.filter((r) => !r.ok).length,
        ms: Math.round(performance.now() - t0),
      },
      'ran a plan',
    )
    // The owner's Save is their yes to each action that ran, once per action (#515).
    await this.#deps.trust?.answered(ran, 'ok')
    await this.#deps.noted?.({ channel: payload.channel, chat: payload.chat }, 'saved', lines)
    return results
  }

  /**
   * Each call in words (#1117): its portal's line, read as the list reads it, or its label. A
   * line that can't be read is the label; nothing runs.
   */
  async #words(calls: readonly Call[]): Promise<string[]> {
    const { describe } = this.#deps
    return await Promise.all(
      calls.map(async (c) => {
        const line = lineOf(await (describe?.(c.action, c.input) ?? null)?.catch(() => null))
        return line === '' ? c.label : line
      }),
    )
  }

  /** What a cancelled plan tells trust and the chat's memory: its waiting items, none of them run. */
  async #ended(payload: Payload): Promise<void> {
    const waiting = payload.calls.filter((c) => c.done !== true)
    await this.#deps.trust?.answered(
      waiting.filter(counts).map((c) => c.action),
      'cancel',
    )
    await this.#deps.noted?.(
      { channel: payload.channel, chat: payload.chat },
      'cancelled',
      await this.#words(waiting),
    )
  }

  /** The owner's Cancel: the plan ends and nothing runs. `only` as for `run`. */
  async cancel(id: number, only?: PlanChat): Promise<void> {
    const found = await this.#found(id, only)
    if (found === undefined) throw new PlanError('unknown_plan')
    await this.#claim(id, 'cancelled')
    this.#log.info({ id }, 'a plan was cancelled')
    await this.#settle(id, 'cancel')
    await this.#ended(found.payload)
  }

  /**
   * A Cancel pressed on one of core's question buttons (Telegram), which claimed the row before
   * it came here. Answers whether an item had already run before the list was made, so the door
   * never says nothing ran. A payload that is no plan of `chat` is told to no one.
   */
  async cancelled(
    payload: unknown,
    chat: PlanChat,
    /** The question's row id (#1200), as for `pressed`. */
    id?: number,
  ): Promise<{ ranBefore: boolean } | null> {
    const parsed = Payload.safeParse(payload)
    // Another chat's plan tells neither trust nor that chat's memory anything.
    if (!parsed.success || !sameChat(parsed.data, chat)) return null
    if (id !== undefined) await this.#settle(id, 'cancel')
    await this.#ended(parsed.data)
    return { ranBefore: parsed.data.calls.some((c) => c.done === true) }
  }

  /**
   * Ends the chat's waiting plan when the chat itself is forgotten (the prompt's "New chat"):
   * the owner's Cancel, without the note, since the chat's memory goes too. Answers whether one
   * was waiting.
   */
  async end(chat: PlanChat): Promise<boolean> {
    const found = await this.#open(chat)
    if (found === null) return false
    if ((await this.#store.claim(found.row.id, 'cancelled', this.#now())) === undefined)
      return false
    this.#log.info({ id: found.row.id }, 'a plan ended with its chat')
    await this.#settle(found.row.id, 'plan-cancelled')
    await this.#deps.trust?.answered(
      found.payload.calls.filter((c) => c.done !== true && counts(c)).map((c) => c.action),
      'cancel',
    )
    return true
  }
}
