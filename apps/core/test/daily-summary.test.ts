// The daily summary (#108): the nightly job on a fake clock, catch-up after sleep, a failing
// portal left out, and Silas's context and /day reading the rows. Synthetic portals only.
import { defineManifest, defineMaster, definePlugin, type PluginDef } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mealPlugin } from '../../../plugins/meal/server/index.ts'
import { DailySummary } from '../src/daily/summary.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { dailySummary } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { coreJobs } from '../src/jobs/core-jobs.ts'
import { Scheduler } from '../src/jobs/scheduler.ts'
import type { Logger } from '../src/log.ts'
import { Scrubber } from '../src/secrets/scrubber.ts'
import { dayAsked, TelegramDispatch } from '../src/telegram/dispatch.ts'
import { silentLogger, testApp } from './helpers.ts'

const portal = (id: string, line: (day: string) => unknown): PluginDef =>
  definePlugin({
    manifest: defineManifest({
      id,
      name: id.charAt(0).toUpperCase() + id.slice(1),
      version: '0.1.0',
      description: `The ${id} portal for the tests.`,
      apiVersion: 1,
      master: defineMaster({}),
    }),
    knows: { dailyLine: (day) => line(day) as string | null },
  })

async function store(
  plugins: PluginDef[],
  deps: Partial<ConstructorParameters<typeof DailySummary>[0]>,
) {
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const host = { context: () => ({}) as never, registry: { plugins } }
  const daily = new DailySummary({ db, host, log: silentLogger(), timeZone: () => 'UTC', ...deps })
  const rows = async () => await db.orm.select().from(dailySummary).orderBy(dailySummary.day)
  return { db, daily, rows }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the nightly job', () => {
  it("builds yesterday's row once after 00:15 in the owner's zone, and catches up after sleep", async () => {
    // UTC+9, so the owner's midnight is 15:00 UTC the day before.
    const zone = 'Asia/Tokyo'
    let clock = new Date('2030-03-04T03:00:00Z')
    const asked: string[] = []
    let text = 'Two rooms on.'
    const lights = portal('lights', (day: string) => {
      asked.push(day)
      return text
    })
    const { db, daily, rows } = await store([lights], { timeZone: () => zone, now: () => clock })
    const log = silentLogger()
    const scheduler = new Scheduler({
      db,
      log,
      scrubber: new Scrubber(),
      now: () => clock,
      timeZone: () => zone,
    })
    const job = coreJobs({
      db,
      paths: { blobs: 'unused', backups: 'unused' },
      key: Buffer.alloc(32),
      log,
      daily,
    }).find((j) => j.name === 'core.dailySummary')
    expect(job).toMatchObject({ schedule: '15 0,5 * * *', catchUp: true })
    if (job === undefined) return
    await scheduler.add(job)
    const at = async (iso: string) => {
      clock = new Date(iso)
      scheduler.tick()
      await scheduler.idle()
    }

    await at('2030-03-04T15:10:00Z') // 00:10 on the 5th: not yet
    expect(asked).toEqual([])
    await at('2030-03-04T15:16:00Z') // 00:16 on the 5th
    await at('2030-03-04T15:40:00Z') // later that night: nothing more
    expect(asked).toEqual(['2030-03-04'])
    expect(await rows()).toEqual([
      {
        day: '2030-03-04',
        lines: { lights: { line: 'Two rooms on.', class: null } },
        builtAt: '2030-03-04T15:16:00.000Z',
      },
    ])

    // The PC slept through the nights of the 6th and 7th: one catch-up run builds both days. The
    // first run it missed was 05:15 on the 5th, so it builds the 4th again too (#961).
    await at('2030-03-06T23:00:00Z') // 08:00 on the 7th
    expect(asked).toEqual(['2030-03-04', '2030-03-04', '2030-03-05', '2030-03-06'])

    // Rebuilding a day replaces its row; today is never stored.
    text = 'One room on.'
    await daily.build('2030-03-04')
    const all = await rows()
    expect(all.map((r) => r.day)).toEqual(['2030-03-04', '2030-03-05', '2030-03-06'])
    expect(all[0]?.lines).toEqual({ lights: { line: 'One room on.', class: null } })
    await expect(daily.build('2030-03-07')).rejects.toThrow(/isn't over yet/)
  })

  it('leaves out a portal whose line throws or is late, stores the others, logs ids only', async () => {
    const warn = vi.fn()
    const info = vi.fn()
    const log = { warn, info, child: () => log } as unknown as Logger
    const plugins = [
      portal('failing', () => {
        throw new Error('private detail')
      }),
      portal('late', () => new Promise(() => undefined)),
      portal('fine', () => 'All good.'),
    ]
    const { daily, rows } = await store(plugins, {
      log,
      timeoutMs: 50,
      now: () => new Date('2030-03-04T10:00:00Z'),
    })
    await daily.build('2030-03-03')
    expect((await rows()).map((r) => r.lines)).toEqual([
      { fine: { line: 'All good.', class: null } },
    ])
    const warned: unknown[] = warn.mock.calls.map((args: unknown[]) => args[0])
    expect(warned).toEqual([
      { plugin: 'failing', err: 'Error' },
      expect.objectContaining({ plugin: 'late' }),
    ])
    // Three portals, and core's own nudges line (#146), which has nothing that day.
    expect(info.mock.calls[0]?.[0]).toMatchObject({ day: '2030-03-03', lines: 1, of: 4 })
    expect(JSON.stringify([warn.mock.calls, info.mock.calls])).not.toMatch(/private|All good/)
  })

  it("stores Meal's line for a day left open, once Meal's own day has turned (#961)", async () => {
    // The whole app on one fake clock, in the test profile's UTC: Meal's 04:00 turn and core's
    // summary job, as core schedules them. Invented foods only.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-06T18:00:00Z'))
    const t = await testApp({ plugins: [mealPlugin()] })
    const made = await t.host.call('meal.change_plan', {
      changes: [
        { op: 'add_item', text: 'Zorbulon flakes (1 cup)' },
        { op: 'add_item', text: 'Quibble eggs (3)' },
      ],
    })
    expect(made.ok).toBe(true)
    expect((await t.host.call('meal.check', { item: 'Zorbulon flakes' })).ok).toBe(true)
    const job = coreJobs({
      db: t.db,
      paths: { blobs: 'unused', backups: 'unused' },
      key: Buffer.alloc(32),
      log: silentLogger(),
      daily: t.daily,
    }).find((j) => j.name === 'core.dailySummary')
    if (job === undefined) throw new Error('no summary job')
    await t.scheduler.add(job)
    const at = async (iso: string) => {
      vi.setSystemTime(new Date(iso))
      t.scheduler.tick()
      await t.scheduler.idle()
    }
    const meal = async () => (await t.daily.day('2030-03-06'))?.lines.meal

    // 00:16: the row is built while Meal's day is still open (End day wasn't pressed): no line.
    await at('2030-03-07T00:16:00Z')
    expect(await t.daily.day('2030-03-06')).not.toBeNull()
    expect(await meal()).toBeUndefined()
    // 04:02: Meal's own turn logs the day it left open.
    await at('2030-03-07T04:02:00Z')
    expect(await meal()).toBeUndefined()
    // 05:16: the summary job's second run rebuilds the day, Meal's line in it.
    await at('2030-03-07T05:16:00Z')
    expect(await meal()).toMatchObject({ line: '1 of 2 meal items checked off.' })
  })
})

