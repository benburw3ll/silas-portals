// Talking to GitHub's REST API on its one fixed host, with the owner's token (the secret
// `github.token`, ADR-0016). Every GET sends the ETag GitHub last gave for its URL: a 304 reuses
// the stored body and costs nothing of the hourly limit. Each body is cut down to the fields the
// portal reads before it is stored, so the cache stays small. This file only reads: the four
// writes are in writes.ts (ADR-0067).
// Errors carry an HTTP status and plain words, never the token or a response body.
import type { PluginContext } from '@silas/sdk'
import { z } from 'zod'
import { RunnerState, type Checks, type TokenKind } from '../contract.ts'

export const API = 'https://api.github.com'
/** The token's short name: stored as "github.token". */
export const TOKEN_SECRET = 'token'
/** Each call's time limit. */
export const CALL_MS = 10_000
/**
 * The cache keys' prefix for the pull-request look. Bumped when a stored body's shape changes,
 * so old cache rows are never read as new ones.
 */
export const LOOK_CACHE = 'v1'
/** The boards' prefix (board-api.ts): the board read prunes only these, the look only its own. */
export const BOARD_CACHE = 'b1'
/** The runners' jobs' prefix (runners.ts): read on asking, pruned by that read alone. */
export const RUNS_CACHE = 'r1'
const SUMMARY_CHARS = 240
/** The cache's ETag for a kept "not for this token" answer; GitHub's ETags are quoted. */
const MISSING = '-'
/** How long a runners list the token may not read is kept before GitHub is asked again. */
const MISSING_MS = 60 * 60_000

export type Fetch = typeof fetch

/** A GitHub call that failed: its HTTP status (0 when GitHub didn't answer) and plain words. */
export class GitHubError extends Error {
  override name = 'GitHubError'
  readonly status: number
  /**
   * Why, in one word for the log, when there is no status: the network's code ("ECONNRESET",
   * "TimeoutError") or "shape". Never a URL, the token or a body.
   */
  readonly code: string | null
  constructor(message: string, status = 0, code: string | null = null) {
    super(message)
    this.status = status
    this.code = code
  }
}

/**
 * A failed call's code for the log: the network's ("ECONNRESET", "UND_ERR_CONNECT_TIMEOUT"), else
 * the error's name ("TimeoutError"). Only a plain word, so no message, URL or token rides along.
 */
export function errorCode(err: unknown): string | null {
  const codeOf = (e: unknown): unknown =>
    typeof e === 'object' && e !== null && 'code' in e ? e.code : undefined
  const cause = err instanceof Error ? err.cause : undefined
  const names = [
    codeOf(cause),
    codeOf(err),
    cause instanceof Error ? cause.name : undefined,
    err instanceof Error ? err.name : undefined,
  ]
  const word = names.find((c) => typeof c === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(c))
  return typeof word === 'string' ? word : null
}

/** One cached answer: the ETag, the stored (cut-down) body as JSON, and when GitHub sent it. */
export interface Cached {
  etag: string
  body: string
  at: string
}

/** What a look's calls did to the cache: the URLs they asked for, and the new bodies. */
export interface CacheUse {
  used: Set<string>
  fresh: Map<string, Cached>
}

export const cut = (s: string, max: number): string =>
  s.length <= max ? s : s.slice(0, max - 1) + '…'
export const iso = (s: string): string => new Date(s).toISOString()

/**
 * A pull request's description cut to its first plain line: headings, HTML comments, code
 * blocks, rules and empty lines left out, and markdown's markup taken off. "" when there is none.
 */
