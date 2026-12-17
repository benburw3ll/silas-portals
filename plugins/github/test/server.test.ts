// GitHub on the server, against a fake GitHub (no network): two invented repositories, their
// pull requests, checks and runners, with ETags and the hourly limit as GitHub sends them.
// Synthetic data only.
import type { ActionImpl } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { Snapshot } from '../contract.ts'
import { API, summaryOf, type Fetch } from '../server/api.ts'
import { githubPlugin } from '../server/index.ts'
import { pullsLine, REFUSED_CAUSE, SETUP_STEP } from '../server/knows.ts'

const NOW = new Date('2026-03-10T15:00:00.000Z')
const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
// Assembled at runtime so no token-shaped literal sits in the repo.
const TOKEN = ['fake', 'github', 'token', 'value'].join('-')
const ALPHA = 'example-account/alpha'
const BETA = 'example-account/beta'

const pull = (
  number: number,
  sha: string,
  at: { created: string; updated: string; merged?: string },
  extra: Record<string, unknown> = {},
) => ({
  number,
  title: `Change ${String(number)}`,
  body: null,
  draft: false,
  user: { login: 'example-dev' },
  head: { ref: `branch-${String(number)}`, sha },
  created_at: at.created,
  updated_at: at.updated,
  merged_at: at.merged ?? null,
  ...extra,
})

const run = (conclusion: string | null) => ({
  status: conclusion === null ? 'in_progress' : 'completed',
  conclusion,
})

function scenario() {
  return {
    status: null as number | null,
    /** A call that never reached GitHub, thrown as fetch throws it. */
    down: null as Error | null,
    left: 4000,
    repos: [
      { full_name: BETA, pushed_at: '2026-03-10T14:30:00Z', archived: false },
      { full_name: ALPHA, pushed_at: '2026-03-10T14:00:00Z', archived: false },
      // Pushed too long ago to be watched.
      { full_name: 'example-account/gamma', pushed_at: '2026-02-01T00:00:00Z', archived: false },
    ],
    pulls: {
      [ALPHA]: {
        open: [
          pull(
            1,
            'a1',
            { created: '2026-03-09T10:00:00Z', updated: '2026-03-10T12:00:00Z' },
            {
              body: '<!-- the template -->\n## Why\n\n**Adds** the [widget](https://example.invalid) for the _body_.\nMore.',
            },
          ),
          pull(
            2,
            'b2',
            { created: '2026-03-10T09:00:00Z', updated: '2026-03-10T14:00:00Z' },
            { draft: true },
          ),
          pull(
            3,
            'c3',
            { created: '2026-03-08T09:00:00Z', updated: '2026-03-08T10:00:00Z' },
            { body: '- [ ] first item' },
          ),
        ],
        closed: [
          pull(4, 'd4', {
            created: '2026-03-10T08:00:00Z',
            updated: '2026-03-10T13:00:00Z',
            merged: '2026-03-10T13:00:00Z',
          }),
          // Closed without merging, and merged too long ago: neither shows.
          pull(5, 'e5', { created: '2026-03-10T08:00:00Z', updated: '2026-03-10T11:00:00Z' }),
          pull(6, 'f6', {
            created: '2026-03-06T08:00:00Z',
            updated: '2026-03-07T11:00:00Z',
            merged: '2026-03-07T11:00:00Z',
          }),
        ],
      },
      [BETA]: { open: [], closed: [] },
    } as Record<string, { open: unknown[]; closed: unknown[] }>,
    checks: {
      a1: [run('success'), run(null)],
      b2: [run('success'), run('skipped')],
      c3: [run('failure'), run('success')],
    } as Record<string, unknown[]>,
    runners: {
      [ALPHA]: [
        { status: 'online', busy: true },
        { status: 'online', busy: false },
        { status: 'offline', busy: false },
      ],
      [BETA]: 403,
    } as Record<string, unknown[] | number>,
  }
}
type Scenario = ReturnType<typeof scenario>

