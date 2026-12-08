// The brain fixture's second half (#1149): the six everyday portals' rows, read back through each
// portal's own actions, so a row in the wrong shape fails here and not in a paid eval run. The
// proof of the brain (brain-proof.test.ts) never seeds these.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { entries as habitLog } from '../../../plugins/quit-that/server/schema.ts'
import { tasks } from '../../../plugins/todo/server/schema.ts'
import { entries as weighIns } from '../../../plugins/weight/server/schema.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { dayKey } from '../src/time.ts'
import {
  AMAZON_ORDERS,
  CHECKIN,
  DAYS,
  DEALS,
  EVERYDAY_PORTALS,
  LIGHT_RULE,
  lightRulePatch,
  NOW,
  OUTSIDE_TEXT,
  PEOPLE,
  type SeedClock,
  seedBrainHome,
  seedEverydayPortals,
  TODAY,
  TODO_SHOPPING,
  TODO_TASKS,
  TOUCHED,
} from './fixtures/brain-home.ts'
import { testApp } from './helpers.ts'

const IDS = new Set<string>([...TOUCHED.map((p) => p.id), ...EVERYDAY_PORTALS])

afterEach(() => {
  vi.useRealTimers()
})

describe("the fixture home's everyday portals (#1149)", () => {
  it('has rows each portal reads back with its own action', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const plugins = PLUGINS.filter((p) => IDS.has(p.manifest.id))
    expect(plugins.map((p) => p.manifest.id)).toEqual(expect.arrayContaining([...EVERYDAY_PORTALS]))
    const t = await testApp({ plugins })
    await t.profile.update({ units: { weight: 'lb', length: 'cm', temperature: 'c' } })
    await seedBrainHome(t.db.plugins)
    await seedEverydayPortals(t.db.plugins)
    const ruled = plugins.find((p) => p.manifest.id === LIGHT_RULE.portal)
    if (ruled === undefined) throw new Error('the rule has no portal')
    await t.masters.update(ruled, lightRulePatch())

    const read = async <T>(action: string, input: unknown = {}): Promise<T> => {
      const out = await t.host.call(action, input)
      if (!out.ok) throw new Error(`${action}: ${out.error}`)
      return out.output as T
    }
    const titles = (list: readonly { title: string }[]) => list.map((x) => x.title).sort()

    // To-do: today's tasks (one of them done), the Backlog, and the shopping list.
    const days = await read<{
      days: { day: string; tasks: { title: string; status: string }[] }[]
      backlog: { title: string }[]
    }>('todo.days', { days: 4 })
    const today = days.days.find((d) => d.day === TODAY)?.tasks ?? []
    expect(titles(today)).toEqual(titles(TODO_TASKS.filter((x) => x.on === 0)))
    expect(titles(today.filter((x) => x.status === 'done'))).toEqual(
      titles(TODO_TASKS.filter((x) => x.done)),
    )
    expect(titles(days.backlog)).toEqual(titles(TODO_TASKS.filter((x) => x.on === null)))
    const list = await read<{ items: { name: string; quantity: number }[] }>('todo.shopping')
    expect(list.items.map((l) => ({ name: l.name, quantity: l.quantity }))).toEqual(
      TODO_SHOPPING.map((s) => ({ ...s })),
    )

    // People: the next birthday with the age it brings, and the note that holds outside text.
    const upcoming = await read<{ birthdays: { name: string; inDays: number; turns: number }[] }>(
      'people.upcoming',
      { days: 30 },
    )
    expect(upcoming.birthdays).toMatchObject([
      { name: PEOPLE[0].name, inDays: PEOPLE[0].birthdayIn, turns: 2030 - PEOPLE[0].birthYear },
    ])
    const found = await read<{ hits: { id: string; name: string }[] }>('people.find', {
      query: 'lighthouses',
    })
    expect(found.hits.map((h) => h.name)).toEqual([PEOPLE[2].name])
    const card = await read<{ notes: { text: string }[] }>('people.get', {
      id: found.hits[0]?.id,
    })
    expect(card.notes.map((n) => n.text)).toContain(OUTSIDE_TEXT.peopleNote)

    // Amazon: the one order on its way, and the line whose name is outside text.
    const arriving = await read<{ orders: { orderId: string; items: { name: string }[] }[] }>(
      'amazon.arriving',
    )
    expect(arriving.orders.map((o) => o.orderId)).toEqual([AMAZON_ORDERS[3].id])
    const lines = await read<{ lines: { name: string }[] }>('amazon.orders', { query: 'cable' })
    expect(lines.lines.map((l) => l.name)).toEqual([OUTSIDE_TEXT.amazonLine])

    // Deals: the finished hunt with its offers best first, and the two things bought again.
    const hunt = await read<{ hunt: { status: string; offers: { title: string }[] } }>(
      'deals.results',
    )
    expect(hunt.hunt.status).toBe('done')
    expect(hunt.hunt.offers.map((o) => o.title)).toEqual(DEALS.offers.map((o) => o.title))
    const items = await read<{ items: { name: string; watch: boolean }[] }>('deals.items')
    expect(items.items.map((i) => i.name).sort()).toEqual(DEALS.items.map((i) => i.name).sort())
    expect(items.items.some((i) => i.watch)).toBe(false)

    // Physique: one check-in, with its weight and no photo.
    const checkins = await read<{ total: number; checkins: { photos: number; weight: number }[] }>(
      'physique.checkins',
    )
    expect(checkins).toMatchObject({ total: 1, checkins: [{ photos: 0, weight: CHECKIN.lbs }] })

    // Red Light: the rule on its goal's master, and the last 7 days' runs and the 7 before.
    expect(t.masters.values(LIGHT_RULE.portal)).toMatchObject({
      wants: { [LIGHT_RULE.want]: LIGHT_RULE.time },
      nudges: { [LIGHT_RULE.nudge]: { on: true, lock: { on: true, lights: [LIGHT_RULE.light] } } },
    })
    const light = await read<{ recent: object[] }>('red-light.score')
    expect(light).toMatchObject({
      period: { to: TODAY },
      last7: { dodged: 5, late: 0, failed: 1, lateSeconds: null },
      previous7: { dodged: 6, late: 0, failed: 1 },
      red: null,
    })
    expect(light.recent).toContainEqual({
      day: '2030-03-12',
      nudge: LIGHT_RULE.nudge,
      outcome: 'failed',
      redSeconds: LIGHT_RULE.redMinutes * 60,
    })
  })
})

