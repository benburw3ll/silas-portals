// One look at GitHub: the token's account, the watched repositories, each one's open pull
// requests with their checks, the ones merged in the last day and its self-hosted runners. It
// stores the snapshot, the new ETags and the pull requests seen in one batch, then sends
// github.updated and the named events for what changed since the last look.
// Logs carry counts, statuses and durations only: never the token, a name or a title.
import type { PluginContext } from '@silas/sdk'
import { and, eq, like, notInArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import {
  checksFailed,
  countsAsFailing,
  pullMerged,
  RepoName,
  runnersChanged,
  updated,
  type Checks,
  type Pull,
  type Repo,
  type Runners,
} from '../contract.ts'
import {
  errorCode,
  GitHubError,
  gitHubClient,
  LOOK_CACHE,
  TOKEN_SECRET,
  type Cached,
  type Fetch,
  type GitHubClient,
  type StoredPull,
  type StoredRepo,
} from './api.ts'
import { etags, pulls } from './schema.ts'
import { emptyView, readSettings, readStored, storeLook, type Stored, type View } from './store.ts'

const DAY_MS = 24 * 60 * 60_000
/** With no repositories chosen: the account's own ones pushed to in this long, at most MAX_REPOS. */
const RECENT_MS = 14 * DAY_MS
const MAX_REPOS = 12
/** A pull request's row goes this long after its last change, unless it is still open. */
const KEEP_PULLS_MS = 30 * DAY_MS
/** Repositories, and check calls within one, asked about at once. */
const AT_ONCE = 4

type Batch = [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
type PullRow = typeof pulls.$inferSelect

interface RepoLook {
  name: string
  pushedAt: string | null
  /** GitHub didn't show its pull requests to the token (403 or 404). */
  hidden: boolean
  open: (StoredPull & { checks: Checks })[]
  merged: StoredPull[]
  runners: Runners | null
}

/** Runs `run` on each item, at most `limit` at a time, keeping the order. */
export async function eachLimited<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = []
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await run(items[i] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

async function watched(
  client: GitHubClient,
  chosen: readonly string[],
  now: Date,
): Promise<StoredRepo[]> {
  if (chosen.length > 0) return chosen.map((name) => ({ name, pushedAt: null }))
  const since = now.getTime() - RECENT_MS
  return (await client.ownRepos())
    .filter((r) => r.pushedAt !== null && Date.parse(r.pushedAt) >= since)
    .filter((r) => RepoName.safeParse(r.name).success)
    .slice(0, MAX_REPOS)
}

async function lookRepo(client: GitHubClient, repo: StoredRepo, now: Date): Promise<RepoLook> {
  const [open, closed, runners] = await Promise.all([
    client.openPulls(repo.name),
    client.closedPulls(repo.name),
    client.runners(repo.name),
  ])
  const since = now.getTime() - DAY_MS
  const merged = (closed ?? []).filter(
    (p) => p.mergedAt !== null && Date.parse(p.mergedAt) >= since,
  )
  const checks = await eachLimited(open ?? [], AT_ONCE, (p) => client.checks(repo.name, p.sha))
  return {
    name: repo.name,
    pushedAt: repo.pushedAt,
    hidden: open === null || closed === null,
    open: (open ?? []).map((p, i) => ({ ...p, checks: checks[i] ?? 'none' })),
    merged,
    // The snapshot keeps the counts; the names and states stay in the look's cache row, where
    // github.runners reads them (runners.ts).
    runners:
      runners === null
        ? null
        : { total: runners.total, online: runners.online, busy: runners.busy },
  }
}

const keyOf = (repo: string, n: number) => `${repo}#${String(n)}`

function toPull(repo: string, p: StoredPull, checks: Checks): Pull {
  return {
    number: p.number,
    title: p.title,
    url: `https://github.com/${repo}/pull/${String(p.number)}`,
    branch: p.branch,
    draft: p.draft,
    author: p.author,
    summary: p.summary,
    checks,
    openedAt: p.openedAt,
    updatedAt: p.updatedAt,
    mergedAt: p.mergedAt,
  }
}

const latest = (times: readonly (string | null)[]): number =>
  Math.max(0, ...times.map((t) => (t === null ? 0 : Date.parse(t))))

/** The snapshot's repositories: those with open pull requests first, then by latest activity. */
function reposOf(looks: readonly RepoLook[]): Repo[] {
  const repos = looks.map((r, index) => {
    const open = r.open
      .map((p) => toPull(r.name, p, p.checks))
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    // A merged pull request's checks say nothing to act on, and the last ones seen while it was
    // open are usually still running (the merge follows the green within seconds): none.
    const merged = r.merged
      .map((p) => toPull(r.name, p, 'none'))
      .sort((a, b) => Date.parse(b.mergedAt ?? '') - Date.parse(a.mergedAt ?? ''))
    const activity = latest([
      r.pushedAt,
      ...open.map((p) => p.updatedAt),
      ...merged.map((p) => p.mergedAt),
    ])
    const repo: Repo = {
      name: r.name,
      url: `https://github.com/${r.name}`,
      runners: r.runners,
      open,
      merged,
    }
    return { repo, activity, index }
  })
  repos.sort(
    (a, b) =>
      Number(b.repo.open.length > 0) - Number(a.repo.open.length > 0) ||
      b.activity - a.activity ||
      a.index - b.index,
  )
  return repos.map((r) => r.repo)
}

function totalsOf(repos: readonly Repo[]): View['totals'] {
  const runners = repos.flatMap((r) => (r.runners === null ? [] : [r.runners]))
  return {
    open: repos.reduce((n, r) => n + r.open.length, 0),
    failing: repos.reduce((n, r) => n + r.open.filter(countsAsFailing).length, 0),
    merged: repos.reduce((n, r) => n + r.merged.length, 0),
    runnersOnline: runners.reduce((n, r) => n + r.online, 0),
    runnersTotal: runners.reduce((n, r) => n + r.total, 0),
    runnersBusy: runners.reduce((n, r) => n + r.busy, 0),
  }
}

/**
 * The pull requests' rows after this look, the writes that get them there, and what turned:
 * open ones, no draft, whose checks turned failing, and merges seen for the first time. A
 * repository in `quiet` (the first look, or one newly watched) is recorded without events, so
 * switching the portal on doesn't announce the past.
 */
function notePulls(
  ctx: PluginContext,
  looks: readonly RepoLook[],
  rows: Map<string, PullRow>,
  quiet: (repo: string) => boolean,
) {
  const now = ctx.now()
  const at = now.toISOString()
  const writes: BatchItem<'sqlite'>[] = []
  const failed: number[] = []
  const merged: { number: number; at: string; day: string }[] = []
  const put = (row: PullRow) => {
    rows.set(keyOf(row.repo, row.number), row)
    const { checks, mergedAt, mergedDay, updatedAt } = row
    writes.push(
      ctx.db
        .insert(pulls)
        .values(row)
        .onConflictDoUpdate({
          target: [pulls.repo, pulls.number],
          set: { checks, mergedAt, mergedDay, updatedAt },
        }),
    )
  }
  const fresh = (repo: string, p: StoredPull, checks: Checks): PullRow => ({
    repo,
    number: p.number,
    checks,
    openedAt: p.openedAt,
    openedDay: ctx.dayOf(new Date(p.openedAt)),
    mergedAt: null,
    mergedDay: null,
    createdAt: at,
    updatedAt: at,
  })
  for (const r of looks) {
    for (const p of r.open) {
      const old = rows.get(keyOf(r.name, p.number))
      // A draft's failing checks are kept as none: they don't count, and the day it is marked
      // ready with them still failing is the day they fail, so that look says so once.
      const checks: Checks = p.checks === 'failing' && !countsAsFailing(p) ? 'none' : p.checks
      if (old?.checks === checks) continue
      put(old === undefined ? fresh(r.name, p, checks) : { ...old, checks, updatedAt: at })
      if (checks === 'failing' && (old !== undefined || !quiet(r.name))) failed.push(p.number)
    }
    for (const p of r.merged) {
      const old = rows.get(keyOf(r.name, p.number))
      if (p.mergedAt === null || (old !== undefined && old.mergedAt !== null)) continue
      const day = ctx.dayOf(new Date(p.mergedAt))
      put({
        ...(old ?? fresh(r.name, p, 'none')),
        mergedAt: p.mergedAt,
        mergedDay: day,
        updatedAt: at,
      })
      if (old !== undefined || !quiet(r.name))
        merged.push({ number: p.number, at: p.mergedAt, day })
    }
  }
  const open = new Set(looks.flatMap((r) => r.open.map((p) => keyOf(r.name, p.number))))
  const cutoff = now.getTime() - KEEP_PULLS_MS
  for (const [key, row] of rows) {
    if (open.has(key) || Date.parse(row.updatedAt) >= cutoff) continue
    rows.delete(key)
    writes.push(
      ctx.db.delete(pulls).where(and(eq(pulls.repo, row.repo), eq(pulls.number, row.number))),
    )
  }
  return { writes, failed, merged }
}

function cacheWrites(ctx: PluginContext, use: GitHubClient['use']): BatchItem<'sqlite'>[] {
  const at = ctx.now().toISOString()
  const writes: BatchItem<'sqlite'>[] = [...use.fresh].map(([url, c]) =>
    ctx.db
      .insert(etags)
      .values({ url, etag: c.etag, body: c.body, createdAt: at, updatedAt: at })
      .onConflictDoUpdate({
        target: etags.url,
        set: { etag: c.etag, body: c.body, updatedAt: at },
      }),
  )
  // The look prunes only its own rows: the boards keep theirs (BOARD_CACHE).
  if (use.used.size > 0) {
    writes.push(
      ctx.db
        .delete(etags)
        .where(and(like(etags.url, `${LOOK_CACHE} %`), notInArray(etags.url, [...use.used]))),
    )
  }
  return writes
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many)

/**
 * Looks at GitHub once, if a token is stored; stores and announces what it saw. `recheckToken`
 * asks for the token's account without the ETag, so scopes just added show at once.
 */
export async function look(
  ctx: PluginContext,
  http: Fetch,
  opts: { recheckToken?: boolean } = {},
): Promise<void> {
  const token = (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
  if (token === '') return
  const started = performance.now()
  const now = ctx.now()
  const at = now.toISOString()
  const settings = await readSettings(ctx)
  const prev = await readStored(ctx)
  const cache = new Map<string, Cached>(
    (
      await ctx.db
        .select()
        .from(etags)
        .where(like(etags.url, `${LOOK_CACHE} %`))
    ).map((r) => [r.url, { etag: r.etag, body: r.body, at: r.updatedAt }]),
  )
  const client = gitHubClient(ctx, http, token, cache)
  const ms = () => Math.round(performance.now() - started)
  try {
    const me = await client.account(opts.recheckToken === true)
    const repos = await watched(client, settings.repos, now)
    const looks = await eachLimited(repos, AT_ONCE, (r) => lookRepo(client, r, now))

    const rows = new Map(
      (await ctx.db.select().from(pulls)).map((r) => [keyOf(r.repo, r.number), r] as const),
    )
    const before = prev?.view.checkedAt == null ? null : prev.view
    const known = new Set(before?.repos.map((r) => r.name) ?? [])
    const noted = notePulls(ctx, looks, rows, (repo) => !known.has(repo))
    const shown = reposOf(looks)
    const hidden = looks.filter((r) => r.hidden).length
    const view: View = {
      account: me.login,
      repos: shown,
      totals: totalsOf(shown),
      checkedAt: at,
      error:
        hidden === 0
          ? null
          : `GitHub doesn't show ${String(hidden)} watched ${plural(hidden, 'repository', 'repositories')} to the token.`,
      callsLeft: client.stats.callsLeft ?? prev?.view.callsLeft ?? null,
      tokenKind: me.tokenKind,
      scopes: me.scopes,
    }
    const stored: Stored = { view, lookedAt: at, failures: 0, refused: false }
    await ctx.db.batch([
      storeLook(ctx, stored),
      ...noted.writes,
      ...cacheWrites(ctx, client.use),
    ] as Batch)

    ctx.emit(updated, { ...view, settings })
    for (const number of noted.failed) {
      ctx.emit(checksFailed, { number, failing: Math.max(1, view.totals.failing), at })
    }
    for (const m of noted.merged) {
      const today = [...rows.values()].filter((r) => r.mergedDay === m.day).length
      ctx.emit(pullMerged, { number: m.number, today: Math.max(1, today), at: m.at })
    }
    if (before !== null && before.totals.runnersOnline !== view.totals.runnersOnline) {
      ctx.emit(runnersChanged, {
        online: view.totals.runnersOnline,
        total: view.totals.runnersTotal,
        at,
      })
    }
    ctx.log.info(
      {
        repos: shown.length,
        open: view.totals.open,
        calls: client.stats.calls,
        notModified: client.stats.notModified,
        callsLeft: view.callsLeft,
        ms: ms(),
      },
      'GitHub looked at',
    )
  } catch (err) {
    if (ctx.signal.aborted) throw err
    const gh = err instanceof GitHubError ? err : null
    const failures = (prev?.failures ?? 0) + 1
    const view: View = {
      ...(prev?.view ?? emptyView()),
      error: gh?.message ?? "Couldn't read GitHub's answer.",
      callsLeft: client.stats.callsLeft ?? prev?.view.callsLeft ?? null,
    }
    await ctx.db.batch([
      storeLook(ctx, { view, lookedAt: at, failures, refused: gh?.status === 401 }),
    ])
    ctx.emit(updated, { ...view, settings })
    ctx.log.warn(
      {
        http: gh?.status ?? null,
        code: gh === null ? errorCode(err) : gh.code,
        kind: err instanceof Error ? err.name : typeof err,
        failures,
        calls: client.stats.calls,
        ms: ms(),
      },
      'GitHub look failed',
    )
  }
}
