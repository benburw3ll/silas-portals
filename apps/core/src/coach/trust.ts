// After repeated approvals, Silas asks to do it without asking (#515). Core counts the owner's
// answers to Silas's held calls (#86) per action: a Run press is `ok` for each distinct action it
// ran, a Cancel `cancel` for each it held. When one action's last five answers are all `ok` with no
// `cancel` in 30 days, core files one `may` proposal (ask → auto) for it, at most once per action
// per 30 days, whatever the answer. Only the owner's Approve applies it (ADR-0025), and both the
// offer and the applier refuse an action on the never-list. No AI anywhere (ADR-0023). The offer
// says that automations and nudges may then run it too (#1198).
//
// The table and the logs hold action names, answers, counts and ids: never an input, a label or a
// chat (ADR-0020).
import { ownerOf, type ActionImpl, type May, type PluginDef } from '@silas/sdk'
import { and, asc, eq, gte, lt } from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { mayAnswers } from '../db/schema/core.ts'
import type { Logger } from '../log.ts'
import { hasMay, type MasterValues } from '../masters/masters.ts'
import { RESERVED_IDS } from '../plugins/registry.ts'
import { MAX_TITLE_LEN, type ProposeInput } from '../proposals/service.ts'

/** Answers in a row that earn an offer. */
export const TRUST_STREAK = 5
/** How far back a Cancel or an earlier offer counts, and how long rows are kept. */
export const TRUST_DAYS = 30
const DAY_MS = 86_400_000
/** The source of a `may` proposal: core itself, which no tool, portal or door can claim. */
export const MAY_FROM = 'core'

export type Answer = 'ok' | 'cancel' | 'offered'

/**
 * The rule, pure: one action's answers of the last 30 days, oldest first. The last five are all
 * `ok`, no `cancel` is among them, and core hasn't offered it in that time.
 */
export function earnsTrust(answers: readonly Answer[]): boolean {
  if (answers.includes('cancel') || answers.includes('offered')) return false
  return answers.filter((a) => a === 'ok').length >= TRUST_STREAK
}

/**
 * The offer's title and why (#1198). `auto` lets automations and nudges run the action unattended
 * too, not only Silas skip asking, so both say so; the why also says what stays: a late, quoted
 * or forwarded message still gets Run buttons. A title too long for that keeps the short form.
 */
export function trustText(portal: string, label: string): { title: string; why: string } {
  const short = `Let ${portal} do ${label} without asking`
  const long = `${short}, also in automations and nudges`
  return {
    title: (long.length <= MAX_TITLE_LEN ? long : short).slice(0, MAX_TITLE_LEN),
    why:
      `You approved it the last ${String(TRUST_STREAK)} times and declined none in ` +
      `${String(TRUST_DAYS)} days. Automations and nudges may then do it too. Run buttons for ` +
      'late or forwarded messages stay.',
  }
}

/** What the never-list reads, as things are now. */
export interface TrustChecks {
  /** A running portal's action by its name (never an internal one). */
  action: (name: string) => ActionImpl | undefined
  /** A running portal by id. */
  plugin: (id: string) => PluginDef | undefined
  /** The owner's master values for a portal. */
  values: (id: string) => MasterValues
  /** What Silas may do with the action now: the owner's, the shipped, a tool switch-off. */
  may: (name: string) => Promise<May>
}

/**
 * Why the action may never be offered or made `auto` by a `may` proposal, or null when it may:
 * core's and Silas's own; not a running portal's write with a `may`; a `risk`; `automatable:
 * false`; shipped or set `never`; or a `may` that isn't `ask` now.
 */
export async function neverReason(c: TrustChecks, name: string): Promise<string | null> {
  const id = ownerOf(name)
  if (RESERVED_IDS.has(id)) return "it is core's or Silas's own action"
  const action = c.action(name)
  const plugin = c.plugin(id)
  if (action === undefined || plugin === undefined || action.contract.name !== name) {
    return 'it is not an action of a portal that is on'
  }
  const { contract } = action
  if (!contract.mutates) return 'it changes nothing'
  if (contract.risk !== undefined) return `it is marked as risky (${contract.risk})`
  if (contract.automatable === false) return 'its input could hold a credential'
  if (!hasMay(action)) return 'the owner sets no may for it'
  if (plugin.manifest.master?.may?.[name] === 'never') return 'its portal ships it as never'
  if (c.values(id).may[name] === 'never') return 'the owner set it to never'
  const may = await c.may(name)
  if (may !== 'ask') return `its may is ${may} now, not ask`
  return null
}

