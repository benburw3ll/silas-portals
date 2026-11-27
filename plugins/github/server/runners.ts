// The runners one by one (github.runners, the owner's finding of 2026-11-27). Each runner's name
// and state come from the look's own read of the runners, kept in its cache row (api.ts,
// keptRunners), so the list costs no call. Only for a repository with a busy runner, and only when
// asked (the body's Runners view, or Silas), never on the poll: its in-progress workflow runs (at
// most MAX_RUNS), then their jobs, matched to the runners by `runner_name`. The same client as the
// look (ETags, 304s, the hourly limit), with its own cache prefix, which only this read prunes.
// When GitHub can't be reached or refuses, it answers the stored list and says why. Logs carry
// counts, statuses and durations only: never the token, a name or a branch.
import type { PluginContext } from '@silas/sdk'
import { and, inArray, like, notInArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import { MAX_RUNS, type RepoRunners, type RunnerJob, type RunnerList } from '../contract.ts'
import {
  cut,
  gitHubClient,
  iso,
  keptRunners,
  LOOK_CACHE,
  RUNS_CACHE,
  runnersPath,
  TOKEN_SECRET,
  type Cached,
  type Fetch,
  type GitHubClient,
  type StoredRunners,
} from './api.ts'
import { plainError } from './boards.ts'
import { eachLimited } from './look.ts'
import { etags } from './schema.ts'
import { emptyView, readStored, storeCallsLeft } from './store.ts'

/** Repositories asked about at once. */
const AT_ONCE = 4

/** A workflow run in progress, as kept: what its jobs are for. */
const StoredRun = z.object({
  id: z.int(),
  workflow: z.string(),
  branch: z.string().nullable(),
  pull: z.int().nullable(),
})
type StoredRun = z.infer<typeof StoredRun>

const RawRuns = z
  .looseObject({
    workflow_runs: z.array(
      z.looseObject({
        id: z.int().min(1),
        name: z.string().nullish(),
        head_branch: z.string().nullish(),
        pull_requests: z.array(z.looseObject({ number: z.int().min(1) })).nullish(),
      }),
    ),
  })
  .transform((r) =>
    r.workflow_runs.slice(0, MAX_RUNS).map((x): StoredRun => ({
      id: x.id,
      workflow: cut(x.name ?? '', 200),
      branch: x.head_branch == null ? null : cut(x.head_branch, 255),
      pull: x.pull_requests?.[0]?.number ?? null,
    })),
  )

/** A runner's name as the look keeps it (api.ts), so a job's `runner_name` matches it. */
const runnerName = (name: string): string => cut(name.trim(), 100)

/** A job in progress on a named runner. */
const StoredJob = z.object({
  runner: z.string(),
  name: z.string(),
  workflow: z.string().nullable(),
  startedAt: z.string().nullable(),
})
type StoredJob = z.infer<typeof StoredJob>

const RawJobs = z
  .looseObject({
    jobs: z.array(
      z.looseObject({
        name: z.string(),
        status: z.string(),
        runner_name: z.string().nullish(),
        workflow_name: z.string().nullish(),
        started_at: z.string().nullish(),
      }),
    ),
  })
  .transform((r) =>
    r.jobs.flatMap((j): StoredJob[] =>
      j.status !== 'in_progress' || j.runner_name == null || j.runner_name.trim() === ''
        ? []
        : [
            {
              runner: runnerName(j.runner_name),
              name: cut(j.name, 200),
              workflow: j.workflow_name == null ? null : cut(j.workflow_name, 200),
              startedAt: j.started_at == null ? null : iso(j.started_at),
            },
          ],
    ),
  )

/** What each busy runner of `repo` runs now, by the runner's name. */
async function jobsOf(client: GitHubClient, repo: string): Promise<Map<string, RunnerJob>> {
  const runs = await client.read(
    `/repos/${repo}/actions/runs?status=in_progress&per_page=${String(MAX_RUNS)}`,
    RawRuns,
    z.array(StoredRun),
  )
  const jobs = await eachLimited(runs, MAX_RUNS, (run) =>
    client.read(
      `/repos/${repo}/actions/runs/${String(run.id)}/jobs?filter=latest&per_page=50`,
      RawJobs,
      z.array(StoredJob),
    ),
  )
  const found = new Map<string, RunnerJob>()
  runs.forEach((run, i) => {
    for (const job of jobs[i] ?? []) {
      if (found.has(job.runner)) continue
      found.set(job.runner, {
        name: job.name,
        workflow: job.workflow ?? run.workflow,
        branch: run.branch,
        pull: run.pull,
        startedAt: job.startedAt,
      })
    }
  })
  return found
}

/** The statements that keep what the read got, and drop its rows it didn't ask for this time. */
function cacheWrites(ctx: PluginContext, client: GitHubClient): BatchItem<'sqlite'>[] {
  const at = ctx.now().toISOString()
  return [
    ...[...client.use.fresh].map(([url, c]) =>
      ctx.db
        .insert(etags)
        .values({ url, etag: c.etag, body: c.body, createdAt: at, updatedAt: at })
        .onConflictDoUpdate({
          target: etags.url,
          set: { etag: c.etag, body: c.body, updatedAt: at },
        }),
    ),
    ctx.db
      .delete(etags)
      .where(and(like(etags.url, `${RUNS_CACHE} %`), notInArray(etags.url, [...client.use.used]))),
  ]
}

/** The runners as the look last kept them: each watched repository with at least one. */
async function keptLists(ctx: PluginContext) {
  const view = (await readStored(ctx))?.view ?? emptyView()
  const names = view.repos.filter((r) => (r.runners?.total ?? 0) > 0).map((r) => r.name)
  const key = (repo: string) => `${LOOK_CACHE} ${runnersPath(repo)}`
  const rows =
    names.length === 0
      ? []
      : await ctx.db
          .select({ url: etags.url, etag: etags.etag, body: etags.body })
          .from(etags)
          .where(inArray(etags.url, names.map(key)))
  const byKey = new Map(rows.map((r) => [r.url, r]))
  const lists = names.flatMap((repo): { repo: string; kept: StoredRunners }[] => {
    const kept = keptRunners(byKey.get(key(repo)))
    return kept === null || kept.list.length === 0 ? [] : [{ repo, kept }]
  })
  return { lists, checkedAt: view.checkedAt }
}

/** Each runner with its state, and the job each busy one runs now (see the file's head). */
export async function readRunners(ctx: PluginContext, http: Fetch): Promise<RunnerList> {
  const started = performance.now()
  const { lists, checkedAt } = await keptLists(ctx)
  const busy = lists.filter((l) => l.kept.list.some((r) => r.state === 'busy'))
  const token = (await ctx.secrets.get(TOKEN_SECRET))?.trim() ?? ''
  const jobs = new Map<string, Map<string, RunnerJob>>()
  let error: string | null = null
  if (busy.length > 0 && token !== '') {
    const cache = new Map<string, Cached>(
      (
        await ctx.db
          .select()
          .from(etags)
          .where(like(etags.url, `${RUNS_CACHE} %`))
      ).map((r) => [r.url, { etag: r.etag, body: r.body, at: r.updatedAt }]),
    )
    const client = gitHubClient(ctx, http, token, cache, RUNS_CACHE)
    const read = await eachLimited(busy, AT_ONCE, async ({ repo }) => {
      try {
        return { repo, jobs: await jobsOf(client, repo), error: null }
      } catch (err) {
        if (ctx.signal.aborted) throw err
        return { repo, jobs: new Map<string, RunnerJob>(), error: plainError(err) }
      }
    })
    for (const r of read) jobs.set(r.repo, r.jobs)
    error = read.find((r) => r.error !== null)?.error ?? null
    await ctx.db.batch([storeCallsLeft(ctx, client.stats.callsLeft), ...cacheWrites(ctx, client)])
    ctx.log.info(
      {
        repos: busy.length,
        failed: read.filter((r) => r.error !== null).length,
        calls: client.stats.calls,
        notModified: client.stats.notModified,
        callsLeft: client.stats.callsLeft,
        ms: Math.round(performance.now() - started),
      },
      "GitHub runners' jobs read",
    )
  }
  const repos = lists.map(({ repo, kept }): RepoRunners => ({
    repo,
    runners: kept.list.map((r) => ({
      name: r.name,
      state: r.state,
      job: r.state === 'busy' ? (jobs.get(repo)?.get(r.name) ?? null) : null,
    })),
  }))
  return { repos, checkedAt, error }
}
