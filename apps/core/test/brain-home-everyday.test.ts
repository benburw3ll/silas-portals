// The brain fixture's second half (#1149): the six everyday portals' rows, read back through each
// portal's own actions, so a row in the wrong shape fails here and not in a paid eval run. The
// proof of the brain (brain-proof.test.ts) keeps its four portals and never loads these.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import {
  AMAZON_ORDERS,
  CHECKIN,
  DEALS,
  EVERYDAY_PORTALS,
  LIGHT_RULE,
  lightRulePatch,
  NOW,
  OUTSIDE_TEXT,
  PEOPLE,
  seedBrainHome,
  seedEverydayPortals,
  TODAY,
  TODO_SHOPPING,
  TODO_TASKS,
  TOUCHED,
} from './fixtures/brain-home.ts'
import { testApp } from './helpers.ts'

const IDS = new Set<string>([...TOUCHED.map((p) => p.id), 'gratitude', ...EVERYDAY_PORTALS])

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
      last7: { dodged: 4, late: 0, failed: 2, lateSeconds: null },
      previous7: { dodged: 5, late: 0, failed: 2 },
      red: null,
    })
    expect(light.recent).toContainEqual({
      day: '2030-03-13',
      nudge: LIGHT_RULE.nudge,
      outcome: 'failed',
      redSeconds: LIGHT_RULE.redMinutes * 60,
    })
  })
})
