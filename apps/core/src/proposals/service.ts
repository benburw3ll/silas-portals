// The proposals inbox (#148): a change Silas or a portal suggests waits here for the owner's
// one-button OK, with an expiry and a history. Each kind registers its payload schema and its
// applier; an applier runs only on Approve, after the claim that stops a double press, and its
// outcome is recorded after it. A crash between the claim and the record leaves an approved row
// with no outcome: `sweep()` at start marks it failed, so nothing reads "Approved" that isn't.
//
// Logs hold ids, kinds and states, never a title, a why or a payload.
import { squash } from '@silas/sdk'
import type { z } from 'zod'
import type { Logger } from '../log.ts'
import { dayKey } from '../time.ts'
import { canonicalJson } from './kinds.ts'
import type {
  DecidedWhere,
  EventWhere,
  ProposalEventRow,
  ProposalRow,
  ProposalStore,
} from './store.ts'
import { changeLine, type ActionLabel } from './words.ts'

export const PROPOSAL_TTL_MS = 7 * 24 * 60 * 60_000
export const MAX_PENDING = 20
export const MAX_FROM_SILAS_PER_DAY = 3
/** One portal's pending ones, so one portal can't fill the inbox. */
export const MAX_PENDING_PER_PORTAL = 5
/** Revisions a source makes itself in a day (the owner's edits don't count). */
export const MAX_REVISIONS_PER_DAY = 10
export const MAX_TITLE_LEN = 120
export const MAX_WHY_LEN = 300
/** Events are kept this long. */
export const EVENT_KEEP_MS = 400 * 24 * 60 * 60_000
const DAY_MS = 24 * 60 * 60_000
/** The reason the start-up sweep gives: the apply may or may not have landed. */
export const SWEPT = 'core stopped while applying it: the change may or may not have been made'

export const PROPOSAL_ERRORS = [
  'invalid_proposal',
  'too_many_pending',
  'daily_limit',
  'duplicate',
  'declined_before',
  'unknown_proposal',
  'not_pending',
  'expired',
] as const
export type ProposalErrorCode = (typeof PROPOSAL_ERRORS)[number]

const MESSAGES: Record<ProposalErrorCode, string> = {
  invalid_proposal: 'That proposal is not valid.',
  // Each throw names the limit it reached as its problem: there are two of each.
  too_many_pending: 'Too many proposals are waiting.',
  daily_limit: "That is today's limit.",
  duplicate: 'The same proposal is already waiting.',
  declined_before: "The owner declined this one before: don't suggest it again.",
  unknown_proposal: 'No such proposal.',
  not_pending: 'That proposal was already decided.',
  expired: 'That proposal has expired.',
}

export class ProposalError extends Error {
  override name = 'ProposalError'
  readonly code: ProposalErrorCode
  readonly problems: readonly string[]
  constructor(code: ProposalErrorCode, problems: readonly string[] = []) {
    super(problems.length > 0 ? `${MESSAGES[code]} ${problems.join('; ')}` : MESSAGES[code])
    this.code = code
    this.problems = problems
  }
}

/**
 * What a kind applies on Approve: a note on what it did, or it throws with the reason. A kind with
 * its own buttons gets the pressed one as `choice` (#513), always one of its approving buttons;
 * any other kind gets null.
 */
export type Applier = (
  payload: unknown,
  ctx: { proposal: ProposalRow; choice: string | null },
) => Promise<{ reason: string | null }>

/** A kind's own button (#513): its id, its words, and whether it approves or declines. */
export interface ProposalButton {
  id: string
  text: string
  settles: 'approved' | 'rejected'
}

