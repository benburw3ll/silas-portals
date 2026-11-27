// A fake GitHub with boards (no network): two made-up Projects and three made-up repositories,
// their fields, items, milestones and sub-issues as GitHub's REST API answers them, and the four
// writes a move makes (ADR-0067), applied to the world so a re-read sees them.
// Synthetic data only.
import { ALPHA, fakeGitHub, harness, LOGIN, world, type FakeAi } from './fake-github.ts'

export const BETA = `${LOGIN}/beta`
export const GAMMA = `${LOGIN}/gamma`
export const LABEL = 'milestone card'

export interface FakeIssue {
  repo: string
  number: number
  id: number
  title: string
  open: boolean
  milestone: number | null
  labels: string[]
  body: string | null
  /** Its sub-issues' numbers, in the card's order. */
  subs: number[]
  /** GitHub's stamp of its last change; DEFAULT_UPDATED when left out. */
  updatedAt?: string
  /** Sub-issues of other repositories, after `subs`: GitHub lets a card hold them. */
  elsewhere?: { repo: string; number: number }[]
  /** Why a closed issue closed: "completed" when left out. */
  stateReason?: string
}
/** The last-changed stamp of an issue that names none. */
export const DEFAULT_UPDATED = '2026-03-02T10:00:00Z'
interface FakeField {
  id: number
  name: string
  data_type: string
  options?: { id: string; name: string }[]
}
export interface FakeItem {
  id: number
  node: string
  repo: string
  issue: number
  /** Single-select values: field id → option id. */
  values: Record<number, string>
}
interface FakeProject {
  number: number
  node: string
  fields: FakeField[]
  items: FakeItem[]
}

const issue = (
  repo: string,
  number: number,
  title: string,
  more: Partial<FakeIssue> = {},
): FakeIssue => ({
  repo,
  number,
  id: (repo === ALPHA ? 1000 : repo === BETA ? 2000 : 3000) + number,
  title,
  open: true,
  milestone: null,
  labels: [],
  body: null,
  subs: [],
  ...more,
})
const card = (
  repo: string,
  number: number,
  title: string,
  marker: number | 'findings',
  subs: number[] = [],
) =>
  issue(repo, number, title, {
    labels: [LABEL],
    body: `<!-- milestone-card: ${String(marker)} -->\nA made-up card body.`,
    subs,
  })
const item = (repo: string, number: number, values: Record<number, string> = {}): FakeItem => {
  const id = (repo === ALPHA ? 1000 : repo === BETA ? 2000 : 3000) + number
  return { id, node: `PVTI_${String(id)}`, repo, issue: number, values }
}

