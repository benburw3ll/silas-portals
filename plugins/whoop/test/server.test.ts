// The WHOOP plugin on the server. The golden tests run the same synthetic WHOOP API answers that
// v0.1's own PowerShell once turned into test/golden/*.expected.json, and expect the same
// snapshot and the same requests. The rest covers the token: refreshing, a 401, a refused grant,
// and signing in again. Synthetic data only.
import type { ActionImpl } from '@silas/sdk'
import { fakeContext, type FakeContextOptions, type FakeTimeline } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { Dashboard, Snapshot, type Data } from '../contract.ts'
import { manifest } from '../manifest.ts'
import { API, TOKEN_URL, type Fetch } from '../server/api.ts'
import { daysOf } from '../server/days.ts'
import { CONNECT_STEP, whoopPlugin } from '../server/index.ts'
import { days, snapshots } from '../server/schema.ts'
import { bedtimeOf, history, nightsOf, recentCycles, roundHalfEven } from '../server/snapshot.ts'
import { normalized } from './golden/normalized.ts'

const NOW = new Date('2026-03-10T15:00:00.000Z')
const golden = (file: string) =>
  JSON.parse(readFileSync(new URL(`./golden/${file}`, import.meta.url), 'utf8')) as unknown

// Assembled at runtime so no token-shaped literal sits in the repo.
const fake = (what: string) => ['fake', what, 'value'].join('-')

const farTokens = () =>
  JSON.stringify({
    access_token: fake('access'),
    refresh_token: fake('refresh'),
    expires_at: '2026-03-10T16:00:00.000Z',
    scope: 'offline',
    saved_at: '2026-03-10T14:00:00.000Z',
  })
const CLIENT = JSON.stringify({ client_id: 'test-client', client_secret: fake('client') })

interface ApiScenario {
  latestRecovery: unknown
  latestCycle: unknown
  sleeps: unknown
  cyclePages: unknown[]
  recoveryPages: unknown[]
}

interface Call {
  url: string
  method: string
  auth: string | null
  body: string | null
}

/** Plays WHOOP: the API from a scenario, and the token endpoint. */
function fakeWhoop(
  api: ApiScenario,
  opts: {
    token?: (form: URLSearchParams) => Response
    /** Answers instead of the scenario while it returns a response. */
    before?: (path: string, auth: string | null) => Response | null
  } = {},
) {
  const calls: Call[] = []
  const http: Fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const headers = new Headers(init?.headers)
    const body = typeof init?.body === 'string' ? init.body : null
    calls.push({ url, method: init?.method ?? 'GET', auth: headers.get('authorization'), body })
    if (url === TOKEN_URL) {
      const reply = opts.token?.(new URLSearchParams(body ?? ''))
      return Promise.resolve(reply ?? new Response('{}', { status: 500 }))
    }
    const path = url.slice(API.length)
    const early = opts.before?.(path, headers.get('authorization'))
    if (early !== null && early !== undefined) return Promise.resolve(early)
    const pageNo = /nextToken=([^&]+)/.exec(path)?.[1]
    const index =
      pageNo === undefined ? 0 : Number(decodeURIComponent(pageNo).replace(/\D/g, '')) - 1
    const body2 = path.startsWith('/v2/recovery?limit=1')
      ? api.latestRecovery
      : path.startsWith('/v2/cycle?limit=1')
        ? api.latestCycle
        : path.startsWith('/v2/activity/sleep?limit=5')
          ? api.sleeps
          : path.startsWith('/v2/cycle?start=')
            ? api.cyclePages[index]
            : path.startsWith('/v2/recovery?start=')
              ? api.recoveryPages[index]
              : undefined
    if (body2 === undefined) return Promise.resolve(new Response('{}', { status: 404 }))
    return Promise.resolve(Response.json(body2))
  }
  const apiPaths = () =>
    calls
      .filter((c) => c.url.startsWith(API))
      .map((c) => c.url.slice(API.length).replace(/start=[^&]+/, 'start=<start>'))
  return { http, calls, apiPaths }
}

const tokenReply = (extra: Record<string, unknown> = {}) =>
  Response.json({
    access_token: fake('access2'),
    refresh_token: fake('refresh2'),
    expires_in: 3600,
    scope: 'offline',
    token_type: 'bearer',
    ...extra,
  })

