// An old message's held tool calls (#86): Silas asked for them, core kept them back, and the
// owner's Run sends them through the plugin host, with no AI, in the order Claude asked. Each
// is checked again as it runs: its contract, its portal (switched off by now?) and what the
// owner lets it do now (`may`, ADR-0025): `never` doesn't run; the Run press is the OK for `ask`.
//
// What Run shows is all of what it runs (#306): the question shows every held input whole, with
// any character nothing draws written out. A question too long for one message gets no Run, and
// stores no call: the owner asks again in their own words.
import type { May } from '@silas/sdk'
import { z } from 'zod'
import type { HeldCall } from '../assistant/loop.ts'
import type { TurnHistory } from '../assistant/turns.ts'
import type { TurnConfirm } from '../assistant/rule-change.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { esc } from '../telegram/format.ts'
import type { MayTrust } from '../coach/trust.ts'
import {
  CANCEL,
  RUN_OR_CANCEL,
  type ConfirmButton,
  type ConfirmHandler,
  type ConfirmService,
} from './service.ts'

export const HELD_KIND = 'held'
/**
 * The held calls of a turn that read text the owner didn't type (#306): the same Run and Cancel,
 * run the same way. A kind of its own, so the log tells the two apart and the owner's answer
 * never counts toward an action's trust (#515): it is about where the words came from, not about
 * the action. The hub lists it as well (#1333) and its Run runs it there, once.
 */
export const OUTSIDE_KIND = 'outside'
/**
 * The calls a turn of the hub's chat held (#306), asked there with Confirm and Cancel, the two
 * buttons its page draws. A kind of its own, apart from Telegram's: the hub lists it and the
 * outside kind, never an old message's held calls (HELD_KIND).
 */
export const HUB_HELD_KIND = 'hub-held'
const CONFIRM_OR_CANCEL: readonly ConfirmButton[] = [
  { id: 'confirm', text: '✅ Confirm' },
  { id: CANCEL, text: '✖ Cancel' },
]

/** How much of a call's input a line shows when it is only a preview. */
const SHOWN_INPUT_CHARS = 120
/**
 * The most the lines of a question that shows every input whole may come to: with its first and
 * last line it stays one Telegram message (4,096 characters), so it is never split.
 */
export const HELD_WHOLE_CHARS = 3500

/** What a question that can't show its calls whole ends with, in place of Run. */
export const HELD_TOO_LONG =
  "That is too long to show whole, so it can't be run from here. Nothing ran: ask for it again in your own words."

/**
 * `s` with every character nothing draws written as `\u{…}`: format and control characters (a
 * zero-width space, a direction override, the invisible tag letters), unassigned and private ones.
 * An input never holds words the owner can't see before they press Run.
 */