/** Plays GitHub's REST API from a scenario, with ETags, 304s and the hourly limit. */
function fakeGitHub(s: Scenario) {
  const calls: { path: string; status: number; headers: Headers }[] = []
  const route = (path: string): unknown => {
    if (path === '/user') return { login: 'example-account', id: 1 }
    if (path.startsWith('/user/repos?')) return s.repos
    const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path)
    const repo = m?.[1] ?? ''
    const rest = m?.[2] ?? ''
    if (rest.startsWith('pulls?state=open')) return s.pulls[repo]?.open ?? 404
    if (rest.startsWith('pulls?state=closed')) return s.pulls[repo]?.closed ?? 404
    const sha = /^commits\/([^/]+)\/check-runs/.exec(rest)?.[1]
    if (sha !== undefined) {
      const runs = s.checks[sha] ?? []
      return { total_count: runs.length, check_runs: runs }
    }
    if (rest.startsWith('actions/runners')) {
      const r = s.runners[repo] ?? 404
      return typeof r === 'number' ? r : { total_count: r.length, runners: r }
    }
    return 404
  }
  const http: Fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.slice(API.length)
    const headers = new Headers(init?.headers)
    const limit = { 'x-ratelimit-remaining': String(s.left) }
    const answer = (res: Response) => {
      calls.push({ path, status: res.status, headers })
      return Promise.resolve(res)
    }
    if (s.down !== null) return Promise.reject(s.down)
    if (s.status !== null) {
      return answer(Response.json({ message: 'Refused' }, { status: s.status, headers: limit }))
    }
    const body = route(path)
    if (typeof body === 'number') {
      return answer(Response.json({}, { status: body, headers: limit }))
    }
    const etag = `"${createHash('sha1').update(JSON.stringify(body)).digest('hex')}"`
    if (headers.get('if-none-match') === etag) {
      return answer(new Response(null, { status: 304, headers: { etag, ...limit } }))
    }
    s.left -= 1
    return answer(
      Response.json(body, { headers: { etag, 'x-ratelimit-remaining': String(s.left) } }),
    )
  }
  return { http, calls }
}

/** The fields of the log's "GitHub look failed" line. */
const failedLook = (lines: string[]) =>
  lines
    .map((l) => JSON.parse(l) as { obj: Record<string, unknown>; msg?: string })
    .find((l) => l.msg === 'GitHub look failed')?.obj

function setup(s = scenario(), opts: { token?: boolean } = {}) {
  const gh = fakeGitHub(s)
  const plugin = githubPlugin({ fetch: gh.http })
  const db = testDb(plugin.migrations)
  const secrets = new Map<string, string>(opts.token === false ? [] : [['token', TOKEN]])
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  const make = (now = NOW) =>
    fakeContext({ now, db, secrets, log: { debug: log, info: log, warn: log, error: log } })
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const call = async (name: string, input: object = {}, now = NOW) => {
    const a = action(name)
    return Snapshot.parse(await a.run(a.contract.input.parse(input), make(now).ctx))
  }
  /** Runs github.poll at `now`; answers what it emitted. */
  const poll = async (now = NOW) => {
    const job = plugin.jobs.find((j) => j.name === 'github.poll')
    if (job === undefined) throw new Error('github.poll')
    const fake = make(now)
    await job.run(fake.job)
    return fake.emitted
  }
  const named = (emitted: { topic: string; payload: unknown }[]) =>
    emitted.filter((e) => e.topic !== 'github.updated')
  return { s, gh, plugin, lines, make, call, poll, named }
}