export interface ProposalKindDef {
  schema: z.ZodType
  apply: Applier
  /** Whom the kind is taken from (`silas` or `portal:<id>`); anyone when not given. */
  takesFrom?: (from: string) => boolean
  /**
   * Its own buttons in place of Approve, Edit and Decline (#513): an approving one runs the
   * applier with it as `choice`, a declining one declines. Such a kind has no Edit.
   */
  buttons?: readonly ProposalButton[]
  /** Only core files it (a job of its own), never Silas's tools or a portal (#513). */
  coreOnly?: boolean
  /**
   * Why a checked payload can't be made as things are now, in plain words, or null (#305). Asked
   * when it is filed; the applier asks again on Approve.
   */
  check?: (payload: unknown) => string | null
  /**
   * Left out of Silas's daily count (#671): a kind Silas files only for what the owner asked,
   * through a checked tool. The pending limits still hold.
   */
  uncounted?: boolean
  /**
   * Declined once, never filed again (#1390): what makes two of its checked payloads the same
   * suggestion. A new one from its source whose key equals a declined (`rejected`) one's of the
   * same kind is refused with `declined_before`: Silas's against every source's declines, a
   * portal's against its own only, so a portal never learns what the owner declined elsewhere.
   * The owner's own edit is not refused. Kinds without it may be suggested again.
   */
  declinedKey?: (payload: unknown) => string
}

export interface ProposeInput {
  kind: string
  portal?: string | null
  /** `silas` or `portal:<id>`. */
  from: string
  title: string
  why: string
  payload: unknown
  replaces?: number | null
}

/** A door's listener; `choice` is the kind's own button an approval was pressed with (#513). */
type Listener = (p: ProposalRow, choice?: string) => void | Promise<void>
type Topic = 'created' | 'expired' | 'decided'

export class ProposalService {
  readonly #store: ProposalStore
  readonly #log: Logger
  readonly #now: () => Date
  readonly #timeZone: () => string
  readonly #kinds = new Map<string, ProposalKindDef>()
  readonly #listeners: Record<Topic, Listener[]> = { created: [], expired: [], decided: [] }
  readonly #actionLabel: ActionLabel

  constructor(deps: {
    store: ProposalStore
    log: Logger
    now?: () => Date
    timeZone: () => string
    /** A running portal's action label (#812), for the change line; none when not given. */
    actionLabel?: ActionLabel
  }) {
    this.#store = deps.store
    this.#log = deps.log.child({ component: 'proposals' })
    this.#now = deps.now ?? (() => new Date())
    this.#timeZone = deps.timeZone
    this.#actionLabel = deps.actionLabel ?? (() => undefined)
  }

  get store(): ProposalStore {
    return this.#store
  }