/** The board's world: Project 1 holds alpha's cards and a gamma issue; Project 2 beta's cards. */
export function boardWorld() {
  const issues: FakeIssue[] = [
    card(ALPHA, 1, 'O1 · First made-up outcome', 1, [10, 11, 12]),
    card(ALPHA, 2, 'O2 · Second made-up outcome', 2, [13]),
    card(ALPHA, 3, 'O3 · Third made-up outcome', 3),
    { ...card(ALPHA, 4, 'O4 · Finished made-up outcome', 4), open: false },
    card(ALPHA, 5, 'Findings', 'findings'),
    issue(ALPHA, 10, 'A made-up issue', { milestone: 1 }),
    issue(ALPHA, 11, 'A made-up issue that waits', { milestone: 1 }),
    issue(ALPHA, 12, 'A made-up closed issue', { milestone: 1, open: false }),
    issue(ALPHA, 13, 'Another made-up issue', { milestone: 2 }),
    issue(GAMMA, 1, 'A made-up gamma issue'),
    card(BETA, 1, 'B1 · A made-up beta outcome', 5),
    card(BETA, 2, 'B2 · Another made-up beta outcome', 6),
    issue(BETA, 20, 'A made-up beta issue', { milestone: 5 }),
  ]
  const projects: FakeProject[] = [
    {
      number: 1,
      node: 'PVT_one',
      fields: [
        { id: 101, name: 'Title', data_type: 'title' },
        {
          id: 102,
          name: 'Lane',
          data_type: 'single_select',
          options: [
            { id: 'la1', name: 'Everyday' },
            { id: 'la2', name: 'Advanced' },
            { id: 'la3', name: 'Later' },
            { id: 'la4', name: 'Done' },
          ],
        },
        {
          id: 103,
          name: 'Status',
          data_type: 'single_select',
          options: [
            { id: 'st1', name: 'Todo' },
            { id: 'st2', name: 'Needs owner' },
            { id: 'st3', name: 'Done' },
          ],
        },
        { id: 104, name: 'Build order', data_type: 'number' },
      ],
      items: [
        item(ALPHA, 1, { 102: 'la1' }),
        item(ALPHA, 5, { 102: 'la1' }),
        item(ALPHA, 2, { 102: 'la1' }),
        item(ALPHA, 3, { 102: 'la2' }),
        item(ALPHA, 4, { 102: 'la4' }),
        item(ALPHA, 10, { 103: 'st1' }),
        item(ALPHA, 11, { 103: 'st2' }),
        item(ALPHA, 12, { 103: 'st3' }),
        item(ALPHA, 13, { 103: 'st1' }),
        item(GAMMA, 1, { 103: 'st1' }),
      ],
    },
    {
      number: 2,
      node: 'PVT_two',
      fields: [
        { id: 201, name: 'Title', data_type: 'title' },
        {
          id: 202,
          name: 'Status',
          data_type: 'single_select',
          options: [
            { id: 'sb1', name: 'Todo' },
            { id: 'sb2', name: 'In progress' },
            { id: 'sb3', name: 'Done' },
          ],
        },
      ],
      items: [item(BETA, 1, { 202: 'sb1' }), item(BETA, 2, { 202: 'sb2' }), item(BETA, 20)],
    },
  ]
  return {
    ...world(),
    issues,
    projects,
    milestones: {
      [ALPHA]: [
        { number: 1, title: 'O1 · First made-up outcome', due_on: '2026-03-20T07:00:00Z' },
        { number: 2, title: 'O2 · Second made-up outcome', due_on: null },
        { number: 3, title: 'O3 · Third made-up outcome', due_on: null },
      ],
      [BETA]: [
        { number: 5, title: 'B1 · A made-up beta outcome', due_on: null },
        { number: 6, title: 'B2 · Another made-up beta outcome', due_on: null },
      ],
      [GAMMA]: [],
    } as Record<string, { number: number; title: string; due_on: string | null }[]>,
    /** A status every write answers with instead of doing it, from the `failAfter`-th write the
     * world has taken on; null does them. */
    failWrites: null as number | null,
    failAfter: 0,
    /** The writes the world has taken. */
    written: 0,
    /** GraphQL answers 200 with `errors`. */
    graphqlErrors: false,
  }
}
export type BoardWorld = ReturnType<typeof boardWorld>

const PER_PAGE = 100

function findIssue(w: BoardWorld, repo: string, number: number) {
  return w.issues.find((i) => i.repo === repo && i.number === number)
}

function issueJson(w: BoardWorld, i: FakeIssue) {
  const subs = i.subs.flatMap((n) => findIssue(w, i.repo, n) ?? [])
  return {
    id: i.id,
    node_id: `I_${String(i.id)}`,
    number: i.number,
    title: i.title,
    state: i.open ? 'open' : 'closed',
    state_reason: i.open ? null : (i.stateReason ?? 'completed'),
    html_url: `https://github.com/${i.repo}/issues/${String(i.number)}`,
    body: i.body,
    created_at: '2026-03-01T10:00:00Z',
    updated_at: i.updatedAt ?? DEFAULT_UPDATED,
    closed_at: i.open ? null : '2026-03-05T10:00:00Z',
    labels: i.labels.map((name) => ({ name })),
    milestone: i.milestone === null ? null : { number: i.milestone, title: 'A made-up milestone' },
    sub_issues_summary: {
      total: subs.length,
      completed: subs.filter((s) => !s.open).length,
      percent_completed: 0,
    },
    repository: { full_name: i.repo, private: true, owner: { login: LOGIN, type: 'User' } },
    repository_url: `https://api.github.com/repos/${i.repo}`,
  }
}

