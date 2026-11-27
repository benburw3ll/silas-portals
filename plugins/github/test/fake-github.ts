// A fake GitHub for the portal's tests (no network): the token's account and scopes, one
// repository's pull requests, with ETags, 304s and the hourly limit as GitHub sends them.
// Synthetic data only: made-up accounts, repositories and titles.
import type { ActionImpl, AiRequest, StartedBy } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { createHash } from 'node:crypto'
import { API, type Fetch } from '../server/api.ts'
import { githubPlugin } from '../server/index.ts'

export const NOW = new Date('2026-03-10T15:00:00.000Z')
export const later = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000)
// Assembled at runtime so no token-shaped literal sits in the repo.
export const TOKEN = ['fake', 'github', 'token', 'value'].join('-')
export const LOGIN = 'example-account'
export const ALPHA = `${LOGIN}/alpha`

/** What the fake GitHub holds; tests change it between calls. */
export function world() {
  return {
    /** `X-OAuth-Scopes` on `GET /user`: a classic token's list, or null for a fine-grained one. */
    scopes: 'repo, project' as string | null,
    left: 4000,
    repos: [{ full_name: ALPHA, pushed_at: '2026-03-10T14:00:00Z', archived: false }],
    pulls: {
      [ALPHA]: [
        {
          number: 7,
          title: 'A made-up change',
          body: null,
          draft: false,
          user: { login: 'example-dev' },
          head: { ref: 'branch-7', sha: 'a7' },
          created_at: '2026-03-10T10:00:00Z',
          updated_at: '2026-03-10T11:00:00Z',
          merged_at: null,
        },
      ],
    } as Record<string, unknown[]>,
  }
}
export type World = ReturnType<typeof world>

export interface Call {
  method: string
  path: string
  status: number
  headers: Headers
  body: unknown
  /** How the call treats a redirect ("follow" unless it says). */
  redirect: string
}

function baseRoute(path: string, w: World): unknown {
  if (path === '/user') return { login: LOGIN, id: 1 }
  if (path.startsWith('/user/repos?')) return w.repos
  const m = /^\/repos\/([^/]+\/[^/]+)\/(.*)$/.exec(path)
  const repo = m?.[1] ?? ''
  const rest = m?.[2] ?? ''
  if (rest.startsWith('pulls?state=open')) return w.pulls[repo] ?? 404
  if (rest.startsWith('pulls?state=closed')) return w.pulls[repo] === undefined ? 404 : []
  if (/^commits\/[^/]+\/check-runs/.test(rest)) return { total_count: 0, check_runs: [] }
  if (rest.startsWith('actions/runners')) return 404
  return 404
}

/**
 * Plays GitHub from a world. `route` answers the GETs the base doesn't; `write` answers the
 * rest (PATCH, POST) and may change the world.
 */
export function fakeGitHub<W extends World>(
  w: W,
  more: {
    route?: (path: string, w: W) => unknown
    write?: (method: string, path: string, body: unknown, w: W) => unknown
    link?: (path: string, w: W) => string | null
  } = {},
) {
  const calls: Call[] = []
  const respond = (input: Parameters<Fetch>[0], init: Parameters<Fetch>[1]): Response => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const path = url.slice(API.length)
    const method = init?.method ?? 'GET'
    const headers = new Headers(init?.headers)
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null
    const answer = (res: Response) => {
      calls.push({
        method,
        path,
        status: res.status,
        headers,
        body,
        redirect: init?.redirect ?? 'follow',
      })
      return res
    }
    const limit = () => ({ 'x-ratelimit-remaining': String(w.left) })
    if (method !== 'GET') {
      const out = more.write?.(method, path, body, w) ?? 404
      if (typeof out === 'number')
        return answer(Response.json({}, { status: out, headers: limit() }))
      return answer(Response.json(out, { headers: limit() }))
    }
    const found = more.route?.(path, w) ?? baseRoute(path, w)
    if (typeof found === 'number')
      return answer(Response.json({}, { status: found, headers: limit() }))
    const link = more.link?.(path, w) ?? null
    const etag = `"${createHash('sha1')
      .update(JSON.stringify([found, link]))
      .digest('hex')}"`
    if (headers.get('if-none-match') === etag) {
      return answer(new Response(null, { status: 304, headers: { etag, ...limit() } }))
    }
    w.left -= 1
    const sent = new Headers({ etag, ...limit() })
    if (path === '/user' && w.scopes !== null) sent.set('x-oauth-scopes', w.scopes)
    if (link !== null) sent.set('link', link)
    return answer(Response.json(found, { headers: sent }))
  }
  const http: Fetch = (input, init) => Promise.resolve(respond(input, init))
  return { http, calls }
}

/** The fake ctx.ai: what askJson answers, or throws as core's AI service refuses a call. */
export interface FakeAi {
  json?: (request: AiRequest) => unknown
}

/** The plugin on a fake GitHub with a test database, and ways to call it. */
export function harness<W extends World>(
  gh: { http: Fetch; calls: Call[] },
  w: W,
  ai: FakeAi = {},
) {
  const plugin = githubPlugin({ fetch: gh.http })
  const db = testDb(plugin.migrations)
  const secrets = new Map<string, string>([['token', TOKEN]])
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  /** Every AI call any of its contexts made, in order. */
  const asked: AiRequest[] = []
  const make = (opts: { now?: Date; startedBy?: StartedBy } = {}) =>
    fakeContext({
      now: opts.now ?? NOW,
      db,
      secrets,
      startedBy: opts.startedBy ?? 'owner',
      log: { debug: log, info: log, warn: log, error: log },
      reply: (request) => {
        asked.push(request)
        return {}
      },
      json: (request) => {
        asked.push(request)
        if (ai.json === undefined) throw new Error('fake GitHub harness: no AI call expected')
        return ai.json(request)
      },
    })
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  /** Calls an action as `startedBy` (the owner's press unless said), answering its output. */
  const call = async (
    name: string,
    input: object = {},
    opts: { now?: Date; startedBy?: StartedBy } = {},
  ): Promise<unknown> => {
    const a = action(name)
    const out = await a.run(a.contract.input.parse(input), make(opts).ctx)
    return a.contract.output.parse(out)
  }
  /** Runs a job at `now`; answers what it emitted. */
  const job = async (name: string, now = NOW) => {
    const found = plugin.jobs.find((j) => j.name === name)
    if (found === undefined) throw new Error(name)
    const fake = make({ now })
    await found.run(fake.job)
    return fake.emitted
  }
  return { w, gh, plugin, db, secrets, lines, asked, make, action, call, job }
}
