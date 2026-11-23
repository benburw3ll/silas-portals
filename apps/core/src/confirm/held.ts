// An old message's held tool calls (#86): Silas asked for them, core kept them back, and the
// owner's Run sends them through the plugin host, with no AI, in the order Claude asked. Each
// is checked again as it runs: its contract, its portal (switched off by now?) and what the
// owner lets it do now (`may`, ADR-0025): `never` doesn't run; the Run press is the OK for `ask`.
import type { May } from '@silas/sdk'
import { z } from 'zod'
import type { HeldCall } from '../assistant/loop.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { esc } from '../telegram/format.ts'
import type { MayTrust } from '../coach/trust.ts'
import { RUN_OR_CANCEL, type ConfirmHandler, type ConfirmService } from './service.ts'

export const HELD_KIND = 'held'
/**
 * The held calls of a turn that read text the owner didn't type (#306): the same Run and Cancel,
 * run the same way. A kind of its own, so the log tells the two apart and the owner's answer
 * never counts toward an action's trust (#515): it is about where the words came from, not about
 * the action.
 */
export const OUTSIDE_KIND = 'outside'

/** How much of a call's input the question shows. */
const SHOWN_INPUT_CHARS = 120

const Payload = z.object({
  calls: z.array(z.object({ action: z.string(), label: z.string(), input: z.unknown() })),
})
type Payload = z.output<typeof Payload>

/** What the question stores: the actions, their labels and Claude's input, nothing else. */
export const heldPayload = (calls: readonly HeldCall[]): Payload => ({
  calls: calls.map(({ action, label, input }) => ({ action, label, input })),
})

/** The question's lines: each call's label and, briefly, its input. */
export function heldLines(calls: readonly HeldCall[]): string[] {
  return calls.map((c) => {
    const input = JSON.stringify(c.input ?? {})
    const shown = input.length > SHOWN_INPUT_CHARS ? `${input.slice(0, SHOWN_INPUT_CHARS)}…` : input
    return `• ${esc(c.label)} <code>${esc(shown)}</code>`
  })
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

export function heldHandler(deps: {
  host: Pick<PluginHost, 'call'>
  /** What the owner lets the action do now (ADR-0025); a stored tool switch-off is `never`. */
  may: (action: string) => Promise<May>
  log: Logger
  /** Counts the owner's Run per distinct action that ran well (#515); none without it. */
  answered?: (actions: readonly string[]) => Promise<void>
}): ConfirmHandler {
  const log = deps.log.child({ component: 'confirm' })
  return async (payload, _button, { signal }) => {
    const { calls } = Payload.parse(payload)
    const lines: string[] = []
    const ran: string[] = []
    let failed = 0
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
      if (outcome.ok && asksAgain(outcome.output)) {
        // A rule's change or an automation's only asked (#290, #293): nothing changed, and its
        // own question waits in the hub. Never "done", and no count toward trust.
        lines.push(
          `⏳ ${label}: not done yet. It asks for its own Confirm, which waits 10 minutes on the hub's Silas page; or send the message again.`,
        )
      } else if (outcome.ok) {
        ran.push(call.action)
        lines.push(`✅ ${label}`)
      } else {
        failed++
        lines.push(`⚠️ ${label}: ${esc(outcome.message ?? `failed (${outcome.error})`)}`)
      }
    }
    // Names and counts only: the inputs are the owner's.
    log.info({ calls: calls.length, failed }, 'ran held calls')
    // The owner's Run is their yes to each action that ran, once per action however many did; a
    // call that failed counts nothing.
    await deps.answered?.(ran)
    return ['▶ Ran what was held:', ...lines].join('\n')
  }
}

/**
 * The held kind on core's questions: Run runs the calls, and with `trust` (#515) the owner's Run
 * counts `ok` and Cancel `cancel` once per distinct action held. An expired question counts
 * nothing: its press claims no row, so neither runs. The outside kind (#306) too, with the same
 * Run and Cancel and no count.
 */
export function registerHeld(
  confirms: Pick<ConfirmService, 'on'>,
  deps: {
    host: Pick<PluginHost, 'call'>
    may: (action: string) => Promise<May>
    log: Logger
    trust?: Pick<MayTrust, 'answered'>
  },
): void {
  const { trust } = deps
  confirms.on(
    HELD_KIND,
    heldHandler({
      host: deps.host,
      may: deps.may,
      log: deps.log,
      ...(trust === undefined ? {} : { answered: (actions) => trust.answered(actions, 'ok') }),
    }),
    RUN_OR_CANCEL,
    trust === undefined
      ? {}
      : { cancelled: (payload) => trust.answered(heldActions(payload), 'cancel') },
  )
  confirms.on(
    OUTSIDE_KIND,
    heldHandler({ host: deps.host, may: deps.may, log: deps.log }),
    RUN_OR_CANCEL,
  )
}
