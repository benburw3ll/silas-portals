// The portal's only writes to GitHub (ADR-0067 decision 2, ADR-0072 decision 1): a card's lane, a
// card's place, an issue's milestone and an issue's place under its card; and for the deletes, an
// issue closed as not planned with its milestone cleared, an issue taken off its card, an issue
// closed as not planned alone, and a milestone deleted. By kind, and nothing else: no issue is
// deleted for good. No caller
// hands this file a path, a method or a query: it builds each request itself from ids it checks
// first, never follows a redirect, and sends the one constant document for a card's place.
// No other file of the portal's server names a write method (test/write-surface.test.ts).
// Errors carry GitHub's status and plain words, never a response body or the token.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { RepoName } from '../contract.ts'
import { API, apiHeaders, CALL_MS, errorCode, GitHubError, type Fetch } from './api.ts'

/** A node id or an option id as it may go to GitHub. */
const NODE = /^[A-Za-z0-9_=-]{1,200}$/
/** A GitHub login as it may sit in a path. */
const LOGIN = /^[A-Za-z0-9-]{1,39}$/

/** A card's place in its Project's order: right after another item, or first without one. */
const PLACE_CARD =
  'mutation($p: ID!, $i: ID!, $a: ID) { updateProjectV2ItemPosition(input: {projectId: $p, itemId: $i, afterId: $a}) { clientMutationId } }'

/** One write, by kind, with the ids the portal read. */
export type Write =
  | {
      kind: 'card-lane'
      account: string
      /** The Project's number, the item's REST id, the lane field's id and the option's id. */
      project: number
      item: number
      field: number
      option: string
    }
  | {
      kind: 'card-place'
      /** The Project's and the item's node ids; `after` the item to sit after, null for first. */
      project: string
      item: string
      after: string | null
    }
  | { kind: 'issue-milestone'; repo: string; issue: number; milestone: number }
  | {
      kind: 'issue-place'
      repo: string
      /** The card's issue number, and the issues' REST ids. */
      card: number
      issue: number
      place: { after: number } | { before: number }
    }
  /** Delete issue: closed as not planned, its milestone cleared (ADR-0072). */
  | { kind: 'issue-close'; repo: string; issue: number }
  /** Delete issue's second step: off its card, by the card's number and the issue's REST id. */
  | { kind: 'issue-unlink'; repo: string; card: number; issue: number }
  /** Closed as not planned alone: a deleted milestone's open issue, and its card's own issue. */
  | { kind: 'issue-drop'; repo: string; issue: number }
  /** A milestone deleted for good, by its number. */
  | { kind: 'milestone-delete'; repo: string; milestone: number }

const wrong = () => new GitHubError('A move named something that looked wrong.')
const num = (v: number): number => {
  if (!Number.isSafeInteger(v) || v < 1) throw wrong()
  return v
}
const node = (v: string): string => {
  if (!NODE.test(v)) throw wrong()
  return v
}
const login = (v: string): string => {
  if (!LOGIN.test(v)) throw wrong()
  return v
}
const repo = (v: string): string => {
  if (!RepoName.safeParse(v).success) throw wrong()
  return v
}