describe('github on the server', () => {
  it('builds the snapshot from GitHub, with its daily line and glance', async () => {
    const t = setup()
    const emitted = await t.poll()
    const snap = await t.call('github.status')

    expect(snap.account).toBe('example-account')
    // Alpha has open pull requests, so it comes first though beta was pushed later.
    expect(snap.repos.map((r) => r.name)).toEqual([ALPHA, BETA])
    const [alpha, beta] = snap.repos
    expect(alpha?.runners).toEqual({ total: 3, online: 2, busy: 1 })
    expect(beta?.runners).toBeNull()
    expect(alpha?.open.map((p) => [p.number, p.checks])).toEqual([
      [2, 'passing'],
      [1, 'running'],
      [3, 'failing'],
    ])
    expect(alpha?.open[1]).toMatchObject({
      url: `https://github.com/${ALPHA}/pull/1`,
      branch: 'branch-1',
      author: 'example-dev',
      summary: 'Adds the widget for the body.',
      openedAt: '2026-03-09T10:00:00.000Z',
      mergedAt: null,
    })
    expect(alpha?.open[0]?.draft).toBe(true)
    expect(alpha?.open[2]?.summary).toBe('first item')
    expect(alpha?.merged.map((p) => [p.number, p.mergedAt])).toEqual([
      [4, '2026-03-10T13:00:00.000Z'],
    ])
    expect(snap.totals).toEqual({
      open: 3,
      failing: 1,
      merged: 1,
      runnersOnline: 2,
      runnersTotal: 3,
      runnersBusy: 1,
    })
    expect(snap).toMatchObject({
      checkedAt: NOW.toISOString(),
      error: null,
      callsLeft: t.s.left,
      settings: { repos: [] },
    })

    // Every call carried GitHub's headers; the first look announces nothing from the past.
    for (const c of t.gh.calls) {
      expect(c.headers.get('accept')).toBe('application/vnd.github+json')
      expect(c.headers.get('x-github-api-version')).toBe('2022-11-28')
      expect(c.headers.get('authorization')).toBe(`Bearer ${TOKEN}`)
    }
    expect(emitted.map((e) => e.topic)).toEqual(['github.updated'])

    const ctx = t.make().ctx
    expect(await t.plugin.status?.(ctx)).toEqual({ state: 'ready' })
    // One runner is offline: only github.status says so, never the line, its tone or the day.
    const day = 'Merged 1 and opened 2 pull requests.'
    const line = { value: '3', state: '3 open · 1 failing', tone: 'bad' }
    expect(await t.plugin.knows?.dailyLine('2026-03-10', ctx)).toBe(day)
    expect(await t.plugin.knows?.dailyLine('2026-03-01', ctx)).toBeNull()
    expect(await t.plugin.glance?.('pulls', ctx)).toEqual(line)

    // Every runner back online, or every one offline: the line and the day are the same.
    for (const status of ['online', 'offline']) {
      t.s.runners[ALPHA] = [
        { status, busy: false },
        { status, busy: false },
        { status, busy: false },
      ]
      await t.call('github.refresh')
      expect(await t.plugin.knows?.dailyLine('2026-03-10', t.make().ctx)).toBe(day)
      expect(await t.plugin.glance?.('pulls', t.make().ctx)).toEqual(line)
    }
  })

  it('never counts a draft’s failing checks: no checksFailed and no red, while a failing pull request still counts', async () => {
    const t = setup()
    await t.poll()
    // Pull request 2, a draft, fails; 3, no draft, was failing already.
    t.s.checks.b2 = [run('failure')]
    expect(t.named(await t.poll(later(1)))).toEqual([])
    const snap = await t.call('github.status', {}, later(1))
    // Its row still has its checks as they are, marked a draft.
    expect(snap.repos[0]?.open.find((p) => p.number === 2)).toMatchObject({
      draft: true,
      checks: 'failing',
    })
    expect(snap.totals.failing).toBe(1)
    expect(await t.plugin.glance?.('pulls', t.make(later(1)).ctx)).toEqual({
      value: '3',
      state: '3 open · 1 failing',
      tone: 'bad',
    })
    // With 3 passing, only the draft fails: GitHub is not red.
    t.s.checks.c3 = [run('success')]
    await t.call('github.refresh', {}, later(2))
    expect(await t.plugin.glance?.('pulls', t.make(later(2)).ctx)).toEqual({
      value: '3',
      state: 'pull requests open',
      tone: 'good',
    })
    // Marked ready with its checks still failing: it counts from now, and says so once.
    ;(t.s.pulls[ALPHA]?.open[1] as Record<string, unknown>).draft = false
    expect(t.named(await t.poll(later(3))).map((e) => e.topic)).toEqual(['github.checksFailed'])
    expect(t.named(await t.poll(later(4)))).toEqual([])
  })

  it('reuses the stored answers when GitHub says nothing changed (304)', async () => {
    const t = setup()
    await t.poll()
    const first = await t.call('github.status')
    const before = t.gh.calls.length
    await t.poll(later(1))
    const second = await t.call('github.status')

    const again = t.gh.calls.slice(before)
    expect(again.length).toBeGreaterThan(0)
    expect(again.filter((c) => c.status !== 304).map((c) => [c.path, c.status])).toEqual([])
    expect({ ...second, checkedAt: null }).toEqual({ ...first, checkedAt: null })
  })

  it('sends checksFailed, pullMerged and runnersChanged once each', async () => {
    const t = setup()
    await t.poll()
    // Pull request 2 is no draft any more and its checks fail, 1 merges and the offline runner
    // comes back.
    t.s.checks.b2 = [run('failure')]
    const alpha = t.s.pulls[ALPHA]
    const one = alpha?.open.shift() as Record<string, unknown>
    ;(alpha?.open[0] as Record<string, unknown>).draft = false
    alpha?.closed.unshift({ ...one, merged_at: '2026-03-10T15:00:30Z' })
    t.s.runners[ALPHA] = [
      { status: 'online', busy: true },
      { status: 'online', busy: false },
      { status: 'online', busy: false },
    ]

    expect(t.named(await t.poll(later(1)))).toEqual([
      {
        topic: 'github.checksFailed',
        payload: { number: 2, failing: 2, at: later(1).toISOString() },
      },
      {
        topic: 'github.pullMerged',
        payload: { number: 1, today: 2, at: '2026-03-10T15:00:30.000Z' },
      },
      {
        topic: 'github.runnersChanged',
        payload: { online: 3, total: 3, at: later(1).toISOString() },
      },
    ])
    expect(t.named(await t.poll(later(2)))).toEqual([])
  })

  it('shows no checks on a merged pull request, whatever they were while it was open', async () => {
    const t = setup()
    await t.poll()
    // Pull request 1's checks were still running at the last look; then it merged.
    const alpha = t.s.pulls[ALPHA]
    const one = alpha?.open.shift() as Record<string, unknown>
    alpha?.closed.unshift({ ...one, merged_at: '2026-03-10T15:00:30Z' })
    await t.poll(later(1))
    const merged = (await t.call('github.status', {}, later(1))).repos[0]?.merged
    expect(merged?.map((p) => [p.number, p.checks])).toEqual([
      [1, 'none'],
      [4, 'none'],
    ])
  })

  it('reads as failing when GitHub refuses the token, and never logs it', async () => {
    const t = setup()
    t.s.status = 401
    const emitted = await t.poll()

    const ctx = t.make().ctx
    expect(await t.plugin.status?.(ctx)).toEqual({ state: 'failing', cause: REFUSED_CAUSE })
    expect((await t.call('github.status')).error).toBe('GitHub refused the token.')
    expect(t.lines.length).toBeGreaterThan(0)
    for (const text of [...t.lines, JSON.stringify(emitted)]) expect(text).not.toContain(TOKEN)
    expect(failedLook(t.lines)).toMatchObject({ http: 401, code: null })
  })

  it('logs the network code of a look that never reached GitHub, never its address (#1494)', async () => {
    const t = setup()
    const cause = Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })
    t.s.down = new TypeError('fetch failed', { cause })
    await t.poll()
    expect(failedLook(t.lines)).toMatchObject({ http: 0, code: 'ECONNRESET' })
    for (const text of t.lines) {
      expect(text).not.toContain(API)
      expect(text).not.toContain(TOKEN)
    }
  })

  it('keeps the last view when the hourly limit is spent, and announces no runners gone', async () => {
    const t = setup()
    await t.poll()
    const before = await t.call('github.status')
    // The rest answers 304; only the runners' ask meets the spent limit (a 403, as GitHub sends).
    t.s.left = 0
    t.s.runners[ALPHA] = 403
    expect(t.named(await t.poll(later(1)))).toEqual([])
    const after = await t.call('github.status')
    expect(after.error).toBe("GitHub's hourly limit is spent.")
    expect(after.repos).toEqual(before.repos)
    expect(after.totals).toEqual(before.totals)
  })

  it('without a token: needs setup, and the poll leaves GitHub alone', async () => {
    const t = setup(scenario(), { token: false })
    await t.poll()
    expect(t.gh.calls).toEqual([])
    expect(await t.plugin.status?.(t.make().ctx)).toEqual({
      state: 'needs-setup',
      step: SETUP_STEP,
    })
    const asks = { code: 'not_set_up', message: SETUP_STEP }
    await expect(t.call('github.status')).rejects.toMatchObject(asks)
    await expect(t.call('github.refresh')).rejects.toMatchObject(asks)
    await expect(t.call('github.setSettings', { repos: [BETA] })).rejects.toMatchObject(asks)
  })

  it('looks only every five minutes while fewer than 300 calls are left', async () => {
    const s = scenario()
    s.left = 250
    const t = setup(s)
    await t.poll()
    const first = t.gh.calls.length
    await t.poll(later(1))
    expect(t.gh.calls.length).toBe(first)
    await t.poll(later(5))
    expect(t.gh.calls.length).toBeGreaterThan(first)
  })

  it('watches the chosen repositories once set', async () => {
    const t = setup()
    const snap = await t.call('github.setSettings', { repos: [BETA, BETA.toUpperCase()] })
    expect(snap.settings.repos).toEqual([BETA])
    expect(snap.repos.map((r) => r.name)).toEqual([BETA])
    expect(t.gh.calls.some((c) => c.path.startsWith('/user/repos'))).toBe(false)
  })
})

