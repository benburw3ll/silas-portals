// The board's reads from GitHub's REST API (O38, ADR-0067): the account's Projects, their fields
// and items, a repository's open milestones and a card's sub-issues. Every path is built here
// from names checked first; from a `Link` header only the `after` cursor is taken. Each answer is
// cut down to what the board reads before it is cached: a card's body is read for its marker and
// dropped, and no other body is kept. An issue's body is read only for a summary the owner asked
// for (issueTextsOf), cut, and never cached.
import { z } from 'zod'
import { RepoName, SUMMARY_BODY_CHARS, TITLE_CHARS } from '../contract.ts'
import { cut, GitHubError, iso, type GitHubClient } from './api.ts'

/** A GitHub login as it may sit in a path. */
const LOGIN = /^[A-Za-z0-9-]{1,39}$/
/** A paging cursor as it may sit in a query. */
const CURSOR = /^[A-Za-z0-9_=+/.-]{1,300}$/
/** A card's body starts with its marker: the milestone's number, or the findings card. */
const MARKER = /^<!--\s*milestone-card:\s*(\d{1,9}|findings)\s*-->/

const login = (s: string): string => {
  if (!LOGIN.test(s)) throw new GitHubError("The token's account has a name GitHub doesn't use.")
  return s
}
const repoPath = (repo: string): string => {
  if (!RepoName.safeParse(repo).success) throw new GitHubError('A repository name looked wrong.')
  return repo
}
const n = (v: number): string => {
  if (!Number.isSafeInteger(v) || v < 1) throw new GitHubError('A number looked wrong.')
  return String(v)
}

/** The `after` cursor of a `Link` header's next page, or null. */
export function nextCursor(link: string | null): string | null {
  const next = /<([^>]+)>\s*;\s*rel="next"/.exec(link ?? '')?.[1]
  if (next === undefined) return null
  try {
    const after = new URL(next).searchParams.get('after')
    return after !== null && CURSOR.test(after) ? after : null
  } catch {
    return null
  }
}

// --- Projects and fields -------------------------------------------------------------------

export const StoredProject = z.object({ number: z.int(), node: z.string(), open: z.boolean() })
export type StoredProject = z.infer<typeof StoredProject>
const RawProject = z
  .looseObject({
    number: z.int().min(1),
    node_id: z.string(),
    state: z.string().nullish(),
    closed_at: z.string().nullish(),
  })
  .transform((p): StoredProject => ({
    number: p.number,
    node: p.node_id,
    open: (p.state ?? 'open') === 'open' && (p.closed_at ?? null) === null,
  }))

const Option = z.object({ id: z.string(), name: z.string() })
export const StoredField = z.object({
  id: z.int(),
  name: z.string(),
  type: z.string(),
  options: z.array(Option),
})
export type StoredField = z.infer<typeof StoredField>
const optionName = z.union([z.string(), z.looseObject({ raw: z.string() })])
const nameOf = (v: z.infer<typeof optionName>): string => (typeof v === 'string' ? v : v.raw)
const RawField = z
  .looseObject({
    id: z.int().min(1),
    name: z.string(),
    data_type: z.string(),
    options: z.array(z.looseObject({ id: z.string(), name: optionName })).nullish(),
  })
  .transform((f): StoredField => ({
    id: f.id,
    name: f.name,
    type: f.data_type,
    options: (f.options ?? []).map((o) => ({ id: o.id, name: nameOf(o.name) })),
  }))

/** The account's open Projects, in GitHub's order (one page of 100). */
export async function projectsOf(client: GitHubClient, account: string) {
  const all = await client.read(
    `/users/${login(account)}/projectsV2?per_page=100`,
    z.array(RawProject),
    z.array(StoredProject),
  )
  return all.filter((p) => p.open)
}

/** A Project's fields (one page of 100). */
export async function fieldsOf(client: GitHubClient, account: string, project: number) {
  return await client.read(
    `/users/${login(account)}/projectsV2/${n(project)}/fields?per_page=100`,
    z.array(RawField),
    z.array(StoredField),
  )
}

// --- Items ---------------------------------------------------------------------------------

const RawContent = z.looseObject({
  id: z.int().min(1),
  number: z.int().min(1),
  title: z.string(),
  state: z.string(),
  state_reason: z.string().nullish(),
  body: z.string().nullish(),
  milestone: z.looseObject({ number: z.int().min(1) }).nullish(),
  sub_issues_summary: z.looseObject({ total: z.int().min(0), completed: z.int().min(0) }).nullish(),
  repository: z.looseObject({ full_name: z.string() }).nullish(),
  repository_url: z.string().nullish(),
})
const RawItem = z.looseObject({
  id: z.int().min(1),
  node_id: z.string(),
  content_type: z.string().nullish(),
  archived_at: z.string().nullish(),
  content: z.unknown().optional(),
  fields: z.array(z.looseObject({ id: z.int(), value: z.unknown().optional() })).nullish(),
})
type RawItem = z.infer<typeof RawItem>
type RawContent = z.infer<typeof RawContent>

