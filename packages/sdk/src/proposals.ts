/**
 * The kinds a portal may propose (#148). Core takes a `nudge` (a lock rule, ADR-0037) only from a
 * portal on its allow-list. A `memory` fact (#151) is saved only on the owner's Approve.
 */
export type ProposalKind = 'automation' | 'rule' | 'nudge' | 'memory'

export interface ProposalInput {
  kind: ProposalKind
  /** One line, at most 120 characters: what the owner sees first. */
  title: string
  /** One line, at most 300 characters: why the portal suggests it. */
  why: string
  /**
   * Checked by core per kind: a rule is `{ text }`; an automation is
   * `{ slug?, title, description?, spec, params? }`, as `POST /v1/automations` takes it; a nudge
   * is `{ nudge, time, room }`: a lock nudge's name, "HH:MM" and a room id from the lights portal;
   * a memory fact is `{ text, portal, sensitivity?, source?, confidence?, finding? }` (#151).
   */
  payload: unknown
  /** A pending proposal of this portal's that this one revises (it is superseded). */
  replaces?: number
}

export interface ProposalReceipt {
  id: number
  state: string
  expires: string
}

/**
 * A suggestion for the owner's inbox (#148). It changes nothing until the owner presses Approve
 * in Telegram or the hub; a portal can only propose, never approve. Core records it as this
 * portal's (`from: portal:<id>`) whatever the input says. Rejects with an ActionError naming the
 * code: `invalid_proposal`, `too_many_pending` (20 in all, or 5 of this portal's), `duplicate`,
 * `declined_before` (a memory fact the owner declined before, #1390), `daily_limit` (10
 * revisions a day), `unknown_proposal`, `not_pending` or `expired`.
 */
export interface PluginProposals {
  propose(input: ProposalInput): Promise<ProposalReceipt>
}
