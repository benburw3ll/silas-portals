// The `proposals` and `proposal_events` tables (#148). A decision claims its row in one
// conditional statement (`WHERE state = 'pending'`), so two presses, or a press in Telegram
// racing a click in the hub, can't both win, and nothing applies twice. A new proposal is
// checked against the limits and written, with its event and the supersede of the one it
// replaces, in one immediate transaction: a failure leaves nothing half-written.
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
} from 'drizzle-orm'
import type { Db } from '../db/client.ts'
import { proposalEvents, proposals, PROPOSAL_STATES } from '../db/schema/core.ts'

export type ProposalRow = typeof proposals.$inferSelect
export type ProposalEventRow = typeof proposalEvents.$inferSelect
export type ProposalState = (typeof PROPOSAL_STATES)[number]
export type DecidedWhere = 'telegram' | 'hub'
export type EventWhere = 'silas' | 'portal' | 'telegram' | 'hub' | 'core'
export type ProposalEvent =
  'created' | 'edited' | 'approved' | 'applied' | 'apply-failed' | 'rejected' | 'expired'

export interface NewProposal {
  kind: string
  portal: string | null
  from: string
  title: string
  why: string
  /** Canonical JSON. */
  payload: string
  created: string
  expires: string
  replaces: number | null
}

/** What a new proposal's checks read, inside the transaction that writes it. */
export interface ProposalTx {
  /** Pending ones, of one source when `from` is given. */
  countPending(from?: string): number
  /**
   * The `created` times of one source's proposals made at or after `since`: new ones, or with
   * `revisions` the revisions the source made itself (not the owner's edits); none of the kinds
   * in `except`.
   */
  createdSince(
    from: string,
    since: string,
    revisions: boolean,
    except?: readonly string[],
  ): string[]
  pendingDuplicate(kind: string, payload: string): boolean
  /**
   * The payloads of one kind's proposals the owner declined (`rejected`, #1390): from one source
   * when `from` is given, from every source when it is null.
   */
  declined(kind: string, from: string | null): string[]
  get(id: number): ProposalRow | undefined
}

export class ProposalStore {
  readonly #db: Db

  constructor(db: Db) {
    this.#db = db
  }