/** The request for one write, from checked ids only; a delete has no body. */
function requestOf(w: Write): {
  method: 'PATCH' | 'POST' | 'DELETE'
  path: string
  body: object | null
} {
  switch (w.kind) {
    case 'card-lane':
      return {
        method: 'PATCH',
        path: `/users/${login(w.account)}/projectsV2/${String(num(w.project))}/items/${String(num(w.item))}`,
        body: { fields: [{ id: num(w.field), value: node(w.option) }] },
      }
    case 'card-place':
      return {
        method: 'POST',
        path: '/graphql',
        body: {
          query: PLACE_CARD,
          variables: {
            p: node(w.project),
            i: node(w.item),
            ...(w.after === null ? {} : { a: node(w.after) }),
          },
        },
      }
    case 'issue-milestone':
      return {
        method: 'PATCH',
        path: `/repos/${repo(w.repo)}/issues/${String(num(w.issue))}`,
        body: { milestone: num(w.milestone) },
      }
    case 'issue-place':
      return {
        method: 'PATCH',
        path: `/repos/${repo(w.repo)}/issues/${String(num(w.card))}/sub_issues/priority`,
        body: {
          sub_issue_id: num(w.issue),
          ...('after' in w.place
            ? { after_id: num(w.place.after) }
            : { before_id: num(w.place.before) }),
        },
      }
    case 'issue-close':
      return {
        method: 'PATCH',
        path: `/repos/${repo(w.repo)}/issues/${String(num(w.issue))}`,
        body: { state: 'closed', state_reason: 'not_planned', milestone: null },
      }
    case 'issue-unlink':
      return {
        method: 'DELETE',
        path: `/repos/${repo(w.repo)}/issues/${String(num(w.card))}/sub_issue`,
        body: { sub_issue_id: num(w.issue) },
      }
    case 'issue-drop':
      return {
        method: 'PATCH',
        path: `/repos/${repo(w.repo)}/issues/${String(num(w.issue))}`,
        body: { state: 'closed', state_reason: 'not_planned' },
      }
    case 'milestone-delete':
      return {
        method: 'DELETE',
        path: `/repos/${repo(w.repo)}/milestones/${String(num(w.milestone))}`,
        body: null,
      }
  }
}

/** Plain words for a status GitHub answered a write with. */
function refusal(status: number): string {
  if (status === 401) return 'GitHub refused the token.'
  if (status === 429) return "GitHub's hourly limit is spent."
  if (status === 403) return "GitHub didn't let the token make this change."
  if (status === 404) return "GitHub doesn't show this to the token."
  if (status === 422) return "GitHub didn't take this change."
  return `GitHub answered ${String(status)}.`
}

/** Whether a write failed because GitHub didn't let the token make it (403, not a spent limit). */
export const forbidden = (err: unknown): boolean =>
  err instanceof GitHubError && err.status === 403 && err.message === refusal(403)

/** GitHub's answer to the place document: a failure comes back as 200 with `errors`. */
const Placed = z.looseObject({
  data: z.looseObject({ updateProjectV2ItemPosition: z.unknown() }).nullish(),
  errors: z.array(z.looseObject({ type: z.string().nullish() })).nullish(),
})

/**
 * Makes one write. Answers the REST calls left this hour (null for the place document, which
 * spends another budget). Throws a GitHubError with GitHub's status and plain words.
 */
export async function write(
  ctx: PluginContext,
  http: Fetch,
  token: string,
  w: Write,
): Promise<number | null> {
  const req = requestOf(w)
  let res: Response
  try {
    res = await http(`${API}${req.path}`, {
      method: req.method,
      headers:
        req.body === null
          ? apiHeaders(token)
          : { ...apiHeaders(token), 'content-type': 'application/json' },
      ...(req.body === null ? {} : { body: JSON.stringify(req.body) }),
      redirect: 'error',
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(CALL_MS)]),
    })
  } catch (err) {
    if (ctx.signal.aborted) throw err
    throw new GitHubError("Couldn't reach GitHub.", 0, errorCode(err))
  }
  const left = Number.parseInt(res.headers.get('x-ratelimit-remaining') ?? '', 10)
  const limited =
    res.status === 429 || (res.status === 403 && (left === 0 || res.headers.has('retry-after')))
  if (limited) throw new GitHubError(refusal(429), res.status)
  if (!res.ok) throw new GitHubError(refusal(res.status), res.status)
  if (w.kind !== 'card-place') {
    await res.body?.cancel()
    return Number.isFinite(left) && left >= 0 ? left : null
  }
  const answer = Placed.safeParse(await res.json().catch(() => null))
  const errors = answer.success ? (answer.data.errors ?? []) : []
  const placed = answer.success && answer.data.data?.updateProjectV2ItemPosition != null
  if (errors.length > 0 || !placed) {
    const type = errors[0]?.type
    const status = type === 'FORBIDDEN' ? 403 : type === 'NOT_FOUND' ? 404 : 422
    throw new GitHubError(refusal(status), status)
  }
  return null
}
