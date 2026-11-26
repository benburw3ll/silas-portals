// Nudge stats (#146): a synthetic month of tracked runs gives the expected counts and medians, by
// weekday and hour, from GET /v1/nudges/stats (admins only: a portal's token, even one that may
// glance at the nudges, gets 403), `cli nudges stats` and Silas's `assistant.nudgeStats`; and
// core's daily line, kept out of AI context. Synthetic portals and days only.
import { defineManifest, definePlugin, SDK_API_VERSION, type ActionContext } from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { AssistantActions } from '../src/assistant/actions.ts'
import type { AssistantStore } from '../src/assistant/store.ts'
import { startCore } from '../src/core.ts'
import { DailySummary } from '../src/daily/summary.ts'
import { NudgeStatsReader, median } from '../src/nudges/stats.ts'
import { withDatabase } from '../src/ops/database.ts'
import { formatNudgeStat, nudgeStatsCommand } from '../src/ops/nudges.ts'
import { MONTH, MONTH_SLICES, MONTH_STATS, writeMonth } from './fixtures/nudge-month.ts'
import { examplePlugin, silentLogger, tempHome, testApp, testConfig } from './helpers.ts'

const END = new Date(`${MONTH.to}T12:00:00.000Z`)

/** A portal that listens to the nudge events, so GET /v1/nudges gives it the glance. */
const scorer = definePlugin({
  manifest: defineManifest({
    id: 'zorbscore',
    name: 'Zorbscore',
    version: '0.1.0',
    description: 'A test portal that keeps a score.',
    apiVersion: SDK_API_VERSION,
    listens: ['core.nudgeStarted'],
  }),
})

describe('GET /v1/nudges/stats', () => {
  it('gives an admin the month’s counts and medians, by weekday and hour', async () => {
    const now = () => new Date(`${MONTH.to}T12:00:00.000Z`)
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true, now })
    await writeMonth(t.db)
    const get = async (query = '') =>
      (await t.call('GET', `/v1/nudges/stats${query}`, { token: t.admin })).json()
    const body = (await get(`?from=${MONTH.from}&to=${MONTH.to}`)) as {
      nudges: { byWeekday: Record<string, unknown>; byHour: Record<string, unknown> }[]
    }
    expect(body).toMatchObject({ ...MONTH, nudges: MONTH_STATS })
    expect(body.nudges[0]?.byWeekday.Tue).toEqual(MONTH_SLICES.tuesday)
    expect(body.nudges[0]?.byHour['07']).toEqual(MONTH_SLICES.seven)
    // By default, the last 30 days to today: the same month; the card asks for 14.
    expect(await get()).toEqual(body)
    expect(await get('?days=14')).toMatchObject({ from: '2030-01-17', to: MONTH.to })
    const one = (await get(`?from=${MONTH.from}&to=${MONTH.from}`)) as typeof body
    expect(one.nudges.map((n) => n.byWeekday)).toEqual([
      { Tue: { acted: 1, snoozed: 0, dismissed: 0, ignored: 0, dodged: 0 } },
      { Tue: { acted: 1, snoozed: 0, dismissed: 0, ignored: 0, dodged: 0 } },
    ])
  })

  it('refuses a portal’s token, even one that glances at the nudges, and a bad range', async () => {
    const t = await testApp({ plugins: [examplePlugin, scorer], nudges: true })
    await writeMonth(t.db)
    const glance = (await t.tokens.create('widget:zorbscore', ['plugin:zorbscore'])).token
    expect((await t.call('GET', '/v1/nudges', { token: glance })).status).toBe(200)
    const refused = await t.call('GET', '/v1/nudges/stats', { token: glance })
    expect(refused.status).toBe(403)
    expect(JSON.stringify(await refused.json())).not.toMatch(/zorbtrack|acted/)
    for (const query of [
      '?from=2030-02-01&to=2030-01-01',
      '?from=2029-01-01&to=2030-03-01',
      '?to=x',
      '?days=401',
      '?days=0',
    ]) {
      const res = await t.call('GET', `/v1/nudges/stats${query}`, { token: t.admin })
      expect(res.status).toBe(400)
    }
  })

  it('takes the middle value, or the mean of the two middle ones', () => {
    expect([median([]), median([5]), median([9, 1, 5]), median([4, 1, 2, 3])]).toEqual([
      null,
      5,
      5,
      3,
    ])
  })
})