  /**
   * Runs `check` and writes the proposal, its `created` event and, with `replaces`, the old one
   * claimed `superseded` with an `edited` event, all in one immediate transaction. `check`
   * throws to refuse; then nothing is written.
   */
  create(p: NewProposal, where: EventWhere, check: (tx: ProposalTx) => void): ProposalRow {
    return this.#db.orm.transaction(
      (tx) => {
        const view: ProposalTx = {
          countPending: (from) =>
            tx
              .select({ id: proposals.id })
              .from(proposals)
              .where(
                and(
                  eq(proposals.state, 'pending'),
                  from === undefined ? undefined : eq(proposals.from, from),
                ),
              )
              .all().length,
          createdSince: (from, since, revisions, except = []) =>
            tx
              .select({ created: proposals.created })
              .from(proposals)
              .innerJoin(
                proposalEvents,
                and(eq(proposalEvents.proposal, proposals.id), eq(proposalEvents.event, 'created')),
              )
              .where(
                and(
                  eq(proposals.from, from),
                  gte(proposals.created, since),
                  revisions
                    ? and(
                        isNotNull(proposals.replaces),
                        inArray(proposalEvents.where, ['silas', 'portal']),
                      )
                    : isNull(proposals.replaces),
                  except.length === 0 ? undefined : notInArray(proposals.kind, [...except]),
                ),
              )
              .all()
              .map((r) => r.created),
          pendingDuplicate: (kind, payload) =>
            tx
              .select({ id: proposals.id })
              .from(proposals)
              .where(
                and(
                  eq(proposals.kind, kind),
                  eq(proposals.payload, payload),
                  eq(proposals.state, 'pending'),
                  // The one a revision replaces may carry the same change.
                  p.replaces === null ? undefined : ne(proposals.id, p.replaces),
                ),
              )
              .all().length > 0,
          declined: (kind, from) =>
            tx
              .select({ payload: proposals.payload })
              .from(proposals)
              .where(
                and(
                  eq(proposals.kind, kind),
                  eq(proposals.state, 'rejected'),
                  from === null ? undefined : eq(proposals.from, from),
                ),
              )
              .all()
              .map((r) => r.payload),
          get: (id) => tx.select().from(proposals).where(eq(proposals.id, id)).all()[0],
        }
        check(view)
        const [row] = tx
          .insert(proposals)
          .values({ ...p, state: 'pending' })
          .returning()
          .all()
        if (row === undefined) throw new Error('the proposal insert returned no row')
        tx.insert(proposalEvents)
          .values({ proposal: row.id, at: p.created, event: 'created', where })
          .run()
        if (p.replaces !== null) {
          const gone = tx
            .update(proposals)
            .set({ state: 'superseded', decidedAt: p.created })
            .where(and(eq(proposals.id, p.replaces), eq(proposals.state, 'pending')))
            .returning({ id: proposals.id })
            .all()
          // The check saw it pending in this same transaction; anything else is a bug.
          if (gone.length !== 1) throw new Error('the superseded proposal was not pending')
          tx.insert(proposalEvents)
            .values({
              proposal: p.replaces,
              at: p.created,
              event: 'edited',
              where,
              detail: `superseded by ${String(row.id)}`,
            })
            .run()
        }
        return row
      },
      { behavior: 'immediate' },
    )
  }

  async get(id: number): Promise<ProposalRow | undefined> {
    const [row] = await this.#db.orm.select().from(proposals).where(eq(proposals.id, id))
    return row
  }

  /** Every pending proposal, the soonest to expire first. */
  async pending(): Promise<ProposalRow[]> {
    return await this.#db.orm
      .select()
      .from(proposals)
      .where(eq(proposals.state, 'pending'))
      .orderBy(asc(proposals.expires), asc(proposals.id))
  }

  /** Decided ones (any state but pending) made at or after `since`, newest first. */
  async history(since: string, limit: number): Promise<ProposalRow[]> {
    return await this.#db.orm
      .select()
      .from(proposals)
      .where(
        and(
          inArray(
            proposals.state,
            PROPOSAL_STATES.filter((s) => s !== 'pending'),
          ),
          gte(proposals.created, since),
        ),
      )
      .orderBy(desc(proposals.id))
      .limit(limit)
  }

  /**
   * Moves a pending proposal to `to` in one conditional statement, recording when and where,
   * with its event in the same transaction. Answers whether this call moved it: false when it
   * was no longer pending (the other door won), and then nothing is written.
   */
  claim(
    id: number,
    to: 'approved' | 'rejected' | 'expired',
    at: string,
    where: DecidedWhere | null,
  ): boolean {
    return this.#db.orm.transaction(
      (tx) => {
        const moved = tx
          .update(proposals)
          .set({ state: to, decidedAt: at, decidedWhere: where })
          .where(and(eq(proposals.id, id), eq(proposals.state, 'pending')))
          .returning({ id: proposals.id })
          .all()
        if (moved.length !== 1) return false
        tx.insert(proposalEvents)
          .values({ proposal: id, at, event: to, where: where ?? 'core' })
          .run()
        return true
      },
      { behavior: 'immediate' },
    )
  }

  /** An approved proposal's apply: done (with a note, maybe) or failed with its reason. */
  settle(
    id: number,
    outcome: { state: 'approved' | 'failed'; reason: string | null },
    event: { at: string; event: 'applied' | 'apply-failed'; where: EventWhere },
  ): void {
    this.#db.orm.transaction(
      (tx) => {
        tx.update(proposals)
          .set({ state: outcome.state, reason: outcome.reason, settledAt: event.at })
          .where(and(eq(proposals.id, id), eq(proposals.state, 'approved')))
          .run()
        tx.insert(proposalEvents)
          .values({ proposal: id, ...event, detail: outcome.reason })
          .run()
      },
      { behavior: 'immediate' },
    )
  }

  async setMessage(id: number, chat: number, message: number): Promise<void> {
    await this.#db.orm.update(proposals).set({ chat, message }).where(eq(proposals.id, id))
  }

  async addEvent(
    id: number,
    at: string,
    event: ProposalEvent,
    where: EventWhere,
    detail: string | null = null,
  ): Promise<void> {
    await this.#db.orm.insert(proposalEvents).values({ proposal: id, at, event, where, detail })
  }

  /** A proposal's events, oldest first. */
  async events(id: number): Promise<ProposalEventRow[]> {
    return await this.#db.orm
      .select()
      .from(proposalEvents)
      .where(eq(proposalEvents.proposal, id))
      .orderBy(asc(proposalEvents.id))
  }

  /**
   * Marks every pending proposal that expired by `at` as expired, each with an `expired` event,
   * in one transaction; answers the rows it moved, as they are now.
   */
  expireDue(at: string): ProposalRow[] {
    return this.#db.orm.transaction(
      (tx) => {
        const rows = tx
          .update(proposals)
          .set({ state: 'expired', decidedAt: at })
          .where(and(eq(proposals.state, 'pending'), lte(proposals.expires, at)))
          .returning()
          .all()
        for (const r of rows) {
          tx.insert(proposalEvents)
            .values({ proposal: r.id, at, event: 'expired', where: 'core' })
            .run()
        }
        return rows
      },
      { behavior: 'immediate' },
    )
  }

  /** Approved ones whose apply was never settled: core stopped between the claim and it. */
  async unsettled(): Promise<ProposalRow[]> {
    return await this.#db.orm
      .select()
      .from(proposals)
      .where(and(eq(proposals.state, 'approved'), isNull(proposals.settledAt)))
  }

  /** Drops events from before `before`; answers how many. */
  async trimEvents(before: string): Promise<number> {
    const gone = await this.#db.orm
      .delete(proposalEvents)
      .where(lt(proposalEvents.at, before))
      .returning({ id: proposalEvents.id })
    return gone.length
  }
}