export const visible = (s: string): string =>
  s.replace(/[\p{C}\u{E0100}-\u{E01EF}]/gu, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16)}}`)

const Payload = z.object({
  calls: z.array(z.object({ action: z.string(), label: z.string(), input: z.unknown() })),
  /** The turn that held them (#1200, ADR-0065); none on a question asked before it was kept. */
  turn: z.int().optional(),
})
type Payload = z.output<typeof Payload>

/** What the question stores: the actions, their labels and Claude's input, nothing else. */
export const heldPayload = (calls: readonly HeldCall[], turn?: number): Payload => ({
  calls: calls.map(({ action, label, input }) => ({ action, label, input })),
  ...(turn === undefined ? {} : { turn }),
})

/** Who keeps the owner's answer on the turn that held the calls (#1200). */
export interface HeldTurns {
  turns: Pick<TurnHistory, 'answered'>
  now: () => Date
}

/**
 * Puts the owner's Run or Cancel on the turn that held the calls (#1200): a word and a time. A
 * payload with no turn changes no row. A failure logs the error's name and never stops a Run.
 */
export async function answerTurn(
  kept: HeldTurns | undefined,
  payload: unknown,
  answer: 'run' | 'cancel',
  log: Logger,
): Promise<void> {
  const parsed = Payload.safeParse(payload)
  const turn = parsed.success ? parsed.data.turn : undefined
  if (kept === undefined || turn === undefined) return
  try {
    await kept.turns.answered(turn, answer, kept.now())
  } catch (err) {
    // Its name only: a database error can quote the row it was writing.
    const error = err instanceof Error ? err.name : typeof err
    log.warn({ turn, error }, 'could not keep the answer to held calls')
  }
}

/** A call's input as the question shows it: JSON, with nothing invisible in it. */
const shownInput = (input: unknown): string => visible(JSON.stringify(input ?? {}))

/** An input with nothing in it: the question shows the label alone, never a bare `{}`. */
const EMPTY_INPUT = '{}'

/** The question's lines: each call's label and its input, cut at `max` characters. */
export function heldLines(calls: readonly HeldCall[], max = SHOWN_INPUT_CHARS): string[] {
  return calls.map((c) => {
    const input = shownInput(c.input)
    if (input === EMPTY_INPUT) return `• ${esc(c.label)}`
    const shown = input.length > max ? `${input.slice(0, max)}…` : input
    return `• ${esc(c.label)} <code>${esc(shown)}</code>`
  })
}

/**
 * The question's lines with every input whole. Not `whole` when they pass `room` characters:
 * the lines are then a preview that fits, and the door gives the question no Run.
 */
export function heldWhole(
  calls: readonly HeldCall[],
  room = HELD_WHOLE_CHARS,
): { lines: string[]; whole: boolean } {
  const size = (lines: readonly string[]) => lines.reduce((n, l) => n + l.length + 1, 0)
  const lines = heldLines(calls, Infinity)
  if (size(lines) <= room) return { lines, whole: true }
  const preview: string[] = []
  for (const line of heldLines(calls)) {
    if (size(preview) + line.length + 1 > room) break
    preview.push(line)
  }
  return { lines: preview, whole: false }
}

/** What the hub's question says of its calls, in plain words: each label and its whole input. */
const hubChange = (calls: Payload['calls']): string =>
  calls
    .map((c) => {
      const input = shownInput(c.input)
      return input === EMPTY_INPUT ? c.label : `${c.label} ${input}`
    })
    .join(' · ')

/** Why the hub's chat held calls: its turn read outside text, or the chat's memory holds some. */
export const HUB_HELD_TITLE = 'Held, not run yet'

/** How the hub lists a question of held calls: its title, and every call with its whole input. */
const describeHeld = (payload: unknown) => ({
  title: HUB_HELD_TITLE,
  change: hubChange(Payload.parse(payload).calls),
})
export const HUB_HELD_OUTSIDE =
  "This answer read words you didn't type, so nothing that changes something ran. Confirm runs exactly this."
export const HUB_HELD_MEMORY =
  "A message just before this one brought in words you didn't type, and this one doesn't name this change. Confirm runs exactly this."
/** What the hub's answer ends with when a held change could not be kept for a button. */
export const HUB_HELD_LOST =
  "What I'd change did not run, and I couldn't keep it for a button. Ask for it again."

/**
 * The question for the calls a turn of the hub's chat held (#306), as its page draws one: the
 * calls whole, with Confirm and Cancel. When they are too long to show whole, or the question
 * can't be kept, nothing is stored and `line` says so for the answer's text: the calls never run.
 */
export async function askHeldInHub(
  confirms: Pick<ConfirmService, 'question'> | undefined,
  held: readonly HeldCall[],
  outside: boolean,
  log: Logger | undefined,
  /** The turn that held them (#1200). */
  turn?: number,
): Promise<{ confirm: TurnConfirm } | { line: string }> {
  const payload = heldPayload(held, turn)
  const change = hubChange(payload.calls)
  if (change.length > HELD_WHOLE_CHARS) return { line: HELD_TOO_LONG }
  try {
    if (confirms === undefined) throw new Error('no questions in this core')
    const { id, buttons } = await confirms.question(HUB_HELD_KIND, payload)
    const detail = outside ? HUB_HELD_OUTSIDE : HUB_HELD_MEMORY
    return { confirm: { id, kind: HUB_HELD_KIND, title: HUB_HELD_TITLE, change, detail, buttons } }
  } catch (err) {
    // Its name only: a database error can quote the row it was writing.
    log?.warn({ held: held.length, error: (err as Error).name }, 'could not ask about held calls')
    return { line: HUB_HELD_LOST }
  }
}

/** The actions a held question holds, for its Cancel (#515); none when it doesn't parse. */
export function heldActions(payload: unknown): string[] {
  const parsed = Payload.safeParse(payload)
  return parsed.success ? parsed.data.calls.map((c) => c.action) : []
}

/** Whether a call's output says it only asked: its change waits for a question of its own. */
const asksAgain = (output: unknown): boolean =>
  typeof output === 'object' &&
  output !== null &&
  (output as { pending?: unknown }).pending === true

/** What a Run's answer starts with when at least one held call ran (#1333). */
export const RAN_HEAD = '▶ Ran what was held:'
/** What it starts with when none did: each was refused or failed, so nothing changed (#1333). */
export const NOTHING_RAN_HEAD = '⚠️ Nothing ran:'

/** `s` as a sentence: with its full stop, so a next step can follow it. */
const sentence = (s: string): string => (/[.!?…]$/u.test(s.trim()) ? s.trim() : `${s.trim()}.`)

/**
 * A refused call's words (#1333): its message, then the one next step the refusal carries (an
 * ActionError's `next`), when it carries one.
 */
export const refusedWords = (outcome: {
  error: string
  message?: string
  next?: string
}): string => {
  const message = outcome.message ?? `failed (${outcome.error})`
  return outcome.next === undefined ? message : `${sentence(message)} ${outcome.next.trim()}`
}

export function heldHandler(deps: {
  /** Runs the calls; with `told`, what an answer tells the owner follows its line. */
  host: Pick<PluginHost, 'call'> & Partial<Pick<PluginHost, 'told'>>
  /** What the owner lets the action do now (ADR-0025); a stored tool switch-off is `never`. */
  may: (action: string) => Promise<May>
  log: Logger
  /** Counts the owner's Run per distinct action that ran well (#515); none without it. */
  answered?: (actions: readonly string[]) => Promise<void>
  /** Keeps the Run on the turn that held the calls (#1200); none without it. */
  turns?: HeldTurns
}): ConfirmHandler {
  const log = deps.log.child({ component: 'confirm' })
  return async (payload, _button, { signal }) => {
    const { calls } = Payload.parse(payload)
    // The press is the owner's answer, whatever the calls come to: kept first (#1200).
    await answerTurn(deps.turns, payload, 'run', log)
    const lines: string[] = []
    const ran: string[] = []
    let failed = 0
    /** The calls the host answered: a refusal, a failure and a Never are not among them. */
    let answered = 0
    for (const call of calls) {
      const label = esc(call.label)
      if ((await deps.may(call.action)) === 'never') {
        failed++
        lines.push(`⚠️ ${label}: not run, the owner set it to Never.`)
        continue
      }
      const outcome = await deps.host.call(call.action, call.input, {
        via: 'assistant',
        signal,
        caller: { kind: 'assistant', id: 'held' },
      })
      if (outcome.ok) answered++
      if (outcome.ok && asksAgain(outcome.output)) {
        // A rule's change or an automation's only asked (#290, #293): nothing changed, and its
        // own question waits in the hub. Never "done", and no count toward trust.
        lines.push(
          `⏳ ${label}: not done yet. It asks for its own Confirm, which waits 10 minutes on the hub's Silas page; or send the message again.`,
        )
      } else if (outcome.ok) {
        ran.push(call.action)
        lines.push(`✅ ${label}`)
        // No Silas reads this answer: what it tells the owner (links, what to do next) follows.
        const told = deps.host.told?.(call.action, outcome.output) ?? null
        if (told !== null) lines.push(esc(told))
      } else {
        failed++
        // Its message and its one next step (#1333): the owner reads this with no Silas to ask.
        lines.push(`⚠️ ${label}: ${esc(refusedWords(outcome))}`)
      }
    }
    // Names and counts only: the inputs are the owner's.
    log.info({ calls: calls.length, failed }, 'ran held calls')
    // The owner's Run is their yes to each action that ran, once per action however many did; a
    // call that failed counts nothing.
    await deps.answered?.(ran)
    // "Ran" only when something did (#1333): a Run whose every call was refused says so first.
    return [answered > 0 ? RAN_HEAD : NOTHING_RAN_HEAD, ...lines].join('\n')
  }
}