function setup(
  http: Fetch,
  opts: { seed?: Record<string, string> } & Pick<FakeContextOptions, 'loopback'> = {},
) {
  const plugin = whoopPlugin({ fetch: http })
  const db = testDb(plugin.migrations)
  const secrets = new Map(Object.entries(opts.seed ?? { tokens: farTokens(), client: CLIENT }))
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  // One timeline for every context, as core keeps one per home (#105).
  let timeline: FakeTimeline | undefined
  const make = (now = NOW) => {
    const c = fakeContext({
      now,
      db,
      secrets,
      manifest,
      log: { debug: log, info: log, warn: log, error: log },
      ...(timeline === undefined ? {} : { timeline }),
      ...(opts.loopback === undefined ? {} : { loopback: opts.loopback }),
    })
    timeline ??= c.timeline
    return c
  }
  const action = (name: string): ActionImpl => {
    const found = plugin.actions.find((a) => a.contract.name === name)
    if (found === undefined) throw new Error(name)
    return found
  }
  const call = async (name: string, now?: Date, input: object = {}) => {
    const a = action(name)
    return a.contract.output.parse(await a.run(a.contract.input.parse(input), make(now).ctx))
  }
  const job = async (name: string) => {
    const j = plugin.jobs.find((x) => x.name === name)
    if (j === undefined) throw new Error(name)
    const c = make()
    await j.run(c.job)
    return c
  }
  return { plugin, secrets, lines, make, call, job }
}

/** A snapshot as the assistant reads it, without the fetch time. */
const withoutTime = (s: unknown) => {
  const rest = { ...(s as Record<string, unknown>) }
  delete rest.updated_at
  return rest
}

/**
 * A snapshot without what v0.1 never had: its history days' `day` (#1296), its sleep's
 * `cycle_id` and its average bedtime.
 */
const withoutDay = (s: Record<string, unknown>) => {
  const out = { ...s }
  delete out.bedtime
  if (s.sleep !== null && typeof s.sleep === 'object') {
    const sleep = { ...(s.sleep as Record<string, unknown>) }
    delete sleep.cycle_id
    out.sleep = sleep
  }
  if (Array.isArray(s.history)) {
    out.history = (s.history as Record<string, unknown>[]).map((h) => {
      const rest = { ...h }
      delete rest.day
      return rest
    })
  }
  return out
}

describe('roundHalfEven, as PowerShell 5.1 rounds', () => {
  it.each([
    [12.25, 1, 12.2],
    [10.75, 1, 10.8],
    [15.05, 1, 15],
    [0.05, 1, 0],
    [7.125, 2, 7.12],
    [55.55, 1, 55.6],
    [-2.5, 0, -2],
    [3.14159, 2, 3.14],
  ])('%d to %d places is %d', (value, digits, expected) => {
    expect(roundHalfEven(value, digits)).toBe(expected)
  })
})

describe('golden: the same snapshot as v0.1 from the same WHOOP answers', () => {
  it.each(['typical', 'empty', 'pending'])('%s', async (name) => {
    const whoop = fakeWhoop(golden(`${name}.api.json`) as ApiScenario)
    const { job, call } = setup(whoop.http)
    await job('whoop.fetch')
    const out = (await call('whoop.data')) as Record<string, unknown>

    const expected = normalized(golden(`${name}.expected.json`))
    expect(withoutTime(withoutDay(out))).toEqual({ ok: true, ...withoutTime(expected) })
    expect(out.updated_at).toBe(NOW.toISOString())
    expect(whoop.apiPaths()).toEqual(golden(`${name}.requests.json`))
    // No refresh: the token had an hour left.
    expect(whoop.calls.filter((c) => c.url === TOKEN_URL)).toEqual([])
    expect(whoop.calls.every((c) => c.auth === `Bearer ${fake('access')}`)).toBe(true)
  })
})

describe('the average bedtime', () => {
  const night = (start: string, timezone_offset = '-03:00') => ({ start, timezone_offset })
  const average = (cycles: ReturnType<typeof night>[]) => bedtimeOf(nightsOf(cycles))

  it('averages the local time each night began, across midnight', () => {
    // 23:30, 00:30 and 00:15, local: two of the three after midnight.
    const nights = [
      night('2026-03-08T02:30:00.000Z'),
      night('2026-03-09T03:30:00.000Z'),
      night('2026-03-10T03:15:00.000Z'),
    ]
    expect(average(nights)).toEqual({ average: '00:05', nights: 3 })
    // Each on its own night's clock: 23:30 at home and 23:30 five and a half hours east.
    expect(
      average([night('2026-03-08T02:30:00.000Z'), night('2026-03-08T18:00:00.000Z', '+05:30')]),
    ).toEqual({ average: '23:30', nights: 2 })
    expect(average([])).toEqual({ average: null, nights: 0 })
  })

  it('counts two nights begun on one date, one night a day, and only the last seven', () => {
    // 00:30 and 23:30 on the 9th, local: the 9th's night and the 10th's.
    const same = [night('2026-03-09T03:30:00.000Z'), night('2026-03-10T02:30:00.000Z')]
    expect(average(same)).toEqual({ average: '00:00', nights: 2 })
    // A nap at 14:00 on the 9th read as a cycle: the night after it is the one that counts.
    expect(average([night('2026-03-09T17:00:00.000Z'), ...same])).toEqual({
      average: '00:00',
      nights: 2,
    })
    // Nine nights, newest first as WHOOP sends them: 23:00 for seven, 21:00 for the two before.
    const nine = Array.from({ length: 9 }, (_, i) =>
      night(`2026-03-${String(10 - i).padStart(2, '0')}T${i < 7 ? '02' : '00'}:00:00.000Z`),
    )
    expect(average(nine)).toEqual({ average: '23:00', nights: 7 })
  })

  it('reaches whoop.data from the cycles the history already reads, with no other request', async () => {
    const whoop = fakeWhoop(golden('typical.api.json') as ApiScenario)
    const { job, call } = setup(whoop.http)
    await job('whoop.fetch')
    const out = (await call('whoop.data')) as { bedtime?: unknown }
    // Six nights of the last seven days: 22:40, 23:10, 22:30, 09:00, 02:45 and 23:00.
    expect(out.bedtime).toEqual({ average: '01:11', nights: 6 })
    expect(whoop.apiPaths()).toEqual(golden('typical.requests.json'))
  })
})

