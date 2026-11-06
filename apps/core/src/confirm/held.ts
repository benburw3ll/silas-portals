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
import type { ConfirmHandler } from './service.ts'

export const HELD_KIND = 'held'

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

export function heldHandler(deps: {
  host: Pick<PluginHost, 'call'>
  /** What the owner lets the action do now (ADR-0025); a stored tool switch-off is `never`. */
  may: (action: string) => Promise<May>
  log: Logger
}): ConfirmHandler {
  const log = deps.log.child({ component: 'confirm' })
  return async (payload, _button, { signal }) => {
    const { calls } = Payload.parse(payload)
    const lines: string[] = []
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
      if (outcome.ok) {
        lines.push(`✅ ${label}`)
      } else {
        failed++
        lines.push(`⚠️ ${label}: ${esc(outcome.message ?? `failed (${outcome.error})`)}`)
      }
    }
    // Names and counts only: the inputs are the owner's.
    log.info({ calls: calls.length, failed }, 'ran held calls')
    return ['▶ Ran what was held:', ...lines].join('\n')
  }
}
