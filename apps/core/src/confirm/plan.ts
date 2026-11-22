// A plan from the desktop prompt (ADR-0049, #975): the calls a plan turn held, kept as a question
// of the kind `plan` until the owner's Save. Nothing goes to Telegram: the prompt shows the list
// and presses. Save runs the items the owner kept, in the order Silas asked, through the plugin
// host with no AI; each is checked again as it runs (its contract, its portal still on, `may`
// not `never`). The press claims the plan once, within its time, as every question's does, so a
// plan runs once and an item left out never runs. What is shown is what runs: the items are the
// stored calls, never Silas's words.
//
// Logs hold the plan's id, the actions' names, counts and times: never an input or a result.
import type { May } from '@silas/sdk'
import { ownerOf } from '@silas/sdk'
import { z } from 'zod'
import type { HeldCall } from '../assistant/loop.ts'
import type { MayTrust } from '../coach/trust.ts'
import type { Db } from '../db/client.ts'
import type { Logger } from '../log.ts'
import type { PluginHost } from '../plugins/host.ts'
import { heldActions, heldPayload } from './held.ts'
import { CONFIRM_TTL_MS, ConfirmStore } from './store.ts'

export const PLAN_KIND = 'plan'

/** The most items one Save may name; a turn holds far fewer (six rounds of tool calls). */
export const MAX_PLAN_ITEMS = 100

const Payload = z.object({
  calls: z.array(z.object({ action: z.string(), label: z.string(), input: z.unknown() })),
})

/** One entry of a plan as the prompt shows it. `input` is exactly what will run. */
export interface PlanItem {
  /** Its number in the plan, from 1, in the order Silas asked. */
  n: number
  /** The portal's id, or "assistant" for one of Silas's own tools. */
  portal: string
  portalName: string
  action: string
  label: string
  input: unknown
  /**
   * Core's picture of what the input would do, for an action whose input alone reads badly
   * (#977: the desktop's tiles with what is new and what goes); absent for every other.
   */
  show?: unknown
}

export interface Plan {
  id: number
  /** When a Save stops counting, as an ISO time. */
  expires: string
  items: PlanItem[]
}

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
  readonly code: 'unknown_plan' | 'expired' | 'not_pending' | 'bad_keep'
  constructor(code: PlanError['code']) {
    super(code)
    this.code = code
  }
}

export const DONE_LINE = 'Done'
/** For a call that ran but only asked: a rule's edit or removal waits for its own Confirm (#290). */
export const WAITS_LINE = 'Waits for your Confirm in the hub or in Telegram.'

/** Whether an action's output says nothing changed yet (`assistant.rules` edit and remove). */
const stillWaits = (output: unknown): boolean =>
  typeof output === 'object' &&
  output !== null &&
  (output as { pending?: unknown }).pending === true
export const NEVER_LINE = 'Not run: you set this to Never.'