/**
 * The held kind on core's questions: Run runs the calls, and with `trust` (#515) the owner's Run
 * counts `ok` and Cancel `cancel` once per distinct action held. An expired question counts
 * nothing: its press claims no row, so neither runs. The outside kind (#306) too, with the same
 * Run and Cancel and no count, and the hub's kind, which alone the hub may list and press.
 */
export function registerHeld(
  confirms: Pick<ConfirmService, 'on'>,
  deps: {
    host: Pick<PluginHost, 'call'> & Partial<Pick<PluginHost, 'told'>>
    may: (action: string) => Promise<May>
    log: Logger
    trust?: Pick<MayTrust, 'answered'>
    /** Keeps each kind's Run and Cancel on the turn that held the calls (#1200). */
    turns?: HeldTurns
  },
): void {
  const { trust, turns } = deps
  const kept = turns === undefined ? {} : { turns }
  const log = deps.log.child({ component: 'confirm' })
  // Every kind's Cancel is kept on its turn; only the plain held kind's counts toward trust.
  const cancelled = async (payload: unknown, counts: boolean): Promise<void> => {
    await answerTurn(turns, payload, 'cancel', log)
    if (counts) await trust?.answered(heldActions(payload), 'cancel')
  }
  const onCancel = (counts: boolean) =>
    turns === undefined && (trust === undefined || !counts)
      ? {}
      : { cancelled: (payload: unknown) => cancelled(payload, counts) }
  confirms.on(
    HELD_KIND,
    heldHandler({
      host: deps.host,
      may: deps.may,
      log: deps.log,
      ...kept,
      ...(trust === undefined ? {} : { answered: (actions) => trust.answered(actions, 'ok') }),
    }),
    RUN_OR_CANCEL,
    onCancel(true),
  )
  // Listed in the hub too (#1333), so a call held for outside text on Telegram can be run from
  // there: its Run, once, as Telegram's. The plain held kind (an old message's) stays Telegram's.
  confirms.on(
    OUTSIDE_KIND,
    heldHandler({ host: deps.host, may: deps.may, log: deps.log, ...kept }),
    RUN_OR_CANCEL,
    { hub: describeHeld, ...onCancel(false) },
  )
  confirms.on(
    HUB_HELD_KIND,
    heldHandler({ host: deps.host, may: deps.may, log: deps.log, ...kept }),
    CONFIRM_OR_CANCEL,
    { hub: describeHeld, ...onCancel(false) },
  )
}