describe('reading the summary', () => {
  it("gives Silas a touched portal's lines, never an untouched one's; /day prints a day with no AI", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-03-04T10:00:00Z'))
    const mealsAsked: string[] = []
    const app = await testApp({
      plugins: [
        portal('lights', (day: string) => `Lights line for ${day}.`),
        portal('meals', (day: string) => {
          mealsAsked.push(day)
          return `Meals line for ${day}.`
        }),
      ],
    })
    await app.daily.backfill(2)
    await app.assistant.ask('hub', 'a', 'how were the lights?', AbortSignal.timeout(10_000))
    const sent = app.fakeAi.requests.at(-1)
    const turn = JSON.stringify(sent?.messages)
    expect(turn).toContain('Lights: Lights line for 2030-03-04.')
    expect(turn).toContain('Sun 2030-03-03: Lights line for 2030-03-03.')
    expect(turn).toContain('Sat 2030-03-02: Lights line for 2030-03-02.')
    expect(turn).not.toMatch(/Meals line/)
    // Only a touched portal is asked for today's line.
    expect(mealsAsked).toEqual(['2030-03-02', '2030-03-03'])
    // The lines change by day, so they stay out of the cached prefix.
    expect(JSON.stringify(sent?.system)).not.toMatch(/line for/)

    const asks = app.fakeAi.requests.length
    const dispatch = new TelegramDispatch({
      client: app.fakeTelegram,
      assistant: app.assistant,
      log: silentLogger(),
      daily: app.daily,
    })
    await dispatch.message(4242, '/day 2030-03-03', AbortSignal.timeout(5_000))
    expect(app.fakeTelegram.sent.at(-1)?.text).toBe(
      '<b>Sun 2030-03-03</b>\n• <b>Lights</b>: Lights line for 2030-03-03.\n• <b>Meals</b>: Meals line for 2030-03-03.',
    )
    expect(app.fakeAi.requests).toHaveLength(asks)
  })

  it("/day puts the desktop's order first, folds the empty lines into a count and reads day words", async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // A Wednesday.
    vi.setSystemTime(new Date('2030-03-06T10:00:00Z'))
    const app = await testApp({
      plugins: [
        portal('lights', () => 'Two rooms on.'),
        portal('meals', () => 'No data yet'),
        portal('plants', () => null),
        portal('steps', () => 'A walk.'),
      ],
    })
    await app.daily.backfill(2)
    const dispatch = new TelegramDispatch({
      client: app.fakeTelegram,
      assistant: app.assistant,
      log: silentLogger(),
      daily: app.daily,
      portalOrder: () => Promise.resolve(['steps', 'lights']),
    })
    const day = async (words: string) => {
      await dispatch.message(4242, `/day ${words}`.trim(), AbortSignal.timeout(5_000))
      const sent = app.fakeTelegram.sent.at(-1)
      const markup = sent?.reply_markup as
        { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
      return { text: sent?.text, buttons: markup?.inline_keyboard?.flat() ?? [] }
    }

    const today = await day('')
    expect(today.text).toBe(
      '<b>Today, Wed 2030-03-06</b>, so far\n• <b>Steps</b>: A walk.\n• <b>Lights</b>: Two rooms on.\n2 portals had nothing.',
    )
    // The day before the day it shows, not before the press: one pressed tomorrow still means it.
    expect(today.buttons).toEqual([{ text: 'Yesterday', callback_data: 'wb:/day 2030-03-05' }])

    const yesterday = await day('yesterday')
    expect(yesterday.text).toMatch(/^<b>Tue 2030-03-05<\/b>\n• <b>Steps<\/b>/)
    expect(yesterday.buttons).toEqual([])
    expect((await day('mon')).text).toMatch(/^<b>Mon 2030-03-04<\/b>/)
    expect((await day('someday')).text).toBe(
      'Usage: /day, /day yesterday, /day mon or /day 2030-03-04',
    )
  })

  it('has the day that just ended for a reader who comes before the nightly job, built once', async () => {
    // 00:05: the job's first run is at 00:15.
    let clock = new Date('2030-03-05T00:05:00Z')
    const asked: string[] = []
    const lights = portal('lights', (day: string) => {
      asked.push(day)
      return `Line for ${day}.`
    })
    const { daily, rows } = await store([lights], { now: () => clock })
    // Two readers at once share the one build.
    const [turn, other] = await Promise.all([
      daily.forTurn(['lights'], '2030-03-05'),
      daily.forTurn(['lights'], '2030-03-05'),
    ])
    expect(turn.past.get('lights')).toEqual([{ day: '2030-03-04', line: 'Line for 2030-03-04.' }])
    expect(other.past).toEqual(turn.past)
    expect(asked.filter((d) => d === '2030-03-04')).toHaveLength(1)
    expect((await daily.day('2030-03-04'))?.lines.lights?.line).toBe('Line for 2030-03-04.')
    expect((await daily.range('2030-03-03', '2030-03-05')).map((r) => r.builtAt !== null)).toEqual([
      false,
      true,
      false,
    ])
    // Looked for once a day: later readers ask no portal again, and only yesterday is ever built.
    clock = new Date('2030-03-05T00:10:00Z')
    await daily.forTurn(['lights'], '2030-03-05')
    expect(asked.filter((d) => d === '2030-03-04')).toHaveLength(1)
    expect((await rows()).map((r) => r.day)).toEqual(['2030-03-04'])
  })

  it('leaves a row the nightly job built as it is, and a turn that touches no portal asks nothing', async () => {
    const clock = new Date('2030-03-05T09:00:00Z')
    const asked: string[] = []
    const lights = portal('lights', (day: string) => {
      asked.push(day)
      return 'On.'
    })
    const { daily } = await store([lights], { now: () => clock })
    await daily.forTurn([], '2030-03-05')
    expect(asked).toEqual([])
    await daily.build('2030-03-04')
    await daily.forTurn(['lights'], '2030-03-05')
    expect(asked).toEqual(['2030-03-04', '2030-03-05'])
  })

  it('reads a weekday as the last one before today, never today itself', () => {
    // 2030-03-06 is a Wednesday.
    expect(dayAsked('wed', '2030-03-06')).toBe('2030-02-27')
    expect(dayAsked('Tuesday', '2030-03-06')).toBe('2030-03-05')
    expect(dayAsked('thu', '2030-03-06')).toBe('2030-02-28')
    expect(dayAsked('today', '2030-03-06')).toBe('2030-03-06')
    expect(dayAsked('2030-01-02', '2030-03-06')).toBe('2030-01-02')
    expect(dayAsked('mo', '2030-03-06')).toBeNull()
  })

  it('lets only admins read /v1/daily, and refuses a range that is no range', async () => {
    const app = await testApp({ plugins: [portal('lights', () => 'On.')] })
    const widget = (await app.tokens.create('widget:lights', ['plugin:lights'])).token
    expect((await app.call('GET', '/v1/daily', { token: widget })).status).toBe(403)
    for (const range of ['from=2030-02-30', 'from=2030-03-05&to=2030-03-04', 'from=2020-01-01']) {
      const res = await app.call('GET', `/v1/daily?${range}`, { token: app.admin })
      expect(res.status, range).toBe(400)
    }
    const res = await app.call('GET', '/v1/daily', { token: app.admin })
    const body = (await res.json()) as { today: string; days: { day: string; live: boolean }[] }
    expect(body.days).toHaveLength(7)
    expect(body.days[0]).toMatchObject({ day: body.today, live: true })
  })
})