function itemsOf(w: BoardWorld, p: FakeProject, query: URLSearchParams) {
  const q = query.get('q') ?? ''
  const label = /label:"([^"]*)"/.exec(q)?.[1]
  const status = /status:"([^"]*)"/.exec(q)?.[1]
  const statusField = p.fields.find((f) => f.name === 'Status')
  const wanted = (query.get('fields') ?? '').split(',').filter(Boolean).map(Number)
  const all = p.items.flatMap((it) => {
    const i = findIssue(w, it.repo, it.issue)
    if (i === undefined) return []
    if (label !== undefined && !i.labels.includes(label)) return []
    if (q.includes('is:open') && !i.open) return []
    if (status !== undefined) {
      const option = statusField?.options?.find((o) => o.id === it.values[statusField.id])
      if (option?.name !== status) return []
    }
    return [
      {
        id: it.id,
        node_id: it.node,
        content_type: 'Issue',
        archived_at: null,
        content: issueJson(w, i),
        fields: wanted.flatMap((fid) => {
          const f = p.fields.find((x) => x.id === fid)
          if (f === undefined) return []
          const option = f.options?.find((o) => o.id === it.values[fid])
          return [
            {
              id: f.id,
              name: f.name,
              data_type: f.data_type,
              value:
                option === undefined
                  ? null
                  : { id: option.id, name: { raw: option.name, html: option.name } },
            },
          ]
        }),
      },
    ]
  })
  const start = Number(query.get('after')?.replace(/^c/, '') ?? '0')
  return { page: all.slice(start, start + PER_PAGE), more: all.length > start + PER_PAGE, start }
}

/** The GETs the base fake doesn't answer: Projects, fields, items, milestones, sub-issues. */
function route(path: string, w: BoardWorld): unknown {
  const url = new URL(`https://api.github.com${path}`)
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] === 'users' && parts[1] === LOGIN && parts[2] === 'projectsV2') {
    if (parts.length === 3) {
      return w.projects.map((p) => ({
        id: p.number * 10,
        node_id: p.node,
        number: p.number,
        title: 'A made-up project',
        state: 'open',
        closed_at: null,
        owner: { login: LOGIN, type: 'User' },
      }))
    }
    const p = w.projects.find((x) => x.number === Number(parts[3]))
    if (p === undefined) return 404
    if (parts[4] === 'fields') {
      return p.fields.map((f) => ({
        id: f.id,
        node_id: `PVTF_${String(f.id)}`,
        name: f.name,
        data_type: f.data_type,
        ...(f.options === undefined
          ? {}
          : {
              options: f.options.map((o) => ({
                id: o.id,
                name: { raw: o.name, html: o.name },
                description: { raw: '', html: '' },
                color: 'GRAY',
              })),
            }),
      }))
    }
    if (parts[4] === 'items') return itemsOf(w, p, url.searchParams).page
    return 404
  }
  const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(url.pathname)
  const repo = m?.[1] ?? ''
  const rest = m?.[2] ?? ''
  if (rest === 'milestones') return w.milestones[repo] ?? 404
  const milestone = /^milestones\/(\d+)$/.exec(rest)
  if (milestone !== null) {
    return w.milestones[repo]?.find((x) => x.number === Number(milestone[1])) ?? 404
  }
  // A repository's issues by milestone and state, as the deletes read them.
  if (rest === 'issues') {
    const wanted = Number(url.searchParams.get('milestone'))
    const open = url.searchParams.get('state') === 'open'
    return w.issues
      .filter((i) => i.repo === repo && i.milestone === wanted && (!open || i.open))
      .map((i) => issueJson(w, i))
  }
  const single = /^issues\/(\d+)$/.exec(rest)
  if (single !== null) {
    const found = findIssue(w, repo, Number(single[1]))
    return found === undefined ? 404 : issueJson(w, found)
  }
  const sub = /^issues\/(\d+)\/sub_issues$/.exec(rest)
  if (sub !== null) {
    const parent = findIssue(w, repo, Number(sub[1]))
    if (parent === undefined) return 404
    const elsewhere = (parent.elsewhere ?? []).flatMap((e) => findIssue(w, e.repo, e.number) ?? [])
    return [...parent.subs.flatMap((n) => findIssue(w, repo, n) ?? []), ...elsewhere].map((i) =>
      issueJson(w, i),
    )
  }
  return undefined
}

function link(path: string, w: BoardWorld): string | null {
  const url = new URL(`https://api.github.com${path}`)
  const m = /^\/users\/[^/]+\/projectsV2\/(\d+)\/items$/.exec(url.pathname)
  const p = w.projects.find((x) => x.number === Number(m?.[1]))
  if (m === null || p === undefined) return null
  const got = itemsOf(w, p, url.searchParams)
  if (!got.more) return null
  // GitHub's link names the account by its numeric id, not the path that was asked.
  const next = new URL(`https://api.github.com/user/1/projectsV2/${String(p.number)}/items`)
  next.search = url.search
  next.searchParams.set('after', `c${String(got.start + PER_PAGE)}`)
  return `<${next.href}>; rel="next"`
}