export function summaryOf(body: string | null | undefined): string {
  if (body === null || body === undefined) return ''
  const text = body.replace(/<!--[\s\S]*?(?:-->|$)/g, '')
  let fenced = false
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (/^(```|~~~)/.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || line === '' || line.startsWith('#')) continue
    if (/^([-*_=]\s*){3,}$/.test(line) || /^\|?[\s:|-]+\|?$/.test(line)) continue
    const plain = line
      .replace(/<[^>]*>/g, '')
      .replace(/^(>\s*)+/, '')
      .replace(/^([-*+]|\d+[.)])\s+/, '')
      .replace(/^\[[ xX]\]\s+/, '')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)/g, '')
      .replace(/(^|\W)[*_]([^*_]+)[*_](?=\W|$)/g, '$1$2')
      .replace(/\s+/g, ' ')
      .trim()
    if (plain !== '') return cut(plain, SUMMARY_CHARS)
  }
  return ''
}

/** A pull request as the portal keeps it from GitHub's list. */
export const StoredPull = z.object({
  number: z.int().min(1),
  title: z.string(),
  branch: z.string(),
  sha: z.string(),
  draft: z.boolean(),
  author: z.string(),
  summary: z.string(),
  openedAt: z.string(),
  updatedAt: z.string(),
  mergedAt: z.string().nullable(),
})
export type StoredPull = z.infer<typeof StoredPull>

const RawPull = z
  .looseObject({
    number: z.int().min(1),
    title: z.string(),
    body: z.string().nullish(),
    draft: z.boolean().nullish(),
    user: z.looseObject({ login: z.string() }).nullish(),
    head: z.looseObject({ ref: z.string(), sha: z.string() }),
    created_at: z.string(),
    updated_at: z.string(),
    merged_at: z.string().nullish(),
  })
  .transform((p): StoredPull => ({
    number: p.number,
    title: cut(p.title, 300),
    branch: cut(p.head.ref, 255),
    sha: p.head.sha,
    draft: p.draft ?? false,
    author: cut(p.user?.login ?? 'ghost', 100),
    summary: summaryOf(p.body),
    openedAt: iso(p.created_at),
    updatedAt: iso(p.updated_at),
    mergedAt: p.merged_at === null || p.merged_at === undefined ? null : iso(p.merged_at),
  }))

export const StoredRepo = z.object({ name: z.string(), pushedAt: z.string().nullable() })
export type StoredRepo = z.infer<typeof StoredRepo>

const RawRepo = z
  .looseObject({
    full_name: z.string(),
    pushed_at: z.string().nullish(),
    archived: z.boolean().nullish(),
  })
  .transform((r) => ({
    name: r.full_name,
    pushedAt: r.pushed_at === null || r.pushed_at === undefined ? null : iso(r.pushed_at),
    archived: r.archived ?? false,
  }))

/** Failed, timed out, cancelled or waiting on someone: the pull request's checks are failing. */
const FAILED = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'])

/** A commit's check runs, summed up: any failed is failing, else any not done is running. */
export function sumChecks(runs: readonly { status: string; conclusion: string | null }[]): Checks {
  if (runs.some((r) => r.conclusion !== null && FAILED.has(r.conclusion))) return 'failing'
  if (runs.some((r) => r.status !== 'completed')) return 'running'
  return runs.length > 0 ? 'passing' : 'none'
}

const StoredChecks = z.object({ checks: z.enum(['passing', 'failing', 'running', 'none']) })

const RawChecks = z
  .looseObject({
    check_runs: z.array(
      z.looseObject({ status: z.string(), conclusion: z.string().nullish() }).transform((r) => ({
        status: r.status,
        conclusion: r.conclusion ?? null,
      })),
    ),
  })
  .transform((c) => ({ checks: sumChecks(c.check_runs) }))

/**
 * A repository's runners as the look keeps them: the counts the snapshot shows, and each runner's
 * name and state for `github.runners`, which reads them back from this cache row (runners.ts).
 */
export const StoredRunners = z.object({
  total: z.int().min(0),
  online: z.int().min(0),
  busy: z.int().min(0),
  list: z.array(z.object({ name: z.string(), state: RunnerState })),
})
export type StoredRunners = z.infer<typeof StoredRunners>

const stateOf = (status: string, busy: boolean | null | undefined): RunnerState =>
  status !== 'online' ? 'offline' : busy === true ? 'busy' : 'idle'

const RawRunners = z
  .looseObject({
    total_count: z.int().min(0).optional(),
    runners: z.array(
      z.looseObject({
        name: z.string().nullish(),
        status: z.string(),
        busy: z.boolean().nullish(),
      }),
    ),
  })
  .transform((r): StoredRunners => {
    const list = r.runners.slice(0, 100).map((x) => ({
      name: x.name == null || x.name.trim() === '' ? 'Unnamed runner' : cut(x.name.trim(), 100),
      state: stateOf(x.status, x.busy),
    }))
    return {
      total: Math.max(r.total_count ?? 0, r.runners.length),
      online: list.filter((x) => x.state !== 'offline').length,
      busy: list.filter((x) => x.state === 'busy').length,
      list,
    }
  })

/** The path of a repository's runners: the look's cache key for them, after LOOK_CACHE. */
export const runnersPath = (repo: string): string => `/repos/${repo}/actions/runners?per_page=100`

/**
 * A repository's runners as the look last kept them, from that cache row; null with no row, a
 * kept "not for this token", or a body from before the list was kept.
 */
export function keptRunners(row: Pick<Cached, 'etag' | 'body'> | undefined): StoredRunners | null {
  if (row === undefined || row.etag === MISSING) return null
  try {
    const parsed = StoredRunners.safeParse(JSON.parse(row.body))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

/** The token as GitHub showed it: its account, its kind and a classic token's scopes. */
export interface TokenLook {
  login: string
  tokenKind: Exclude<TokenKind, 'unknown'>
  scopes: string[]
}

/**
 * A token's kind and scopes from a 200's headers (ADR-0067): GitHub lists a classic token's
 * scopes in `X-OAuth-Scopes` (present even when empty) and sends no such header for a
 * fine-grained token. Never read from a 304, which carries no such header at all.
 */
export function tokenOf(headers: Headers): Pick<TokenLook, 'tokenKind' | 'scopes'> {
  const listed = headers.get('x-oauth-scopes')
  if (listed === null) return { tokenKind: 'fine-grained', scopes: [] }
  const scopes = listed
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '' && s.length <= 60)
  return { tokenKind: 'classic', scopes: scopes.slice(0, 40) }
}

// The kind and scopes are kept with the cached body, so a 304 reuses them.
const StoredUser = z.object({
  login: z.string(),
  tokenKind: z.enum(['classic', 'fine-grained']),
  scopes: z.array(z.string()),
})
const RawUser = (headers: Headers) =>
  z
    .looseObject({ login: z.string() })
    .transform((u): TokenLook => ({ login: u.login, ...tokenOf(headers) }))

/** The headers every call to GitHub sends: the token, GitHub's media type and API version. */
export function apiHeaders(token: string): Record<string, string> {
  return {
    accept: 'application/vnd.github+json',
    authorization: `Bearer ${token}`,
    'x-github-api-version': '2022-11-28',
    'user-agent': 'silas-portals',
  }
}

/** Plain words for a status GitHub answered with. */
export function refusal(status: number, left: number | null): string {
  if (status === 401) return 'GitHub refused the token.'
  if (status === 429 || (status === 403 && left === 0)) return "GitHub's hourly limit is spent."
  if (status === 403) return "GitHub didn't let the token read this."
  if (status === 404) return "GitHub doesn't show this to the token."
  return `GitHub answered ${String(status)}.`
}

/** How a GET reads GitHub's answer: one schema, or one built from the answer's headers. */
export type RawOf<T> = z.ZodType<T> | ((headers: Headers) => z.ZodType<T>)

/**
 * The client for one look: GETs with the token and the stored ETags. `cache` is what the
 * database held when the look began; what the look used and got is in `use`, for the caller to
 * store once the look is done. Its cache keys start with `prefix`.
 */
export function gitHubClient(
  ctx: PluginContext,
  http: Fetch,
  token: string,
  cache: ReadonlyMap<string, Cached>,
  prefix = LOOK_CACHE,
) {
  const use: CacheUse = { used: new Set(), fresh: new Map() }
  const stats = { calls: 0, notModified: 0, callsLeft: null as number | null }
  const now = ctx.now()
  const at = now.toISOString()

  const noteLimit = (res: Response) => {
    const left = Number.parseInt(res.headers.get('x-ratelimit-remaining') ?? '', 10)
    if (Number.isFinite(left) && left >= 0) {
      stats.callsLeft = stats.callsLeft === null ? left : Math.min(stats.callsLeft, left)
    }
  }

  async function call(path: string, etag: string | null): Promise<Response> {
    stats.calls += 1
    try {
      return await http(`${API}${path}`, {
        headers: { ...apiHeaders(token), ...(etag === null ? {} : { 'if-none-match': etag }) },
        signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(CALL_MS)]),
      })
    } catch (err) {
      if (ctx.signal.aborted) throw err
      throw new GitHubError("Couldn't reach GitHub.", 0, errorCode(err))
    }
  }

  /**
   * GET `path`, cut down by `raw` (GitHub's JSON) or read back by `stored` (the cache's JSON).
   * Null for a status in `missing` (GitHub's "not for this token" answers a caller can live with).
   * `fresh` asks without the ETag, so GitHub answers in full.
   */
  async function get<T>(
    path: string,
    raw: RawOf<T>,
    stored: z.ZodType<T>,
    missing: { statuses: readonly number[]; keepMs: number } = { statuses: [], keepMs: 0 },
    fresh = false,
  ): Promise<T | null> {
    const key = `${prefix} ${path}`
    use.used.add(key)
    const found = cache.get(key) ?? null
    // A "not for this token" answer kept a while: GitHub sends it no ETag, so each ask would cost.
    if (found?.etag === MISSING && now.getTime() - Date.parse(found.at) < missing.keepMs) {
      return null
    }
    const old = found?.etag === MISSING || fresh ? null : found
    let res = await call(path, old?.etag ?? null)
    noteLimit(res)
    if (res.status === 304 && old !== null) {
      const kept = stored.safeParse(JSON.parse(old.body))
      if (kept.success) {
        stats.notModified += 1
        return kept.data
      }
      // A stored body this code can't read: ask again without the ETag.
      res = await call(path, null)
      noteLimit(res)
    }
    // A spent hourly or secondary limit is no "not for this token": the look fails and keeps the
    // last view, rather than emptying a repository and announcing its runners gone.
    const limited =
      res.status === 429 ||
      (res.status === 403 &&
        (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.has('retry-after')))
    if (limited) throw new GitHubError(refusal(429, 0), res.status)
    if (missing.statuses.includes(res.status)) {
      if (missing.keepMs > 0) use.fresh.set(key, { etag: MISSING, body: 'null', at })
      return null
    }
    if (!res.ok) throw new GitHubError(refusal(res.status, stats.callsLeft), res.status)
    const schema = typeof raw === 'function' ? raw(res.headers) : raw
    const parsed = schema.safeParse(await res.json())
    if (!parsed.success) {
      throw new GitHubError('GitHub sent data in an unexpected shape.', 0, 'shape')
    }
    const etag = res.headers.get('etag')
    if (etag !== null && etag !== '' && etag !== MISSING) {
      use.fresh.set(key, { etag, body: JSON.stringify(parsed.data), at })
    }
    return parsed.data
  }

  /** Not for this token: a repository's pull requests or a commit's checks; asked every look. */
  const hidden = { statuses: [403, 404], keepMs: 0 }

  const must = <T>(v: T | null): T => {
    if (v === null) throw new GitHubError("GitHub doesn't show this to the token.", 404)
    return v
  }

  return {
    use,
    stats,
    /** A GET of a path this portal built, as `get` above: for the board's reads (board-api.ts). */
    read: async <T>(path: string, raw: RawOf<T>, stored: z.ZodType<T>): Promise<T> =>
      must(await get(path, raw, stored)),
    /**
     * The token's account, kind and scopes. `fresh` asks without the ETag: scopes edited on the
     * same token may still answer 304.
     */
    async account(fresh = false): Promise<TokenLook> {
      return must(await get('/user', RawUser, StoredUser, undefined, fresh))
    },
    /** The account's own repositories, most recently pushed first (at most 30). */
    async ownRepos(): Promise<StoredRepo[]> {
      const list = must(
        await get(
          '/user/repos?affiliation=owner&sort=pushed&per_page=30',
          z.array(RawRepo),
          z.array(StoredRepo.extend({ archived: z.boolean() })),
        ),
      )
      return list.filter((r) => !r.archived).map((r) => ({ name: r.name, pushedAt: r.pushedAt }))
    },
    /** Open pull requests; null when GitHub doesn't show the repository to the token. */
    async openPulls(repo: string): Promise<StoredPull[] | null> {
      return await get(
        `/repos/${repo}/pulls?state=open&per_page=50`,
        z.array(RawPull),
        z.array(StoredPull),
        hidden,
      )
    },
    /** The 30 closed pull requests updated last; null as openPulls. */
    async closedPulls(repo: string): Promise<StoredPull[] | null> {
      return await get(
        `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=30`,
        z.array(RawPull),
        z.array(StoredPull),
        hidden,
      )
    },
    /** The checks on a commit, summed up; "none" when GitHub won't show them. */
    async checks(repo: string, sha: string): Promise<Checks> {
      const got = await get(
        `/repos/${repo}/commits/${sha}/check-runs?per_page=100`,
        RawChecks,
        StoredChecks,
        // Kept ten minutes: a token without Checks would otherwise cost a call per pull request a
        // minute. The key holds the commit, so a new push asks again at once.
        { statuses: [403, 404, 422], keepMs: 10 * 60_000 },
      )
      return got?.checks ?? 'none'
    },
    /**
     * The repository's self-hosted runners, counted and one by one; null when the token may not
     * read them, an answer kept for MISSING_MS before asking again.
     */
    async runners(repo: string): Promise<StoredRunners | null> {
      return await get(runnersPath(repo), RawRunners, StoredRunners, {
        statuses: [403, 404],
        keepMs: MISSING_MS,
      })
    },
  }
}

export type GitHubClient = ReturnType<typeof gitHubClient>