describe('the rail line', () => {
  const totals = {
    open: 2,
    failing: 0,
    merged: 0,
    runnersOnline: 6,
    runnersTotal: 6,
    runnersBusy: 1,
  }
  it('never names the runners, and never reads red for one offline', () => {
    expect(pullsLine(totals)).toEqual({ value: '2', state: 'pull requests open', tone: 'good' })
    expect(pullsLine({ ...totals, runnersOnline: 4 })).toEqual(pullsLine(totals))
    expect(pullsLine({ ...totals, open: 0, runnersOnline: 0 })).toEqual({
      value: '0',
      state: 'pull requests open',
      tone: 'neutral',
    })
  })

  it('keeps the word for its count when something is failing (#1280)', () => {
    expect(pullsLine({ ...totals, open: 4, failing: 2, runnersOnline: 5 })).toEqual({
      value: '4',
      state: '4 open · 2 failing',
      tone: 'bad',
    })
  })
})

describe('summaryOf', () => {
  it('takes the first plain line', () => {
    expect(summaryOf('# Title\n\n> **Note:** `code` here\n')).toBe('Note: code here')
    expect(summaryOf('```\nnot this\n```\n\n---\nThis one.')).toBe('This one.')
    expect(summaryOf('x'.repeat(300))).toHaveLength(240)
    expect(summaryOf(null)).toBe('')
  })
})