describe('the bedtimes kept', () => {
  const typical = () => golden('typical.api.json') as ApiScenario
  const MIN = 60_000
  const kept = async (s: ReturnType<typeof setup>) =>
    new Map(
      (await s.make().ctx.db.select({ date: days.date, ms: days.bedtimeMs }).from(days)).map(
        (r) => [r.date, r.ms === null ? null : r.ms / MIN],
      ),
    )

  it('keeps each fetch’s nights for good, with WHOOP’s newest word for a night read again', async () => {
    const s = setup(fakeWhoop(typical()).http)
    await s
      .make()
      .ctx.db.insert(days)
      .values([
        { date: '2026-02-01', bedtimeMs: 800 * MIN, updatedAt: NOW.toISOString() },
        { date: '2026-03-10', bedtimeMs: 700 * MIN, updatedAt: NOW.toISOString() },
      ])
    await s.job('whoop.fetch')
    const all = await kept(s)
    // A night long out of the fetch's 9 days stays; the 10th's began at 22:40, 640 past noon.
    expect(all.get('2026-02-01')).toBe(800)
    expect(all.get('2026-03-10')).toBe(640)
    // A day kept for its bedtime alone is no day of scores.
    const range = { from: '2026-02-01', to: '2026-02-28' }
    expect(await s.call('whoop.days', NOW, range)).toEqual({ days: [] })
  })

  it('reads the past year once, filling only the nights it has none for', async () => {
    const cycle = (start: string) => ({ start, timezone_offset: '-03:00' })
    const past = {
      records: [cycle('2025-12-02T03:30:00.000Z'), cycle('2026-03-10T05:00:00.000Z')],
      next_token: null,
    }
    const asked: string[] = []
    let down = true
    const whoop = fakeWhoop(typical(), {
      before: (path) => {
        // The year's read starts in 2025; a fetch's own 9 days don't.
        if (!path.startsWith('/v2/cycle?start=2025')) return null
        asked.push(path)
        return down ? new Response('busy', { status: 503 }) : Response.json(past)
      },
    })
    const s = setup(whoop.http)
    // Nothing to do before a fetch has worked.
    await s.job('whoop.pastNights')
    expect(asked).toHaveLength(0)
    await s.job('whoop.fetch')
    await s.job('whoop.pastNights')
    expect(asked).toHaveLength(1)
    expect((await kept(s)).has('2025-12-02')).toBe(false)
    // WHOOP is back: read, and never again, a later fetch between them or not.
    down = false
    const c = await s.job('whoop.pastNights')
    await s.job('whoop.fetch')
    await s.job('whoop.pastNights')
    expect(asked).toHaveLength(2)
    const all = await kept(s)
    expect(all.get('2025-12-02')).toBe(750)
    expect(all.get('2026-03-10')).toBe(640)
    expect(c.timeline.metrics.filter((m) => m.day === '2025-12-02')).toEqual([
      { metric: 'bedtime', subject: '', day: '2025-12-02', value: 750 * MIN, unit: 'ms' },
    ])
    expect(s.lines.join('\n')).not.toContain('750')
  })

  it('tells Silas the weeks, the change and the last nights', async () => {
    const s = setup(fakeWhoop(golden('empty.api.json') as ApiScenario).http)
    expect(await s.call('whoop.bedtimes')).toEqual({
      weeks: [],
      minutesEarlier: null,
      nights: [],
      keptSince: null,
    })
    // Three weeks: 01:30, then 01:30 with two nights only, then 00:45.
    const at = (date: string, minutes: number) => ({
      date,
      bedtimeMs: minutes * MIN,
      updatedAt: NOW.toISOString(),
    })
    const week = (first: number, minutes: number, nights = 7) =>
      Array.from({ length: nights }, (_, i) =>
        at(`2026-02-${String(first + i).padStart(2, '0')}`, minutes),
      )
    await s
      .make()
      .ctx.db.insert(days)
      .values([...week(1, 810), ...week(8, 810, 2), ...week(15, 765)])
    const out = (await s.call('whoop.bedtimes', NOW, { weeks: 4 })) as { nights: unknown[] }
    expect(out).toMatchObject({
      weeks: [
        { from: '2026-02-01', to: '2026-02-07', average: '01:30', nights: 7 },
        { from: '2026-02-08', to: '2026-02-14', average: '01:30', nights: 2 },
        { from: '2026-02-15', to: '2026-02-21', average: '00:45', nights: 7 },
      ],
      // Two nights can't speak for the week before.
      minutesEarlier: null,
      keptSince: '2026-02-01',
    })
    expect(out.nights).toHaveLength(9)
    await s
      .make()
      .ctx.db.insert(days)
      .values(week(10, 840, 1))
    expect(await s.call('whoop.bedtimes')).toMatchObject({ minutesEarlier: 55 })
  })
})