describe('cli nudges stats and assistant.nudgeStats', () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  it('cli nudges stats gives the month’s counts and medians, and refuses a bad flag', async () => {
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home, { devPlugins: true })
    const core = await startCore(config, { stdout: false, plugins: [examplePlugin] })
    await core.stop('test')
    await withDatabase(config, writeMonth)
    const stats = await nudgeStatsCommand(config, ['--from', MONTH.from, '--to', MONTH.to])
    expect(stats).toMatchObject({ ...MONTH, nudges: MONTH_STATS })
    // By default the last 30 days to today: the same month.
    expect(await nudgeStatsCommand(config, [], END)).toEqual(stats)
    expect(stats.nudges.flatMap(formatNudgeStat)).toEqual([
      'zorbtrack.stretch  30 runs, 25 sent: 10 acted, 5 snoozed, 5 dismissed, 5 ignored, 5 dodged',
      '  time to act: median 14 min',
      'zorbtrack.tidy  12 runs, 10 sent: 10 acted; held 1 quiet, 1 budget',
      '  time to act: median 5 min; locked 10 times, 92 min in all, median 9 min',
    ])
    await expect(nudgeStatsCommand(config, ['--days', '3'])).rejects.toThrow(/Usage/)
    await expect(nudgeStatsCommand(config, ['--from', '2030-02-01'], END)).rejects.toThrow(
      /from first/,
    )
  })

  it('assistant.nudgeStats answers the same counts, for one nudge or all, over 1 to 400 days', async () => {
    const t = await testApp({ now: () => END })
    await writeMonth(t.db)
    const reader = new NudgeStatsReader({ db: t.db, timeZone: () => 'UTC', now: () => END })
    const tool = new AssistantActions({
      store: {} as AssistantStore,
      assistant: () => {
        throw new Error('not used')
      },
      proposals: { propose: () => Promise.reject(new Error('not used')) },
      nudgeStats: reader,
    }).action('assistant.nudgeStats')
    if (tool === undefined) throw new Error('no tool')
    const run = async (input: unknown) =>
      tool.contract.output.parse(
        await tool.run(tool.contract.input.parse(input), {} as ActionContext),
      )
    expect(await run({ days: 30 })).toMatchObject({ ...MONTH, nudges: MONTH_STATS })
    // 30 days by default, today included.
    expect(await run({ nudge: 'zorbtrack.tidy' })).toMatchObject({
      ...MONTH,
      nudges: [MONTH_STATS[1]],
    })
    for (const days of [0, 401, 1.5])
      expect(tool.contract.input.safeParse({ days }).success).toBe(false)
    expect(tool.contract.mutates).toBe(false)
  })
})

describe('core’s daily line', () => {
  it('sums a day’s tracked runs, kept out of AI context', async () => {
    const t = await testApp({ now: () => END })
    await writeMonth(t.db)
    const daily = new DailySummary({
      db: t.db,
      host: t.host,
      log: silentLogger(),
      timeZone: () => 'UTC',
      now: () => END,
    })
    // Day 10: the stretch was ignored, the tidy held back (an old row: quiet hours, ADR-0066).
    const row = await daily.build('2030-01-11')
    expect(row.lines.nudges).toEqual({ line: '1 sent, 1 ignored, 1 held', class: 'health' })
    expect((await daily.build('2030-01-01')).lines.nudges?.line).toBe('2 sent, 2 acted')
    const turn = await daily.forTurn(['nudges'], '2030-01-12')
    expect([turn.past.has('nudges'), turn.today.has('nudges')]).toEqual([false, false])
    expect(daily.names().get('nudges')).toBe('Nudges')
  })
})
