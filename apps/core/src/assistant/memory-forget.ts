// Forgetting a memory fact (#152, ADR-0076) waits for the owner's press, as a rule's removal does
// (#290): Silas's memory tool, Telegram's "forget …" and /memory's buttons each ask one of core's
// questions (#86), and only its handler, on a press that claimed the question, deletes. Two kinds:
// Silas's (`memory-forget`: Confirm and Cancel, which the hub can press too) and Telegram's own
// (`memory-pick`: Forget for one fact; a numbered button per fact and Forget all for several;
// Cancel). Their payloads carry fact ids only, never a fact's text, and so do the logs.
import { ActionError } from '@silas/sdk'
import { z } from 'zod'
import { CANCEL, type ConfirmButton, type ConfirmService } from '../confirm/service.ts'
import type { Logger } from '../log.ts'
import type { MemoryDestination, MemoryFact } from '../memory/fact.ts'
import type { MemoryStore } from '../memory/store.ts'
import { MEMORY_ACTION } from './prompt.ts'
import { RULE_CHANGE_BUTTONS, type TurnConfirm } from './rule-change.ts'

/** Silas's question: the loop builds its Confirm and Cancel from its id (`ruleChangeButtons`). */
export const MEMORY_FORGET_KIND = 'memory-forget'
export const MEMORY_FORGET_TTL_MS = 10 * 60_000
/** Telegram's question, from "forget …" and /memory: 30 minutes, as core's questions last. */
export const MEMORY_PICK_KIND = 'memory-pick'

/** The most facts one Telegram question offers, each with a button of its own. */
export const MAX_PICKS = 10
/** A fact's button by its place on the question: button ids are lowercase letters only. */
export const PICK_LETTERS: readonly string[] = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j']
export const FORGET_ONE = 'forget'
export const FORGET_ALL = 'all'

const PICK_BUTTONS: readonly ConfirmButton[] = [
  { id: FORGET_ONE, text: '🗑 Forget' },
  ...PICK_LETTERS.map((id, i) => ({ id, text: `🗑 ${String(i + 1)}` })),
  { id: FORGET_ALL, text: '🗑 Forget all' },
  { id: CANCEL, text: '✖ Cancel' },
]

const Payload = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(MAX_PICKS) })

type Store = Pick<MemoryStore, 'get' | 'list' | 'forget'>

/** Whether a fact's class may go to a destination now (#112), by the store's policy. */
export async function shownTo(
  store: Pick<MemoryStore, 'list'>,
  fact: Pick<MemoryFact, 'id' | 'portal'>,
  to: MemoryDestination,
): Promise<boolean> {
  return (await store.list({ portal: fact.portal, to })).some((f) => f.id === fact.id)
}

/**
 * What a press forgets: Confirm, Forget and Forget all, every fact the question holds (one, for
 * the first two); a numbered button, the fact in its place. Answers the line that replaces the
 * question, with no fact's text.
 */
async function pressed(
  store: Store,
  log: Logger,
  payload: unknown,
  button: string,
): Promise<string> {
  const { ids } = Payload.parse(payload)
  const at = PICK_LETTERS.indexOf(button)
  const picked = at >= 0 ? ids.slice(at, at + 1) : ids
  if (picked.length === 0) return 'That button no longer works.'
  let gone = 0
  for (const id of picked) if (await store.forget(id)) gone++
  const missing = picked.length - gone
  log.info({ asked: picked.length, forgot: gone, missing }, 'memory forget pressed')
  if (picked.length === 1) {
    if (gone === 0) return 'That fact was already gone.'
    return at >= 0 ? `🗑 Forgot number ${String(at + 1)}. The others stay.` : '🗑 Forgotten.'
  }
  const already =
    missing === 0 ? '' : ` ${String(missing)} ${missing === 1 ? 'was' : 'were'} already gone.`
  return `🗑 Forgot ${String(gone)}.${already}`
}

/** Registers Silas's question: only a press of its Confirm forgets the fact. */
export function registerMemoryForget(confirms: ConfirmService, store: Store, log: Logger): void {
  confirms.on(
    MEMORY_FORGET_KIND,
    (payload, button) => pressed(store, log, payload, button),
    RULE_CHANGE_BUTTONS,
    {
      ttlMs: MEMORY_FORGET_TTL_MS,
      // The hub's Try it box presses Silas's question too; it shows no fact's text.
      hub: () => ({ title: 'Forget a fact', change: 'forget it from memory' }),
    },
  )
}

/** Registers Telegram's question (the door does, as it does its plan's): a press forgets. */
export function registerMemoryPick(confirms: ConfirmService, store: Store, log: Logger): void {
  confirms.on(
    MEMORY_PICK_KIND,
    (payload, button) => pressed(store, log, payload, button),
    PICK_BUTTONS,
  )
}

/**
 * Silas's forget: the fact and a pending `memory-forget` question, deleting nothing. A fact whose
 * class may not go to the AI is answered as unknown, so its words never reach the model. The
 * door that asked shows the question with Confirm and Cancel; it names the fact only when its
 * class may go to both doors that can ask (Telegram and the hub).
 */
export async function askMemoryForget(
  deps: { confirms: ConfirmService; store: Store; log: Logger },
  id: string,
): Promise<{ preview: string; confirm: TurnConfirm }> {
  const fact = await deps.store.get(id)
  if (fact === undefined || !(await shownTo(deps.store, fact, 'ai'))) {
    throw new ActionError('unknown_fact', 'No fact has that id: list them first.', 404)
  }
  const { id: question, buttons } = await deps.confirms.question(MEMORY_FORGET_KIND, {
    ids: [fact.id],
  })
  deps.log.info({ fact: fact.id, portal: fact.portal, question }, 'memory forget asked')
  const named =
    (await shownTo(deps.store, fact, 'telegram')) && (await shownTo(deps.store, fact, 'screen'))
  return {
    preview: `This fact would be forgotten: "${fact.text}". Only when the owner presses Confirm within 10 minutes: nothing is forgotten before that.`,
    confirm: {
      id: question,
      kind: MEMORY_FORGET_KIND,
      title: 'Forget a fact',
      change: 'forget it from memory',
      detail: named ? fact.text : 'the fact you asked about',
      buttons,
    },
  }
}

/**
 * A call of the memory tool only the owner's own message may make (ADR-0076 decision 4): an add,
 * and a forget's question. In a turn Silas started, the loop refuses it; Silas proposes instead.
 */
export const memoryChange = (action: string, input: unknown): boolean =>
  action === MEMORY_ACTION &&
  !(
    typeof input === 'object' &&
    input !== null &&
    (input as { action?: unknown }).action === 'list'
  )