describe('whoop.recoveryScored', () => {
  it('is sent once for a newly scored recovery, with its cycle id and never its score', async () => {
    const { job, secrets } = setup(fakeWhoop(golden('typical.api.json') as ApiScenario).http)
    const scored = (c: { emitted: { topic: string; payload: unknown }[] }) =>
      c.emitted.filter((e) => e.topic === 'whoop.recoveryScored')
    expect(scored(await job('whoop.fetch'))).toEqual([
      {
        topic: 'whoop.recoveryScored',
        payload: { cycleId: '1009', at: '2026-03-10T09:40:00.000Z' },
      },
    ])
    expect(scored(await job('whoop.fetch'))).toEqual([])
    // Signed out and in again: the same cycle isn't announced twice.
    const tokens = secrets.get('tokens') ?? ''
    secrets.delete('tokens')
    expect(scored(await job('whoop.fetch'))).toEqual([])
    secrets.set('tokens', tokens)
    expect(scored(await job('whoop.fetch'))).toEqual([])
  })
})

describe('whoop.days', () => {
  const range = { from: '2026-03-01', to: '2026-03-10' }
  const read = async (s: ReturnType<typeof setup>) => {
    const a = s.plugin.actions.find((x) => x.contract.name === 'whoop.days')
    if (a === undefined) throw new Error('whoop.days')
    return a.contract.output.parse(await a.run(a.contract.input.parse(range), s.make().ctx))
  }
  const at = '2026-03-02T00:00:00.000Z'
  const blank = { recovery: null, strain: null, sleepHours: null, sleepPct: null }

  it('keeps each stored snapshot’s days, the night’s sleep on its recovery’s day, never a number lost to a null', async () => {
    const s = setup(fakeWhoop(golden('typical.api.json') as ApiScenario).http)
    // Kept from earlier snapshots: a day past the 7, a recovery the 6th now lacks, a strain the
    // 10th has none of yet.
    await s
      .make()
      .ctx.db.insert(days)
      .values([
        {
          date: '2026-03-01',
          recovery: 70,
          strain: 8,
          sleepHours: 6.5,
          sleepPct: 75,
          updatedAt: at,
        },
        { date: '2026-03-06', ...blank, recovery: 50, updatedAt: at },
        { date: '2026-03-10', ...blank, strain: 8.1, updatedAt: at },
      ])
    await s.job('whoop.fetch')
    // Each cycle on the day woken into from its night. Most began before midnight (22:30 to
    // 23:10), so their numbers land on the morning after the date they started; 1005 began at
    // 02:45 (+05:30) on the 6th and stays on the 6th. The latest recovery's cycle (1009, begun at
    // 22:40 on the 9th) is the 10th's, so last night's sleep is the 10th's too.
    expect(await read(s)).toEqual({
      days: [
        { date: '2026-03-01', recovery: 70, strain: 8, sleepHours: 6.5, sleepPct: 75 },
        { date: '2026-03-04', ...blank, recovery: 66, strain: 9.4 },
        { date: '2026-03-06', ...blank, recovery: 50, strain: 15 },
        { date: '2026-03-08', ...blank, recovery: 33, strain: 10.8 },
        { date: '2026-03-09', ...blank, recovery: 34, strain: 12.2 },
        { date: '2026-03-10', recovery: 67, strain: 8.1, sleepHours: 7.12, sleepPct: 88 },
      ],
    })
  })

  it('dates a cycle begun at 22:40 or at 00:30 by the morning after, and a day with no cycle not at all', async () => {
    const cycle = (id: number, start: string) => ({
      id,
      start,
      timezone_offset: '-03:00',
      score: { strain: 9 },
    })
    const get = (path: string) =>
      Promise.resolve(
        path.startsWith('/v2/cycle')
          ? {
              records: [
                // 22:40 on the 9th, local.
                cycle(1, '2026-03-10T01:40:00.000Z'),
                // 00:30 on the 11th, local.
                cycle(2, '2026-03-11T03:30:00.000Z'),
              ],
              next_token: null,
            }
          : { records: [], next_token: null },
      )
    const week = await history(get, NOW, await recentCycles(get, NOW))
    expect(week.filter((d) => d.cycle_id !== null).map((d) => [d.date, d.day])).toEqual([
      ['2026-03-09', '2026-03-10'],
      ['2026-03-11', '2026-03-11'],
    ])
    expect(week.filter((d) => d.cycle_id === null).every((d) => d.day === undefined)).toBe(true)
  })

  it('puts a sleep only on its own cycle’s day, never on an older recovery’s', () => {
    // Read between WHOOP scoring the 10th's sleep (cycle 1009) and making its recovery: the
    // latest recovery is still the 9th's (cycle 1008).
    const none = { hrv_ms: null, resting_hr: null }
    const data: Data = {
      status: 'ok',
      updated_at: NOW.toISOString(),
      recovery: {
        score: 60,
        ...none,
        spo2: null,
        skin_temp_c: null,
        score_state: 'SCORED',
        cycle_id: 1008,
        created_at: null,
      },
      strain: {
        day_strain: null,
        kilojoule: null,
        avg_hr: null,
        max_hr: null,
        cycle_start: null,
        cycle_end: null,
        score_state: null,
      },
      history: [
        {
          date: '2026-03-08',
          weekday: 'Sun',
          cycle_id: 1008,
          recovery: 60,
          strain: 12,
          ...none,
          day: '2026-03-09',
        },
      ],
      stress: { available: false, score: null, note: '' },
      sleep: {
        performance_pct: 88,
        hours_slept: 7.4,
        efficiency_pct: null,
        respiratory_rate: null,
        start: null,
        end: null,
        score_state: 'SCORED',
        cycle_id: 1009,
      },
    }
    expect(daysOf(data)).toEqual([{ date: '2026-03-09', ...blank, recovery: 60, strain: 12 }])
  })

  it('writes no day from a snapshot stored before the rule, whose days have no `day`', async () => {
    // WHOOP refuses the fetch, so the stored snapshot is kept as the last good data.
    const s = setup(
      fakeWhoop(golden('typical.api.json') as ApiScenario, {
        before: () => new Response('bad', { status: 400 }),
      }).http,
    )
    const old = normalized(golden('typical.expected.json'))
    await s
      .make()
      .ctx.db.insert(snapshots)
      .values({ id: 1, json: JSON.stringify(old), source: 'core', savedAt: at })
    await s.job('whoop.fetch')
    expect(await s.call('whoop.dashboard')).toMatchObject({ snapshot: { status: 'error' } })
    expect(await read(s)).toEqual({ days: [] })
  })

  it('answers "not set up" without a sign-in', async () => {
    const s = setup(fakeWhoop(golden('typical.api.json') as ApiScenario).http, {
      seed: { client: CLIENT },
    })
    await expect(read(s)).rejects.toMatchObject({ code: 'not_set_up', step: CONNECT_STEP })
  })
})

