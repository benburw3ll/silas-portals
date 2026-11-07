// Changing or removing a standing rule (#290) takes two steps: a preview, and the owner's
// Confirm within 10 minutes, through #86's confirm module. Nothing here applies a change but
// the `rule-change` question's handler, which only a claimed press (Telegram or the hub) runs.
// It checks the rule is still as the preview showed it, so a stale button can't change another.
//
// Logs hold rule ids and the operation, never a rule's text.
import { ActionError } from '@silas/sdk'
import { z } from 'zod'
import { CANCEL, type ConfirmButton, type ConfirmService } from '../confirm/service.ts'
import type { Button } from '../telegram/client.ts'
import type { Logger } from '../log.ts'
import { MAX_RULE_LEN, oneLine, type Rule } from './settings.ts'
import type { AssistantStore } from './store.ts'

export const RULE_CHANGE_KIND = 'rule-change'
export const RULE_CHANGE_TTL_MS = 10 * 60_000

export const RULE_CHANGE_BUTTONS: readonly ConfirmButton[] = [
  { id: 'confirm', text: '✅ Confirm' },
  { id: CANCEL, text: '✖ Cancel' },
]

const Payload = z.object({
  op: z.enum(['edit', 'remove']),
  id: z.string(),
  /** Its number when asked: the title and the answer say the same one. */
  n: z.int(),
  before: z.string(),
  after: z.string().optional(),
})
type Payload = z.output<typeof Payload>

/** A confirmation a tool call left for the door that asked (#290). */
export const TurnConfirm = z.object({
  id: z.int(),
  kind: z.string(),
  title: z.string(),
  change: z.string(),
  /** The muted line: "as it is → as it would be", or the rule removed. */
  detail: z.string(),
  buttons: z.array(z.array(z.object({ text: z.string(), callback_data: z.string() }))),
})
export type TurnConfirm = z.output<typeof TurnConfirm>

const numberOf = (store: Pick<AssistantStore, 'get'>, id: string): number =>
  store.get().rules.findIndex((r) => r.id === id) + 1

/** The title, the change line and the muted line of a change. */
export function describeChange(
  p: Payload,
  n: number,
  builtIn: boolean,
): { title: string; change: string; detail: string } {
  const which = n > 0 ? `rule ${String(n)}` : 'a rule'
  if (p.op === 'edit') {
    return {
      title: `Change ${which}`,
      change: p.after ?? '',
      detail: `${p.before} → ${p.after ?? ''}`,
    }
  }
  return {
    title: `Remove ${which}`,
    change: builtIn ? 'switch it off (a built-in rule is never removed)' : 'remove it',
    detail: p.before,
  }
}

/** Registers the `rule-change` question: Confirm applies it, Cancel and expiry leave it. */
export function registerRuleChange(
  confirms: ConfirmService,
  store: Pick<AssistantStore, 'get' | 'editRule' | 'removeRule'>,
  log: Logger,
): void {
  confirms.on(
    RULE_CHANGE_KIND,
    async (payload) => {
      const p = Payload.parse(payload)
      const r = store.get().rules.find((x) => x.id === p.id)
      // A stale button: the rule went, or changed since the preview.
      if (r?.text !== p.before) {
        log.info({ id: p.id, op: p.op }, 'rule change stale')
        return 'That rule changed since, so nothing was done. Ask me again.'
      }
      const n = p.n
      log.info({ id: p.id, op: p.op }, 'rule change confirmed')
      if (p.op === 'edit') {
        const rule = await store.editRule(p.id, p.after ?? '')
        return `✅ Rule ${String(n)} changed: ${esc(rule.text)}`
      }
      const out = await store.removeRule(p.id)
      return out.removed
        ? `✅ Rule ${String(n)} removed`
        : `Rule ${String(n)} is a built-in rule, so it is switched off instead.`
    },
    RULE_CHANGE_BUTTONS,
    {
      ttlMs: RULE_CHANGE_TTL_MS,
      hub: (payload) => {
        const p = Payload.parse(payload)
        const r = store.get().rules.find((x) => x.id === p.id)
        const { title, change } = describeChange(p, p.n, r?.from === 'default')
        return { title, change }
      },
    },
  )
}

/** The rule a ref names: its id, or its 1-based number as listed. */
export function findRule(store: Pick<AssistantStore, 'get'>, ref: string): Rule {
  const rules = store.get().rules
  const r = rules.find((x) => x.id === ref) ?? rules[Number(ref) - 1]
  if (r === undefined) {
    const list = rules.map((x, i) => `${String(i + 1)}. ${x.text}`).join(' | ') || 'none'
    throw new ActionError('unknown_rule', `No rule "${ref}". Rules: ${list}`)
  }
  return r
}

/**
 * Asks for a change: the preview and a pending `rule-change` question, applying nothing.
 * The door that asked shows the preview with Confirm and Cancel.
 */
export async function askRuleChange(
  confirms: ConfirmService,
  store: Pick<AssistantStore, 'get'>,
  log: Logger,
  op: 'edit' | 'remove',
  ref: string,
  text?: string,
): Promise<{ preview: string; confirm: TurnConfirm }> {
  const r = findRule(store, ref)
  // Cleaned as editRule cleans it, so the preview shows exactly what would be saved.
  const after = op === 'edit' ? oneLine(text ?? '').slice(0, MAX_RULE_LEN) : undefined
  if (op === 'edit' && after === '') throw new ActionError('empty_rule', 'Empty rule')
  if (op === 'edit' && after === r.text) {
    throw new ActionError('unchanged_rule', 'The rule already reads like that.')
  }
  const payload: Payload = {
    op,
    id: r.id,
    n: numberOf(store, r.id),
    before: r.text,
    ...(after === undefined ? {} : { after }),
  }
  const { id, buttons } = await confirms.question(RULE_CHANGE_KIND, payload)
  log.info({ id: r.id, op }, 'rule change asked')
  const d = describeChange(payload, payload.n, r.from === 'default')
  const preview =
    op === 'edit'
      ? `Rule as it is: "${r.text}". As it would be: "${after ?? ''}". It changes only when the owner presses Confirm within 10 minutes.`
      : `${r.from === 'default' ? 'This built-in rule would be switched off' : 'This rule would be removed'}: "${r.text}". Only when the owner presses Confirm within 10 minutes.`
  return { preview, confirm: { id, kind: RULE_CHANGE_KIND, ...d, buttons } }
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** A `rule-change` question's buttons, built from its id alone (never from a tool's output). */
export const ruleChangeButtons = (id: number): Button[][] => [
  RULE_CHANGE_BUTTONS.map((b) => ({ text: b.text, callback_data: `wc:${String(id)}:${b.id}` })),
]