export class MayTrust {
  readonly #db: Db
  readonly #now: () => Date
  readonly #log: Logger
  readonly #checks: TrustChecks
  readonly #propose: (input: ProposeInput) => Promise<{ id: number }>

  constructor(deps: {
    db: Db
    log: Logger
    checks: TrustChecks
    /** Files the proposal (ProposalService.propose, where `core`). */
    propose: (input: ProposeInput) => Promise<{ id: number }>
    now?: () => Date
  }) {
    this.#db = deps.db
    this.#log = deps.log.child({ component: 'trust' })
    this.#checks = deps.checks
    this.#propose = deps.propose
    this.#now = deps.now ?? (() => new Date())
  }

  /**
   * The owner's Run (`ok`) or Cancel on one held question: one row per distinct action, however
   * many held calls of it there were. After an `ok`, each action that earned it is offered.
   * Never throws: a failure here never changes what the press did.
   */
  async answered(actions: readonly string[], answer: 'ok' | 'cancel'): Promise<void> {
    const distinct = [...new Set(actions)]
    if (distinct.length === 0) return
    try {
      const at = this.#now().toISOString()
      await this.#db.orm
        .insert(mayAnswers)
        .values(distinct.map((action) => ({ action, answer, at })))
    } catch (err) {
      this.#log.error({ actions: distinct.length, err }, "couldn't count the owner's answer")
      return
    }
    if (answer !== 'ok') return
    // Each on its own: one that fails leaves the others to be offered.
    for (const action of distinct) {
      try {
        await this.#offer(action)
      } catch (err) {
        this.#log.warn({ action, err }, 'not offered')
      }
    }
  }

  async #offer(action: string): Promise<void> {
    const now = this.#now()
    const since = new Date(now.getTime() - TRUST_DAYS * DAY_MS).toISOString()
    const rows = await this.#db.orm
      .select({ answer: mayAnswers.answer })
      .from(mayAnswers)
      .where(and(eq(mayAnswers.action, action), gte(mayAnswers.at, since)))
      .orderBy(asc(mayAnswers.at), asc(mayAnswers.id))
    if (!earnsTrust(rows.map((r) => r.answer))) return
    const never = await neverReason(this.#checks, action)
    if (never !== null) {
      this.#log.info({ action, never }, 'not offered: on the never-list')
      return
    }
    const id = ownerOf(action)
    const name = this.#checks.plugin(id)?.manifest.name ?? id
    const label = this.#checks.action(action)?.contract.label ?? action
    // The offer is written first, so the once-in-30-days rule holds whatever comes next, a
    // restart included; a proposal that isn't filed takes it back out.
    const [offered] = await this.#db.orm
      .insert(mayAnswers)
      .values({ action, answer: 'offered', at: now.toISOString() })
      .returning({ id: mayAnswers.id })
    let row: { id: number }
    try {
      row = await this.#propose({
        kind: 'may',
        portal: id,
        from: MAY_FROM,
        ...trustText(name, label),
        payload: { action, from: 'ask', to: 'auto' },
      })
    } catch (err) {
      if (offered !== undefined) {
        await this.#db.orm.delete(mayAnswers).where(eq(mayAnswers.id, offered.id))
      }
      throw err
    }
    this.#log.info({ action, proposal: row.id }, 'offered to stop asking')
  }

  /** `core.auditTrim`: rows older than 30 days go. */
  async trim(now = this.#now()): Promise<number> {
    const before = new Date(now.getTime() - TRUST_DAYS * DAY_MS).toISOString()
    const gone = await this.#db.orm
      .delete(mayAnswers)
      .where(lt(mayAnswers.at, before))
      .returning({ id: mayAnswers.id })
    return gone.length
  }
}