describe('the shared timeline (#105)', () => {
  it('copies the days a fetch changed in the catalog’s units, and a backfill run twice copies every kept day', async () => {
    const s = setup(fakeWhoop(golden('typical.api.json') as ApiScenario).http)
    // A day kept from an earlier snapshot, outside this fetch's 9: the fetch leaves it alone.
    await s.make().ctx.db.insert(days).values({
      date: '2026-02-20',
      recovery: 70,
      strain: 8,
      sleepHours: 6.5,
      sleepPct: 75,
      updatedAt: '2026-02-21T00:00:00.000Z',
    })
    const c = await s.job('whoop.fetch')
    const fetched = c.timeline.metrics
    const scores = fetched.filter((r) => r.metric !== 'bedtime')
    expect([...new Set(scores.map((r) => r.day))]).toEqual([
      '2026-03-04',
      '2026-03-06',
      '2026-03-08',
      '2026-03-09',
      '2026-03-10',
    ])
    const row = (metric: string, day: string, value: number, unit: string) => ({
      metric,
      subject: '',
      day,
      value,
      unit,
    })
    // Every night read has its bedtime, as the time past noon it came at: 22:40 is 10 h 40 min.
    expect(fetched.filter((r) => r.metric === 'bedtime')).toHaveLength(9)
    expect(fetched.filter((r) => r.day === '2026-03-10')).toEqual([
      row('bedtime', '2026-03-10', 38_400_000, 'ms'),
      row('recovery', '2026-03-10', 67, 'percent'),
      row('sleep', '2026-03-10', 25_632_000, 'ms'),
      row('sleep_performance', '2026-03-10', 88, 'percent'),
    ])
    expect(scores.filter((r) => r.day === '2026-03-08')).toEqual([
      row('recovery', '2026-03-08', 33, 'percent'),
      row('strain', '2026-03-08', 10.8, 'score'),
    ])
    expect(c.timeline.events).toEqual([])

    const hook = s.plugin.timeline
    if (hook === null) throw new Error('no timeline hook')
    await hook.backfill(s.make().ctx, {})
    const once = c.timeline.metrics
    await hook.backfill(s.make().ctx, {})
    expect(c.timeline.metrics).toEqual(once)
    expect(once).toEqual([
      row('recovery', '2026-02-20', 70, 'percent'),
      row('sleep', '2026-02-20', 23_400_000, 'ms'),
      row('sleep_performance', '2026-02-20', 75, 'percent'),
      row('strain', '2026-02-20', 8, 'score'),
      ...fetched,
    ])
  })
})