/** The writes, applied to the world. */
function write(method: string, path: string, body: unknown, w: BoardWorld): unknown {
  if (w.failWrites !== null && w.written >= w.failAfter) return w.failWrites
  w.written += 1
  const b = (body ?? {}) as Record<string, unknown>
  // A sub-issue taken off its parent, by the sub-issue's REST id.
  const unlink = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/sub_issue$/.exec(path)
  if (method === 'DELETE' && unlink !== null) {
    const parent = findIssue(w, unlink[1] ?? '', Number(unlink[2]))
    const child = w.issues.find((i) => i.id === b.sub_issue_id)
    if (parent === undefined || child === undefined) return 404
    if (child.repo === parent.repo && parent.subs.includes(child.number)) {
      parent.subs = parent.subs.filter((n) => n !== child.number)
    } else if (parent.elsewhere?.some((e) => e.repo === child.repo && e.number === child.number)) {
      parent.elsewhere = parent.elsewhere.filter(
        (e) => !(e.repo === child.repo && e.number === child.number),
      )
    } else {
      return 404
    }
    return issueJson(w, parent)
  }
  const gone = /^\/repos\/([^/]+\/[^/]+)\/milestones\/(\d+)$/.exec(path)
  if (method === 'DELETE' && gone !== null) {
    const repo = gone[1] ?? ''
    const number = Number(gone[2])
    const list = w.milestones[repo] ?? []
    if (!list.some((x) => x.number === number)) return 404
    w.milestones[repo] = list.filter((x) => x.number !== number)
    // GitHub takes a deleted milestone off its issues.
    for (const i of w.issues) if (i.repo === repo && i.milestone === number) i.milestone = null
    return {}
  }
  if (method === 'POST' && path === '/graphql') {
    if (w.graphqlErrors) return { errors: [{ type: 'FORBIDDEN', message: 'Made-up refusal' }] }
    const v = (b.variables ?? {}) as { p?: string; i?: string; a?: string }
    const p = w.projects.find((x) => x.node === v.p)
    const at = p?.items.findIndex((x) => x.node === v.i) ?? -1
    if (p === undefined || at < 0) return { errors: [{ type: 'NOT_FOUND', message: 'Made-up' }] }
    const [moved] = p.items.splice(at, 1)
    if (moved === undefined) return 500
    const after = v.a === undefined ? -1 : p.items.findIndex((x) => x.node === v.a)
    p.items.splice(after + 1, 0, moved)
    return { data: { updateProjectV2ItemPosition: { clientMutationId: null } } }
  }
  if (method !== 'PATCH') return 404
  const lane = /^\/users\/[^/]+\/projectsV2\/(\d+)\/items\/(\d+)$/.exec(path)
  if (lane !== null) {
    const p = w.projects.find((x) => x.number === Number(lane[1]))
    const it = p?.items.find((x) => x.id === Number(lane[2]))
    const set = (b.fields as { id: number; value: string }[] | undefined)?.[0]
    if (it === undefined || set === undefined) return 404
    it.values[set.id] = set.value
    return { id: it.id, node_id: it.node }
  }
  const prio = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/sub_issues\/priority$/.exec(path)
  if (prio !== null) {
    const parent = findIssue(w, prio[1] ?? '', Number(prio[2]))
    const byId = (id: unknown) => w.issues.find((i) => i.id === id)?.number
    const moving = byId(b.sub_issue_id)
    if (parent === undefined || moving === undefined) return 404
    parent.subs = parent.subs.filter((n) => n !== moving)
    const anchor = byId(b.after_id ?? b.before_id)
    const at = parent.subs.indexOf(anchor ?? -1)
    if (at < 0) return 422
    parent.subs.splice(b.after_id === undefined ? at : at + 1, 0, moving)
    return issueJson(w, parent)
  }
  const one = /^\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)$/.exec(path)
  if (one !== null) {
    const i = findIssue(w, one[1] ?? '', Number(one[2]))
    if (i === undefined) return 404
    if ('milestone' in b) i.milestone = b.milestone as number | null
    if (b.state === 'closed') {
      i.open = false
      i.stateReason = b.state_reason as string
    }
    return issueJson(w, i)
  }
  return 404
}

/** The board's fake GitHub alone: its fetch and the calls it got (core's tests, the evals). */
export function boardFetch(w = boardWorld()) {
  return fakeGitHub(w, { route, link, write })
}

/** The plugin on the board's fake GitHub, its token able to read boards, and the fake ctx.ai. */
export function boardHarness(w = boardWorld(), ai: FakeAi = {}) {
  return harness(boardFetch(w), w, ai)
}