/** An item that is an issue in a repository the board can name, with its content; else null. */
function issueOf(raw: unknown): { item: RawItem; content: RawContent; repo: string } | null {
  const item = RawItem.safeParse(raw)
  if (!item.success || item.data.content_type !== 'Issue' || item.data.archived_at != null) {
    return null
  }
  const content = RawContent.safeParse(item.data.content)
  if (!content.success) return null
  const named =
    content.data.repository?.full_name ??
    content.data.repository_url?.replace(/^https:\/\/api\.github\.com\/repos\//, '') ??
    ''
  if (!RepoName.safeParse(named).success) return null
  return { item: item.data, content: content.data, repo: named }
}

/**
 * Closed as not planned: what the board's deletes leave (ADR-0072), so the board reads it as
 * gone, a card off the board and an issue off its card.
 */
const dropped = (i: { state: string; state_reason?: string | null | undefined }): boolean =>
  i.state === 'closed' && i.state_reason === 'not_planned'

/** Whether GitHub's `repository_url` names `repo`: a card's sub-issue may be another's. */
export const inRepo = (url: string | null, repo: string): boolean =>
  url?.toLowerCase().endsWith(`/repos/${repo}`.toLowerCase()) === true

/** The option an item's single-select value names, by id or by name; null when unset. */
function optionOf(value: unknown, field: StoredField): string | null {
  const ids = new Set(field.options.map((o) => o.id))
  const byName = (s: string) =>
    field.options.find((o) => o.name.toLowerCase() === s.toLowerCase())?.id ?? null
  if (typeof value === 'string') return ids.has(value) ? value : byName(value)
  if (typeof value !== 'object' || value === null) return null
  const v = value as { id?: unknown; name?: unknown }
  if (typeof v.id === 'string' && ids.has(v.id)) return v.id
  const name = optionName.safeParse(v.name)
  return name.success ? byName(nameOf(name.data)) : null
}

const itemsPath = (account: string, project: number, query: string): string =>
  `/users/${login(account)}/projectsV2/${n(project)}/items?per_page=100${query}`

/** The repositories a Project's first 100 items come from, each once, in the Project's order. */
export async function itemReposOf(client: GitHubClient, account: string, project: number) {
  return await client.read(
    itemsPath(account, project, ''),
    z.array(z.unknown()).transform((list) => {
      const repos: string[] = []
      for (const raw of list) {
        const found = issueOf(raw)
        if (found !== null && !repos.includes(found.repo)) repos.push(found.repo)
      }
      return repos
    }),
    z.array(z.string()),
  )
}

export const StoredCardItem = z.object({
  item: z.int(),
  node: z.string(),
  repo: z.string(),
  number: z.int(),
  code: z.string().nullable(),
  title: z.string(),
  /** The milestone's number; null for the findings card. */
  milestone: z.int().nullable(),
  lane: z.string().nullable(),
  closed: z.int(),
  total: z.int(),
})
export type StoredCardItem = z.infer<typeof StoredCardItem>
const StoredCardPage = z.object({ cards: z.array(StoredCardItem), next: z.string().nullable() })

/** "O12 · A made-up outcome" → its code and the name without it. */
export function codeOf(title: string): { code: string | null; title: string } {
  const m = /^([A-Z]{1,3}\d{1,4}) · (.+)$/.exec(title.trim())
  return m === null
    ? { code: null, title: cut(title.trim(), TITLE_CHARS) }
    : { code: m[1] ?? null, title: cut(m[2] ?? '', TITLE_CHARS) }
}

/**
 * One page of a Project's milestone cards: the issues labelled `label` whose body starts with a
 * card's marker, in the Project's order, with the lane field's value. The body is dropped here.
 */
export async function cardPageOf(
  client: GitHubClient,
  account: string,
  project: number,
  label: string,
  lane: StoredField | null,
  after: string | null,
) {
  if (/["\\]/.test(label)) throw new GitHubError("The card label can't hold a quote mark.")
  const query =
    `&q=${encodeURIComponent(`label:"${label}"`)}` +
    (lane === null ? '' : `&fields=${n(lane.id)}`) +
    (after === null ? '' : `&after=${encodeURIComponent(after)}`)
  const raw = (headers: Headers) =>
    z.array(z.unknown()).transform((list) => {
      const cards: StoredCardItem[] = []
      for (const one of list) {
        const found = issueOf(one)
        const marker = MARKER.exec((found?.content.body ?? '').trimStart())?.[1]
        if (found === null || marker === undefined || dropped(found.content)) continue
        const value = found.item.fields?.find((f) => f.id === lane?.id)?.value
        const summary = found.content.sub_issues_summary
        cards.push({
          item: found.item.id,
          node: found.item.node_id,
          repo: found.repo,
          number: found.content.number,
          ...codeOf(found.content.title),
          milestone: marker === 'findings' ? null : Number(marker),
          lane: lane === null ? null : optionOf(value, lane),
          closed: summary?.completed ?? 0,
          total: summary?.total ?? 0,
        })
      }
      return { cards, next: nextCursor(headers.get('link')) }
    })
  return await client.read(itemsPath(account, project, query), raw, StoredCardPage)
}

export const StoredWaiting = z.object({
  repo: z.string(),
  number: z.int(),
  milestone: z.int().nullable(),
})
export type StoredWaiting = z.infer<typeof StoredWaiting>

/** A Project's open issues whose Status is `option` (one page of 100). */
export async function waitingOf(
  client: GitHubClient,
  account: string,
  project: number,
  option: string,
) {
  const query = `&q=${encodeURIComponent(`is:open status:"${option}"`)}`
  return await client.read(
    itemsPath(account, project, query),
    z.array(z.unknown()).transform((list) =>
      list.flatMap((raw): StoredWaiting[] => {
        const found = issueOf(raw)
        return found === null
          ? []
          : [
              {
                repo: found.repo,
                number: found.content.number,
                milestone: found.content.milestone?.number ?? null,
              },
            ]
      }),
    ),
    z.array(StoredWaiting),
  )
}

// --- A repository's milestones and a card's issues -----------------------------------------

export const StoredMilestone = z.object({
  number: z.int(),
  code: z.string().nullable(),
  title: z.string(),
  dueOn: z.string().nullable(),
})
export type StoredMilestone = z.infer<typeof StoredMilestone>
const RawMilestone = z
  .looseObject({ number: z.int().min(1), title: z.string(), due_on: z.string().nullish() })
  .transform((m): StoredMilestone => ({
    number: m.number,
    ...codeOf(m.title),
    dueOn: m.due_on == null ? null : iso(m.due_on),
  }))

/** A repository's open milestones (one page of 100). */
export async function milestonesOf(client: GitHubClient, repo: string) {
  return await client.read(
    `/repos/${repoPath(repo)}/milestones?state=open&per_page=100`,
    z.array(RawMilestone),
    z.array(StoredMilestone),
  )
}

// `bug` and `updatedAt` are required: a body cached before them can't be read back, so it is
// asked for again in full (api.ts), and the next read of a card has both.
export const StoredSubIssue = z.object({
  id: z.int(),
  number: z.int(),
  title: z.string(),
  open: z.boolean(),
  openedAt: z.string(),
  milestone: z.int().nullable(),
  /** Whether it carries the `bug` label (#1307). */
  bug: z.boolean(),
  /** GitHub's own stamp of its last change. */
  updatedAt: z.string(),
  /**
   * Closed as not planned (#1317): left out of its card's counts and listed apart. Required, so a
   * body cached before it is asked for again in full.
   */
  dropped: z.boolean(),
  /**
   * Where it lives (GitHub's `repository_url`, null when it sent none): a card may hold another
   * repository's issue, which no move or delete of this board names. Required, as above.
   */
  repositoryUrl: z.string().nullable(),
})
export type StoredSubIssue = z.infer<typeof StoredSubIssue>
/** A label as GitHub lists it on an issue: an object with its name, or the bare name. */
const RawLabel = z.union([z.string(), z.looseObject({ name: z.string().nullish() })])
const BUG = 'bug'
const RawSubIssueFields = z.looseObject({
  id: z.int().min(1),
  number: z.int().min(1),
  title: z.string(),
  state: z.string(),
  state_reason: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string().nullish(),
  labels: z.array(RawLabel).nullish(),
  milestone: z.looseObject({ number: z.int().min(1) }).nullish(),
  repository_url: z.string().nullish(),
})
type RawSubIssueFields = z.infer<typeof RawSubIssueFields>
const storedSubIssue = (i: RawSubIssueFields): StoredSubIssue => ({
  id: i.id,
  number: i.number,
  title: cut(i.title, TITLE_CHARS),
  open: i.state === 'open',
  openedAt: iso(i.created_at),
  milestone: i.milestone?.number ?? null,
  bug: (i.labels ?? []).some(
    (l) => (typeof l === 'string' ? l : (l.name ?? '')).toLowerCase() === BUG,
  ),
  updatedAt: iso(i.updated_at ?? i.created_at),
  dropped: dropped(i),
  repositoryUrl: i.repository_url ?? null,
})

/** The path of a card's sub-issues: the cache key the board read keeps for each card it read. */
export const subIssuesPath = (repo: string, card: number): string =>
  `/repos/${repoPath(repo)}/issues/${n(card)}/sub_issues?per_page=100`

/**
 * A card's issues in the card's order (one page of 100), those closed as not planned marked
 * `dropped` (#1317): a delete takes one off its card; one closed so on github.com stays under it.
 */
export async function subIssuesOf(client: GitHubClient, repo: string, card: number) {
  return await client.read(
    subIssuesPath(repo, card),
    z.array(RawSubIssueFields).transform((list) => list.map(storedSubIssue)),
    z.array(StoredSubIssue),
  )
}

/**
 * A card's issue with where it lives (`repositoryUrl`, a sub-issue may be another repository's)
 * and why it closed. What a delete checks.
 */
export const IssueAt = StoredSubIssue.extend({
  /** Why a closed issue closed ("not_planned", "completed"); null while open or unsaid. */
  stateReason: z.string().nullable(),
})
export type IssueAt = z.infer<typeof IssueAt>
const issueAt = (i: RawSubIssueFields): IssueAt => ({
  ...storedSubIssue(i),
  stateReason: i.state_reason ?? null,
})

/** A card's issues with where each lives, closed ones too (one page of 100): never cached. */
export async function issuesAtOf(client: GitHubClient, repo: string, card: number) {
  return await client.read(
    subIssuesPath(repo, card),
    z.array(RawSubIssueFields.transform(issueAt)),
    z.array(IssueAt),
  )
}

/** One issue of a repository by its number, with where it lives: never cached; null on a 404. */
export async function issueAtOf(
  client: GitHubClient,
  repo: string,
  number: number,
): Promise<IssueAt | null> {
  try {
    return await client.read(
      `/repos/${repoPath(repo)}/issues/${n(number)}`,
      RawSubIssueFields.transform(issueAt),
      IssueAt,
    )
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return null
    throw err
  }
}

/** A card's issue with its body cut to SUMMARY_BODY_CHARS: what a summary is written from. */
export const IssueText = IssueAt.extend({ body: z.string() })
export type IssueText = z.infer<typeof IssueText>
const RawIssueText = RawSubIssueFields.extend({ body: z.string().nullish() }).transform(
  (i): IssueText => ({ ...issueAt(i), body: cut(i.body ?? '', SUMMARY_BODY_CHARS) }),
)

/**
 * A card's issues with their bodies, in the card's order (one page of 100): the read behind a
 * summary the owner asked for. The caller's client holds no cache and nothing it got is stored,
 * so GitHub answers in full and no body is kept.
 */
export async function issueTextsOf(client: GitHubClient, repo: string, card: number) {
  return await client.read(subIssuesPath(repo, card), z.array(RawIssueText), z.array(IssueText))
}

// --- A milestone, for its delete ------------------------------------------------------------

/** Whether a repository's milestone is there: GitHub answers 404 once it is deleted. */
export async function milestoneThere(
  client: GitHubClient,
  repo: string,
  milestone: number,
): Promise<boolean> {
  const One = z.object({ number: z.int() })
  try {
    await client.read(
      `/repos/${repoPath(repo)}/milestones/${n(milestone)}`,
      z.looseObject({ number: z.int() }).transform((m) => ({ number: m.number })),
      One,
    )
    return true
  } catch (err) {
    if (err instanceof GitHubError && err.status === 404) return false
    throw err
  }
}

/** The most of a milestone's open issues one delete reads, and so closes, at a press. */
export const MILESTONE_PAGE = 100

/** One of a milestone's open issues, as its delete reads it. */
export const MilestoneIssue = z.object({
  number: z.int(),
  open: z.boolean(),
  milestone: z.int().nullable(),
  repositoryUrl: z.string().nullable(),
  /** A pull request: GitHub lists those among a repository's issues. Never closed here. */
  pull: z.boolean(),
})
export type MilestoneIssue = z.infer<typeof MilestoneIssue>
const RawMilestoneIssue = z
  .looseObject({
    number: z.int().min(1),
    state: z.string(),
    milestone: z.looseObject({ number: z.int().min(1) }).nullish(),
    repository_url: z.string().nullish(),
    pull_request: z.unknown().optional(),
  })
  .transform((i): MilestoneIssue => ({
    number: i.number,
    open: i.state === 'open',
    milestone: i.milestone?.number ?? null,
    repositoryUrl: i.repository_url ?? null,
    pull: i.pull_request !== undefined && i.pull_request !== null,
  }))

/** A milestone's open issues, by its number (one page of MILESTONE_PAGE): never cached. */
export async function openIssuesOf(client: GitHubClient, repo: string, milestone: number) {
  return await client.read(
    `/repos/${repoPath(repo)}/issues?milestone=${n(milestone)}&state=open&per_page=${String(MILESTONE_PAGE)}`,
    z.array(RawMilestoneIssue),
    z.array(MilestoneIssue),
  )
}