describe('the token', () => {
  const typical = () => golden('typical.api.json') as ApiScenario

  it('is refreshed when it expires within 5 minutes, keeping the old refresh token if none comes', async () => {
    const soon = JSON.stringify({
      ...JSON.parse(farTokens()),
      expires_at: '2026-03-10T15:04:00.000Z',
    })
    let form: URLSearchParams | undefined
    const whoop = fakeWhoop(typical(), {
      token: (f) => {
        form = f
        return tokenReply({ refresh_token: undefined })
      },
    })
    const { job, secrets } = setup(whoop.http, { seed: { tokens: soon, client: CLIENT } })
    await job('whoop.fetch')

    expect(Object.fromEntries(form ?? [])).toEqual({
      grant_type: 'refresh_token',
      refresh_token: fake('refresh'),
      client_id: 'test-client',
      client_secret: fake('client'),
      scope: 'offline',
    })
    const saved = JSON.parse(secrets.get('tokens') ?? '{}') as Record<string, unknown>
    expect(saved).toMatchObject({
      access_token: fake('access2'),
      refresh_token: fake('refresh'),
      expires_at: '2026-03-10T16:00:00.000Z',
    })
    expect(
      whoop.calls
        .filter((c) => c.url.startsWith(API))
        .every((c) => c.auth === `Bearer ${fake('access2')}`),
    ).toBe(true)
  })

  it('is refreshed once after a 401, and the request retried', async () => {
    const whoop = fakeWhoop(typical(), {
      token: () => tokenReply(),
      before: (_path, auth) =>
        auth === `Bearer ${fake('access')}` ? new Response('', { status: 401 }) : null,
    })
    const { job, call, secrets } = setup(whoop.http)
    await job('whoop.fetch')
    expect((await call('whoop.data')) as Record<string, unknown>).toMatchObject({ status: 'ok' })
    expect(whoop.calls.filter((c) => c.url === TOKEN_URL)).toHaveLength(1)
    expect(JSON.parse(secrets.get('tokens') ?? '{}')).toMatchObject({
      refresh_token: fake('refresh2'),
    })
  })

  /** A good fetch, then WHOOP answering `later` (half an hour on, so the snapshot is stale). */
  async function goodThen(later: Fetch) {
    let current = fakeWhoop(typical()).http
    const s = setup((input, init) => current(input, init))
    await s.job('whoop.fetch')
    current = later
    await s.job('whoop.fetch')
    return s
  }
  const LATER = new Date('2026-03-10T15:30:00.000Z')

  it('asks for a new sign-in when WHOOP refuses the grant, keeping the last good data', async () => {
    const refused = fakeWhoop(typical(), {
      token: () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
      before: () => new Response('', { status: 401 }),
    })
    const s = await goodThen(refused.http)
    const dash = Dashboard.parse(await s.call('whoop.dashboard', LATER))
    expect(dash.connected).toBe(false)
    expect(dash.snapshot).toMatchObject({
      status: 'reauth_needed',
      error: 'WHOOP refused the token request (400, invalid_grant)',
      last_good: { status: 'ok' },
    })
  })

  it('keeps the last good data and says why when WHOOP is down', async () => {
    const down = fakeWhoop(typical(), { before: () => new Response('busy', { status: 503 }) })
    const s = await goodThen(down.http)
    const snap = Snapshot.parse(JSON.parse(JSON.stringify(await s.call('whoop.data', LATER))))
    expect(snap).toMatchObject({
      status: 'error',
      error: 'WHOOP answered 503 for /v2/recovery',
      last_good: { status: 'ok' },
    })
    expect(await s.plugin.status?.(s.make(LATER).ctx)).toEqual({
      state: 'failing',
      cause: 'WHOOP answered 503 for /v2/recovery',
    })
  })

  it('reads a 400 on a data request as a failure, not a lost sign-in (#206)', async () => {
    const bad = fakeWhoop(typical(), { before: () => new Response('bad', { status: 400 }) })
    const s = await goodThen(bad.http)
    const dash = Dashboard.parse(await s.call('whoop.dashboard', LATER))
    expect(dash).toMatchObject({ connected: true, snapshot: { status: 'error' } })
    // Silas keeps WHOOP's tool: the last good data, with why the fetch failed.
    expect(await s.plugin.status?.(s.make(LATER).ctx)).toMatchObject({ state: 'failing' })
  })

  it('without tokens, says WHOOP isn’t connected and calls nobody', async () => {
    const whoop = fakeWhoop(typical())
    const { job, call, plugin, make } = setup(whoop.http, { seed: { client: CLIENT } })
    await job('whoop.fetch')
    expect(await call('whoop.dashboard')).toMatchObject({
      connected: false,
      snapshot: { status: 'not_connected' },
    })
    // Silas's tool answers with the one "not set up" error, and the status names the step (#206).
    await expect(call('whoop.data')).rejects.toMatchObject({
      code: 'not_set_up',
      step: CONNECT_STEP,
    })
    expect(await plugin.status?.(make().ctx)).toEqual({
      state: 'needs-setup',
      step: CONNECT_STEP,
    })
    expect(whoop.calls).toEqual([])
  })

  it('never reaches the logs', async () => {
    const whoop = fakeWhoop(typical(), {
      token: () => tokenReply(),
      before: (_p, auth) =>
        auth === `Bearer ${fake('access')}` ? new Response('', { status: 401 }) : null,
    })
    const { job, lines } = setup(whoop.http)
    await job('whoop.fetch')
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toMatch(/fake-(access|refresh|client)/)
  })
})