export interface PlanDeps {
  db: Db
  host: Pick<PluginHost, 'call' | 'action'>
  /** What the owner lets the action do now (ADR-0025); a stored tool switch-off is `never`. */
  may: (action: string) => Promise<May>
  /** The name the owner knows an action's portal by; Silas's own tools are under its name. */
  portalName: (portal: string) => string
  log: Logger
  now?: () => Date
  /** Counts the owner's Save and Cancel per action (#515); none without it. */
  trust?: Pick<MayTrust, 'answered'>
  /** Told what a Save ran, in core's words, for the prompt's chat memory; never throws. */
  saved?: (lines: readonly string[]) => Promise<void>
  /** A line about one action's result for `saved`, when the next turn needs more than "done". */
  remember?: (action: string, output: unknown) => string | null
  /** Core's picture of a held call for the checklist (`PlanItem.show`); null for none. */
  show?: (action: string, input: unknown) => Promise<unknown>
}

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

  /** Stores the calls a plan turn held; null when it held none. Nothing runs. */
  async create(held: readonly HeldCall[]): Promise<Plan | null> {
    if (held.length === 0) return null
    const payload = heldPayload(held)
    const now = this.#now()
    const id = await this.#store.create(PLAN_KIND, payload, now, CONFIRM_TTL_MS)
    this.#log.info({ id, actions: payload.calls.map((c) => c.action) }, 'a plan waits for Save')
    const items: PlanItem[] = []
    for (const [i, c] of payload.calls.entries()) {
      const portal = ownerOf(c.action)
      // A picture that can't be made leaves the item as its input alone.
      const show = await this.#deps.show?.(c.action, c.input).catch(() => null)
      items.push({
        n: i + 1,
        portal,
        portalName: this.#deps.portalName(portal),
        action: c.action,
        label: c.label,
        input: c.input,
        ...(show === undefined || show === null ? {} : { show }),
      })
    }
    return { id, expires: new Date(now.getTime() + CONFIRM_TTL_MS).toISOString(), items }
  }

  /** The plan's row, when it is one; a question of another kind is no plan. */
  async #plan(id: number) {
    const row = await this.#store.byId(id)
    return row?.kind === PLAN_KIND ? row : undefined
  }

  /** Claims the plan for this press, or says why it can't be: gone, used or out of time. */
  async #claim(id: number, state: 'done' | 'cancelled') {
    const row = await this.#store.claim(id, state, this.#now())
    if (row !== undefined) return row
    const again = await this.#plan(id)
    if (again === undefined) throw new PlanError('unknown_plan')
    throw new PlanError(again.state === 'pending' ? 'expired' : 'not_pending')
  }

  /**
   * The owner's Save: runs the items numbered in `keep`, in the plan's order, once. A number the
   * plan doesn't have refuses the press before anything is claimed, so the plan still stands.
   */
  async run(id: number, keep: readonly number[], signal: AbortSignal): Promise<PlanResult[]> {
    const t0 = performance.now()
    const found = await this.#plan(id)
    if (found === undefined) throw new PlanError('unknown_plan')
    const { calls } = Payload.parse(JSON.parse(found.payload))
    const kept = new Set(keep)
    if (kept.size === 0 || kept.size !== keep.length) throw new PlanError('bad_keep')
    for (const n of kept) {
      if (!Number.isInteger(n) || n < 1 || n > calls.length) throw new PlanError('bad_keep')
    }
    await this.#claim(id, 'done')
    const results: PlanResult[] = []
    const ran: string[] = []
    const lines: string[] = []
    for (const [i, call] of calls.entries()) {
      const n = i + 1
      if (!kept.has(n)) {
        lines.push(`${call.label}: left out by the owner, not saved`)
        continue
      }
      // A portal switched off since answers for itself below; `may` would read it as Never.
      const known = this.#deps.host.action(call.action) !== undefined
      if (known && (await this.#deps.may(call.action)) === 'never') {
        results.push({ n, ok: false, message: NEVER_LINE })
        lines.push(`${call.label}: not run, the owner set it to Never`)
        continue
      }
      const outcome = await this.#deps.host.call(call.action, call.input, {
        via: 'assistant',
        signal,
        caller: { kind: 'assistant', id: 'plan' },
      })
      if (outcome.ok) {
        ran.push(call.action)
        // Never "Done" or "saved" for a change that has not happened yet.
        const waits = stillWaits(outcome.output)
        results.push({ n, ok: true, message: waits ? WAITS_LINE : DONE_LINE })
        const more = this.#deps.remember?.(call.action, outcome.output) ?? null
        lines.push(
          waits
            ? `${call.label}: not changed yet, it waits for the owner's Confirm`
            : `${call.label}: saved${more === null ? '' : ` (${more})`}`,
        )
      } else {
        const message = outcome.message ?? `Failed (${outcome.error}).`
        results.push({ n, ok: false, message })
        lines.push(`${call.label}: failed (${outcome.error})`)
      }
    }
    // Names and counts only: the inputs and results are the owner's.
    this.#log.info(
      {
        id,
        actions: calls.filter((_, i) => kept.has(i + 1)).map((c) => c.action),
        kept: kept.size,
        left: calls.length - kept.size,
        failed: results.filter((r) => !r.ok).length,
        ms: Math.round(performance.now() - t0),
      },
      'ran a plan',
    )
    // The owner's Save is their yes to each action that ran, once per action (#515).
    await this.#deps.trust?.answered(ran, 'ok')
    await this.#deps.saved?.(lines)
    return results
  }

  /** The owner's Cancel: the plan ends and nothing runs. */
  async cancel(id: number): Promise<void> {
    if ((await this.#plan(id)) === undefined) throw new PlanError('unknown_plan')
    const row = await this.#claim(id, 'cancelled')
    this.#log.info({ id }, 'a plan was cancelled')
    let payload: unknown = null
    try {
      payload = JSON.parse(row.payload)
    } catch {
      // A row that doesn't parse held nothing to count.
    }
    await this.#deps.trust?.answered(heldActions(payload), 'cancel')
  }
}