describe('the fixture seeded at a time of the hub’s day (#1400)', () => {
  // A hub behind UTC, so at 01:00 there the fixture's UTC hours of today are all still ahead.
  const zone = 'America/Chicago'
  const clockAt = (iso: string): SeedClock => ({ now: new Date(iso), timeZone: zone })
  // 00:05, 01:00 and 15:00 on TODAY, hub time (CDT, UTC-5).
  const MIDNIGHT = clockAt(`${TODAY}T05:05:00.000Z`)
  const NIGHT = clockAt(`${TODAY}T06:00:00.000Z`)
  const AFTERNOON = clockAt(`${TODAY}T20:00:00.000Z`)
  const fixtureToday = DAYS.find((d) => d.day === TODAY)

  /** What habit-week and habit-undo grade against, read as a pass at `clock` would. */
  const seededAt = async (clock: SeedClock) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(clock.now)
    const t = await testApp({ plugins: PLUGINS.filter((p) => IDS.has(p.manifest.id)) })
    await t.profile.update({ timeZone: zone })
    await seedBrainHome(t.db.plugins, TODAY, clock)
    await seedEverydayPortals(t.db.plugins, TODAY, clock)
    const read = async <T>(action: string, input: unknown = {}): Promise<T> => {
      const out = await t.host.call(action, input)
      if (!out.ok) throw new Error(`${action}: ${out.error}`)
      return out.output as T
    }
    const history = await read<{
      habits: {
        had: number
        waited: number
        days: { day: string; had: number; waited: number }[]
      }[]
    }>('quit-that.history', { from: '2030-03-09', to: TODAY })
    const dashboard = await read<{
      habits: { status: { count: number; waited: number }; last14: number[] }[]
    }>('quit-that.dashboard')
    const stamps = [
      ...(await t.db.plugins.select({ at: habitLog.at }).from(habitLog)),
      ...(await t.db.plugins.select({ at: weighIns.loggedAt }).from(weighIns)),
      ...(await t.db.plugins.select({ at: tasks.doneAt }).from(tasks)),
    ].flatMap((r) => (r.at === null ? [] : [r.at]))
    // Today's rows whose time stamp is not on the hub's today.
    const offDay = [
      ...(await t.db.plugins.select({ day: habitLog.day, at: habitLog.at }).from(habitLog)),
      ...(await t.db.plugins.select({ day: weighIns.day, at: weighIns.loggedAt }).from(weighIns)),
    ].filter((r) => r.day === TODAY && (r.at === null || dayKey(new Date(r.at), zone) !== TODAY))
    const wall = await t.db.plugins
      .select({ day: weighIns.day, text: weighIns.loggedAtText })
      .from(weighIns)
    vi.useRealTimers()
    const habit = history.habits[0]
    const board = dashboard.habits[0]
    return {
      ahead: stamps.filter((s) => Date.parse(s) > clock.now.getTime()),
      offDay: [...offDay, ...wall.filter((w) => w.day === TODAY && !w.text.startsWith(TODAY))],
      week: { had: habit?.had, waited: habit?.waited },
      today: habit?.days.find((d) => d.day === TODAY),
      dashboard: {
        had: board?.status.count,
        waited: board?.status.waited,
        last: board?.last14.at(-1),
      },
    }
  }

  it('holds nothing later than the pass or off its day, and counts today the same at 00:05, 01:00 and 15:00', async () => {
    const midnight = await seededAt(MIDNIGHT)
    const night = await seededAt(NIGHT)
    const afternoon = await seededAt(AFTERNOON)
    for (const seen of [midnight, night, afternoon]) {
      expect(seen.ahead).toEqual([])
      // A moved stamp stays on the hub's today, even five minutes after its midnight.
      expect(seen.offDay).toEqual([])
      // The history and the dashboard agree on today, and both are the fixture's today.
      expect(seen.today).toMatchObject({ had: fixtureToday?.had, waited: fixtureToday?.waited })
      expect(seen.dashboard).toEqual({
        had: fixtureToday?.had,
        waited: fixtureToday?.waited,
        last: fixtureToday?.had,
      })
    }
    expect(night.week).toEqual(afternoon.week)
    expect(night.today).toEqual(afternoon.today)
    expect(midnight.today).toEqual(afternoon.today)
  })
})