  /** The one line both doors show for a proposal's change (#148), actions by their labels. */
  changeLine(p: Pick<ProposalRow, 'kind' | 'payload'>): string {
    return changeLine(p.kind, JSON.parse(p.payload) as unknown, this.#actionLabel)
  }

  /** Registers a kind's payload schema and applier, once. */
  register(kind: string, def: ProposalKindDef): void {
    if (this.#kinds.has(kind)) throw new Error(`proposal kind "${kind}" is registered already`)
    this.#kinds.set(kind, def)
  }

  /** A door's listener: `created` for a new one, `expired`, and `decided` after any decision. */
  on(topic: Topic, listener: Listener): void {
    this.#listeners[topic].push(listener)
  }

  /** The kind's checked payload; throws `invalid_proposal` naming each problem. */
  parse(kind: string, payload: unknown): unknown {
    const def = this.#kinds.get(kind)
    if (def === undefined) throw new ProposalError('invalid_proposal', [`kind: no kind "${kind}"`])
    const parsed = def.schema.safeParse(payload)
    if (!parsed.success) {
      throw new ProposalError(
        'invalid_proposal',
        parsed.error.issues.map(
          (i) => `${['payload', ...i.path.map(String)].join('.')}: ${i.message}`,
        ),
      )
    }
    return parsed.data
  }

  /**
   * Stores a new pending proposal after its checks: the kind's schema, at most 20 pending, at
   * most 3 a day from Silas (the owner's day; a revision with `replaces` or an `uncounted` kind
   * doesn't count), no
   * pending duplicate, none the owner declined before (a kind with `declinedKey`), and `replaces`
   * naming a pending one, which it supersedes.
   */
  async propose(
    input: ProposeInput,
    where: EventWhere,
    /**
     * `quiet`: no door is told it was made (#305), because the message that files it carries its
     * button. It waits in the inbox like any other.
     */
    opts: { quiet?: boolean } = {},
  ): Promise<ProposalRow> {
    const parsed = this.parse(input.kind, input.payload)
    const payload = canonicalJson(parsed)
    // The owner's own edit in a door may say what they declined before; a source may not.
    const keyOf =
      where === 'hub' || where === 'telegram' ? undefined : this.#kinds.get(input.kind)?.declinedKey
    const key = keyOf?.(parsed)
    if (this.#kinds.get(input.kind)?.coreOnly === true && where !== 'core') {
      throw new ProposalError('invalid_proposal', [
        `kind: only core files a "${input.kind}" proposal`,
      ])
    }
    if (this.#kinds.get(input.kind)?.takesFrom?.(input.from) === false) {
      throw new ProposalError('invalid_proposal', [
        `kind: core takes a "${input.kind}" proposal only from a portal allowed to make one`,
      ])
    }
    const no = this.#kinds.get(input.kind)?.check?.(parsed) ?? null
    if (no !== null) throw new ProposalError('invalid_proposal', [no])
    const title = squash(input.title)
    const why = squash(input.why)
    const problems: string[] = []
    if (title === '' || title.length > MAX_TITLE_LEN) {
      problems.push(`title: one line of 1 to ${String(MAX_TITLE_LEN)} characters`)
    }
    if (why === '' || why.length > MAX_WHY_LEN) {
      problems.push(`why: one line of 1 to ${String(MAX_WHY_LEN)} characters`)
    }
    if (problems.length > 0) throw new ProposalError('invalid_proposal', problems)
    const now = this.#now()
    const tz = this.#timeZone()
    const today = dayKey(now, tz)
    const replaces = input.replaces ?? null
    const uncounted = [...this.#kinds].filter(([, d]) => d.uncounted === true).map(([k]) => k)
    const row = this.#store.create(
      {
        kind: input.kind,
        portal: input.portal ?? null,
        from: input.from,
        title,
        why,
        payload,
        created: now.toISOString(),
        expires: new Date(now.getTime() + PROPOSAL_TTL_MS).toISOString(),
        replaces,
      },
      where,
      (tx) => {
        if (replaces !== null) {
          const old = tx.get(replaces)
          if (old === undefined) throw new ProposalError('unknown_proposal')
          if (old.state !== 'pending') throw new ProposalError('not_pending')
          if (old.expires <= now.toISOString()) throw new ProposalError('expired')
          // A revision stays what it was and whose it was: Silas can't take over a portal's.
          if (old.kind !== input.kind || old.from !== input.from) {
            throw new ProposalError('invalid_proposal', [
              'replaces: a revision keeps the kind and the source of the one it replaces',
            ])
          }
        }
        // A revision leaves the counts as they were.
        if (replaces === null) {
          if (tx.countPending() >= MAX_PENDING) {
            throw new ProposalError('too_many_pending', [`${String(MAX_PENDING)} in all`])
          }
          if (input.from !== 'silas' && tx.countPending(input.from) >= MAX_PENDING_PER_PORTAL) {
            throw new ProposalError('too_many_pending', [
              `${String(MAX_PENDING_PER_PORTAL)} from this source`,
            ])
          }
        }
        // The owner's day, never UTC's: any of today's lies within the last two days.
        const since = new Date(now.getTime() - 2 * DAY_MS).toISOString()
        const todays = (revisions: boolean, except: readonly string[] = []) =>
          tx
            .createdSince(input.from, since, revisions, except)
            .filter((c) => dayKey(new Date(c), tz) === today).length
        if (
          input.from === 'silas' &&
          replaces === null &&
          !uncounted.includes(input.kind) &&
          todays(false, uncounted) >= MAX_FROM_SILAS_PER_DAY
        ) {
          throw new ProposalError('daily_limit', [
            `${String(MAX_FROM_SILAS_PER_DAY)} new from the assistant`,
          ])
        }
        // A source revising its own (not the owner's edit) has a daily limit too.
        const own = where === 'silas' || where === 'portal'
        if (replaces !== null && own && todays(true) >= MAX_REVISIONS_PER_DAY) {
          throw new ProposalError('daily_limit', [`${String(MAX_REVISIONS_PER_DAY)} revisions`])
        }
        if (tx.pendingDuplicate(input.kind, payload)) throw new ProposalError('duplicate')
        if (
          keyOf !== undefined &&
          tx
            .declined(input.kind, input.from === 'silas' ? null : input.from)
            .some((p) => keyOf(JSON.parse(p) as unknown) === key)
        ) {
          throw new ProposalError('declined_before')
        }
      },
    )
    this.#log.info({ id: row.id, kind: row.kind, state: row.state, replaces }, 'proposal made')
    // The one it superseded is decided too, so a door can drop its buttons.
    if (replaces !== null) {
      const old = await this.#store.get(replaces)
      if (old !== undefined) await this.#tell('decided', old)
    }
    if (opts.quiet !== true) await this.#tell('created', row)
    return row
  }

  /**
   * Applies a pending proposal: the owner's press in Telegram or an admin's call in the hub.
   * Those two are its only callers, by rule (#148): Silas has no approve tool, and ctx.proposals
   * only proposes. The claim comes first, so a second press finds it decided and nothing applies
   * twice; then the applier; then its outcome. A failed apply is `failed` with its reason.
   */
  async approve(id: number, where: DecidedWhere, choice?: string): Promise<ProposalRow> {
    const row = await this.#pendingOrThrow(id)
    const def = this.#kinds.get(row.kind)
    // Before the claim: a choice that isn't one of the kind's approving buttons, or one sent to a
    // kind without buttons, decides nothing.
    const approving = (def?.buttons ?? []).filter((b) => b.settles === 'approved').map((b) => b.id)
    const fits =
      def?.buttons === undefined
        ? choice === undefined
        : choice !== undefined && approving.includes(choice)
    if (!fits) throw new ProposalError('invalid_proposal', ['choice: not one of its buttons'])
    const at = this.#now().toISOString()
    if (!this.#store.claim(id, 'approved', at, where)) throw await this.#decided(id)
    let outcome: { state: 'approved' | 'failed'; reason: string | null }
    try {
      if (def === undefined) throw new Error(`no applier for "${row.kind}"`)
      // Its source is checked again: one taken off the allow-list since applies nothing.
      if (def.takesFrom?.(row.from) === false) {
        throw new Error(`core no longer takes a "${row.kind}" proposal from its source`)
      }
      const payload = this.parse(row.kind, JSON.parse(row.payload) as unknown)
      const { reason } = await def.apply(payload, { proposal: row, choice: choice ?? null })
      outcome = { state: 'approved', reason }
    } catch (err) {
      const reason =
        err instanceof ProposalError && err.problems.length > 0
          ? err.problems.join('; ')
          : err instanceof Error
            ? err.message
            : String(err)
      outcome = { state: 'failed', reason: reason.slice(0, 500) }
    }
    this.#store.settle(id, outcome, {
      at: this.#now().toISOString(),
      event: outcome.state === 'approved' ? 'applied' : 'apply-failed',
      where,
    })
    this.#log.info({ id, kind: row.kind, state: outcome.state, choice }, 'proposal approved')
    const after = await this.#mustGet(id)
    await this.#tell('decided', after, outcome.state === 'approved' ? choice : undefined)
    return after
  }

  /** Declines a pending proposal. */
  async reject(id: number, where: DecidedWhere): Promise<ProposalRow> {
    const row = await this.#pendingOrThrow(id)
    const at = this.#now().toISOString()
    if (!this.#store.claim(id, 'rejected', at, where)) throw await this.#decided(id)
    this.#log.info({ id, kind: row.kind, state: 'rejected' }, 'proposal rejected')
    const after = await this.#mustGet(id)
    await this.#tell('decided', after)
    return after
  }

  /**
   * The owner's edit: a new proposal with the change, which supersedes this one (the old one
   * gets an `edited` event, the new one `created`). It keeps who it came from; a revision is
   * not counted against Silas's daily limit.
   */
  async edit(
    id: number,
    patch: { title?: string; why?: string; payload?: unknown },
    where: DecidedWhere,
  ): Promise<ProposalRow> {
    const old = await this.#pendingOrThrow(id)
    if (this.#kinds.get(old.kind)?.buttons !== undefined) {
      throw new ProposalError('invalid_proposal', [
        'kind: its own buttons decide it; it has no edit',
      ])
    }
    return await this.propose(
      {
        kind: old.kind,
        portal: old.portal,
        from: old.from,
        title: patch.title ?? old.title,
        why: patch.why ?? old.why,
        payload: patch.payload ?? (JSON.parse(old.payload) as unknown),
        replaces: id,
      },
      where,
    )
  }

  /** Marks the pending ones whose 7 days are up as expired; answers them. */
  async expireDue(): Promise<ProposalRow[]> {
    const rows = this.#store.expireDue(this.#now().toISOString())
    for (const r of rows) {
      this.#log.info({ id: r.id, kind: r.kind, state: r.state }, 'proposal expired')
      await this.#tell('expired', r)
    }
    return rows
  }

  /** Drops events older than 400 days; answers how many. */
  async trim(): Promise<number> {
    return await this.#store.trimEvents(
      new Date(this.#now().getTime() - EVENT_KEEP_MS).toISOString(),
    )
  }

  /**
   * At start: an approved proposal with no outcome means core stopped between the claim and the
   * apply's record. It is marked failed, since whether it applied isn't known for sure.
   */
  async sweep(): Promise<number> {
    const rows = await this.#store.unsettled()
    for (const r of rows) {
      this.#store.settle(
        r.id,
        { state: 'failed', reason: SWEPT },
        { at: this.#now().toISOString(), event: 'apply-failed', where: 'core' },
      )
      this.#log.warn({ id: r.id, kind: r.kind, state: 'failed' }, 'proposal swept')
    }
    return rows.length
  }

  /** A kind's own buttons (#513), or null for Approve, Edit and Decline. */
  buttonsOf(kind: string): readonly ProposalButton[] | null {
    return this.#kinds.get(kind)?.buttons ?? null
  }

  async get(id: number): Promise<ProposalRow | undefined> {
    return await this.#store.get(id)
  }

  async events(id: number): Promise<ProposalEventRow[]> {
    return await this.#store.events(id)
  }

  async pending(): Promise<ProposalRow[]> {
    return await this.#store.pending()
  }

  /** The decided ones of the last 30 days, at most 20, newest first. */
  async history(): Promise<ProposalRow[]> {
    const since = new Date(this.#now().getTime() - 30 * DAY_MS).toISOString()
    return await this.#store.history(since, 20)
  }

  now(): Date {
    return this.#now()
  }

  /** A pending row, or the error a door answers: unknown, not pending, or expired (marked so). */
  async #pendingOrThrow(id: number): Promise<ProposalRow> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new ProposalError('unknown_proposal')
    if (row.state !== 'pending') throw new ProposalError('not_pending')
    const at = this.#now().toISOString()
    if (row.expires <= at) {
      if (this.#store.claim(id, 'expired', at, null)) {
        this.#log.info({ id, kind: row.kind, state: 'expired' }, 'proposal expired')
        await this.#tell('expired', await this.#mustGet(id))
      }
      throw new ProposalError('expired')
    }
    return row
  }

  /** The error for a claim the other door won. */
  async #decided(id: number): Promise<ProposalError> {
    const row = await this.#store.get(id)
    return new ProposalError(row?.state === 'expired' ? 'expired' : 'not_pending')
  }

  async #mustGet(id: number): Promise<ProposalRow> {
    const row = await this.#store.get(id)
    if (row === undefined) throw new ProposalError('unknown_proposal')
    return row
  }

  /** Tells the doors; a listener that throws is logged and never fails the write. */
  async #tell(topic: Topic, row: ProposalRow, choice?: string): Promise<void> {
    for (const l of this.#listeners[topic]) {
      try {
        await l(row, choice)
      } catch (err) {
        this.#log.warn(
          { id: row.id, topic, error: err instanceof Error ? err.name : typeof err },
          'a proposal listener failed',
        )
      }
    }
  }
}
