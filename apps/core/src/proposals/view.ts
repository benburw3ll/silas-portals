// A proposal as the hub sees it (#148): `GET /v1/proposals` and the decisions answer these.
import type { ProposalEventRow, ProposalRow } from './store.ts'
import { changeLine } from './words.ts'

export interface ProposalView {
  id: number
  kind: string
  portal: string | null
  from: string
  title: string
  why: string
  /** The one line each door shows for the change. */
  change: string
  payload: unknown
  state: ProposalRow['state']
  created: string
  expires: string
  decidedAt: string | null
  decidedWhere: string | null
  /** Why an apply failed, or a note on what applying did. */
  reason: string | null
  replaces: number | null
}

export interface ProposalEventView {
  at: string
  event: string
  where: string
  detail: string | null
}

/** `change`: the service's change line (actions by their labels, #812); else the plain one. */
export function proposalView(
  p: ProposalRow,
  change: (p: ProposalRow) => string = (row) => changeLine(row.kind, JSON.parse(row.payload)),
): ProposalView {
  const payload = JSON.parse(p.payload) as unknown
  return {
    id: p.id,
    kind: p.kind,
    portal: p.portal,
    from: p.from,
    title: p.title,
    why: p.why,
    change: change(p),
    payload,
    state: p.state,
    created: p.created,
    expires: p.expires,
    decidedAt: p.decidedAt,
    decidedWhere: p.decidedWhere,
    reason: p.reason,
    replaces: p.replaces,
  }
}

export const eventView = (e: ProposalEventRow): ProposalEventView => ({
  at: e.at,
  event: e.event,
  where: e.where,
  detail: e.detail,
})