describe('signing in (whoop.connect)', () => {
  it('opens WHOOP’s page with v0.1’s scopes and port 8767, stores the tokens and fetches', async () => {
    let form: URLSearchParams | undefined
    const whoop = fakeWhoop(golden('typical.api.json') as ApiScenario, {
      token: (f) => {
        form = f
        return tokenReply()
      },
    })
    const s = setup(whoop.http, {
      seed: { client: CLIENT },
      loopback: () => ({ code: 'code-123' }),
    })
    const c = s.make()
    const connectAction = s.plugin.actions.find((a) => a.contract.name === 'whoop.connect')
    expect(await connectAction?.run({}, c.ctx)).toEqual({
      connected: true,
      message: 'WHOOP is connected. You can close this tab: the widget updates shortly.',
    })
    const opened = new URL(c.opened[0] ?? '')
    expect(opened.origin + opened.pathname).toBe('https://api.prod.whoop.com/oauth/oauth2/auth')
    expect(Object.fromEntries(opened.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'test-client',
      redirect_uri: 'http://localhost:8767/callback',
      scope:
        'read:recovery read:cycles read:sleep read:workout read:profile read:body_measurement offline',
      state: 'fake-state',
    })
    expect(Object.fromEntries(form ?? [])).toEqual({
      grant_type: 'authorization_code',
      code: 'code-123',
      redirect_uri: 'http://localhost:8767/callback',
      client_id: 'test-client',
      client_secret: fake('client'),
    })
    expect(JSON.parse(s.secrets.get('tokens') ?? '{}')).toMatchObject({
      access_token: fake('access2'),
      refresh_token: fake('refresh2'),
    })
    expect(await s.call('whoop.dashboard')).toMatchObject({
      connected: true,
      snapshot: { status: 'ok' },
    })
  })

  it('fetches with the new sign-in when a scheduled fetch with the old one is still running', async () => {
    const soon = JSON.stringify({
      ...JSON.parse(farTokens()),
      expires_at: '2026-03-10T15:04:00.000Z',
    })
    const whoop = fakeWhoop(golden('typical.api.json') as ApiScenario, {
      token: () => tokenReply(),
    })
    // The old sign-in's refresh hangs until the new sign-in is stored, then WHOOP refuses it.
    const refresh: { refuse: (() => void) | null } = { refuse: null }
    const http: Fetch = (input, init) => {
      const body = typeof init?.body === 'string' ? init.body : ''
      if (input === TOKEN_URL && body.includes('grant_type=refresh_token')) {
        return new Promise((resolve) => {
          refresh.refuse = () => {
            resolve(Response.json({ error: 'invalid_grant' }, { status: 400 }))
          }
        })
      }
      return whoop.http(input, init)
    }
    const s = setup(http, {
      seed: { tokens: soon, client: CLIENT },
      loopback: () => ({ code: 'code-123' }),
    })
    const scheduled = s.job('whoop.fetch')
    await vi.waitFor(() => {
      expect(refresh.refuse).not.toBeNull()
    })
    const connecting = s.call('whoop.connect')
    await vi.waitFor(() => {
      expect(JSON.parse(s.secrets.get('tokens') ?? '{}')).toMatchObject({
        refresh_token: fake('refresh2'),
      })
    })
    refresh.refuse?.()
    await scheduled
    expect(await connecting).toMatchObject({ connected: true })
    expect(await s.call('whoop.dashboard')).toMatchObject({
      connected: true,
      snapshot: { status: 'ok' },
    })
  })

  it('keeps a sign-in stored while a refresh of the old tokens was out', async () => {
    const soon = JSON.stringify({
      ...JSON.parse(farTokens()),
      expires_at: '2026-03-10T15:04:00.000Z',
    })
    const whoop = fakeWhoop(golden('typical.api.json') as ApiScenario, {
      token: () => tokenReply(),
    })
    // The old tokens' refresh hangs until the sign-in's code is exchanged, then WHOOP renews them.
    const refresh: { answer: (() => void) | null } = { answer: null }
    let exchanged = false
    const http: Fetch = (input, init) => {
      const body = typeof init?.body === 'string' ? init.body : ''
      if (input === TOKEN_URL && body.includes('grant_type=refresh_token')) {
        return new Promise((resolve) => {
          refresh.answer = () => {
            resolve(tokenReply({ access_token: fake('access3'), refresh_token: fake('refresh3') }))
          }
        })
      }
      if (input === TOKEN_URL) exchanged = true
      return whoop.http(input, init)
    }
    const s = setup(http, {
      seed: { tokens: soon, client: CLIENT },
      loopback: () => ({ code: 'code-123' }),
    })
    // ctx.secrets.rotate in turn across contexts, as core's store runs it.
    let queue: Promise<unknown> = Promise.resolve()
    const inTurn = (c: ReturnType<typeof s.make>) => {
      const rotate = c.ctx.secrets.rotate.bind(c.ctx.secrets)
      c.ctx.secrets.rotate = (name, next) => {
        const mine = queue.catch(() => undefined).then(() => rotate(name, next))
        queue = mine
        return mine
      }
      return c
    }
    const fetchJob = s.plugin.jobs.find((j) => j.name === 'whoop.fetch')
    const connectAction = s.plugin.actions.find((a) => a.contract.name === 'whoop.connect')
    const scheduled = fetchJob?.run(inTurn(s.make()).job)
    await vi.waitFor(() => {
      expect(refresh.answer).not.toBeNull()
    })
    const connecting = connectAction?.run({}, inTurn(s.make()).ctx)
    await vi.waitFor(() => {
      expect(exchanged).toBe(true)
    })
    refresh.answer?.()
    await scheduled
    expect(await connecting).toMatchObject({ connected: true })
    expect(JSON.parse(s.secrets.get('tokens') ?? '{}')).toMatchObject({
      access_token: fake('access2'),
      refresh_token: fake('refresh2'),
    })
  })

  it('reports what WHOOP said when the sign-in is refused', async () => {
    const s = setup(fakeWhoop(golden('empty.api.json') as ApiScenario).http, {
      seed: { client: CLIENT },
      loopback: () => ({ error: 'access_denied', error_description: 'The user denied' }),
    })
    expect(await s.call('whoop.connect')).toEqual({
      connected: false,
      message: 'WHOOP said: access_denied (The user denied)',
    })
    expect(s.secrets.has('tokens')).toBe(false)
  })

  it('says so when WHOOP answers the sign-in with something that isn’t JSON', async () => {
    const s = setup(
      fakeWhoop(golden('empty.api.json') as ApiScenario, {
        token: () => new Response('<html>busy</html>', { status: 200 }),
      }).http,
      { seed: { client: CLIENT }, loopback: () => ({ code: 'code-123' }) },
    )
    expect(await s.call('whoop.connect')).toEqual({
      connected: false,
      message: 'WHOOP sent a token reply without an access token',
    })
    expect(s.secrets.has('tokens')).toBe(false)
  })

  it('says not connected when WHOOP answers the sign-in without a refresh token', async () => {
    const s = setup(
      fakeWhoop(golden('empty.api.json') as ApiScenario, {
        token: () => tokenReply({ refresh_token: undefined }),
      }).http,
      { seed: { client: CLIENT }, loopback: () => ({ code: 'code-123' }) },
    )
    expect(await s.call('whoop.connect')).toEqual({
      connected: false,
      message: 'WHOOP sent no refresh token. Try again.',
    })
    expect(s.secrets.has('tokens')).toBe(false)
  })

  it('reads a stored secret it can’t parse as not set up, and never logs it', async () => {
    const whoop = fakeWhoop(golden('empty.api.json') as ApiScenario)
    const corrupt = ['not', 'json', fake('tokens')].join(' ')
    const s = setup(whoop.http, { seed: { tokens: corrupt, client: CLIENT } })
    expect(await s.plugin.status?.(s.make().ctx)).toEqual({
      state: 'needs-setup',
      step: CONNECT_STEP,
    })
    await s.job('whoop.fetch')
    expect(await s.call('whoop.dashboard')).toMatchObject({
      connected: false,
      snapshot: { status: 'not_connected' },
    })
    expect(whoop.calls).toEqual([])
    expect(s.lines.join('\n')).not.toContain(fake('tokens'))
  })

  it('needs the client settings first', async () => {
    const s = setup(fakeWhoop(golden('empty.api.json') as ApiScenario).http, {
      seed: {},
      loopback: () => ({ code: 'x' }),
    })
    await expect(s.call('whoop.connect')).rejects.toMatchObject({ code: 'not_set_up' })
  })
})
