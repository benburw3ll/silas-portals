// PC activity on the server, with a fake clock and invented executables (`app-a.exe`) only.
import type { ActionContract, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { asc } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import {
  forget,
  listApps,
  OTHER,
  sample,
  saveApp,
  saveGroup,
  setPaused,
  setSettings,
  summary,
  today,
} from '../contract.ts'
import { activityPlugin, NAME_STEP, PRUNE_CAUSE } from '../server/index.ts'
import { spans } from '../server/schema.ts'

const T0 = new Date('2026-03-02T09:00:00.000Z')
const at = (minutes: number) => new Date(T0.getTime() + minutes * 60_000)
const iso = (minutes: number) => at(minutes).toISOString()

/** A portal on one database, with a context per moment, collecting what it emits and logs. */
function setup(db: PluginDb = testDb(activityPlugin().migrations)) {
  const plugin = activityPlugin()
  const emitted: { topic: string; payload: unknown }[] = []
  const logged: string[] = []
  const sink = (obj: object, msg?: string) => logged.push(JSON.stringify([obj, msg]))
  const make = (now: Date) => {
    const fake = fakeContext({
      now,
      db,
      log: { debug: sink, info: sink, warn: sink, error: sink },
    })
    return fake
  }
  const call = async <O>(contract: ActionContract, input: object, now = T0): Promise<O> => {
    const impl = plugin.actions.find((a) => a.contract === contract)
    if (impl === undefined) throw new Error(`no ${contract.name}`)
    const fake = make(now)
    const out = (await impl.run(contract.input.parse(input), fake.ctx)) as O
    emitted.push(...fake.emitted)
    return out
  }
  const send = (minutes: number, s: object) => call(sample, { at: iso(minutes), ...s }, at(minutes))
  return { plugin, db, emitted, logged, make, call, send }
}

/** A focus group with app A, a drift group with app B. */
async function named(t: ReturnType<typeof setup>) {
  const focus = (await t.call<{ id: string }>(saveGroup, { label: 'Zorbulon focus' })).id
  const drift = (await t.call<{ id: string }>(saveGroup, { label: 'Zorbulon drift' })).id
  const a = (
    await t.call<{ id: string }>(saveApp, { label: 'App A', groupId: focus, exes: ['App-A.exe'] })
  ).id
  const b = (
    await t.call<{ id: string }>(saveApp, { label: 'App B', groupId: drift, exes: ['app-b.exe'] })
  ).id
  return { focus, drift, a, b }
}

const named$ = (topics: readonly { topic: string; payload: unknown }[]) =>
  topics.filter((e) => e.topic !== 'activity.updated')

describe('PC activity samples', () => {
  it('turns a series of samples into spans, and publishes each event once where expected', async () => {
    const t = setup()
    const { focus, drift, a, b } = await named(t)
    const active = { locked: false }
    // App A for ten minutes, a sample a minute (the shell's heartbeat).
    for (let m = 0; m < 10; m++) await t.send(m, { ...active, exe: 'app-a.exe', idleSeconds: 0 })
    // App B; the last input at minute 13, idle from minute 18 (five minutes later).
    for (let m = 10; m <= 13; m++) await t.send(m, { ...active, exe: 'app-b.exe', idleSeconds: 0 })
    for (let m = 14; m <= 19; m++) {
      await t.send(m, { ...active, exe: 'app-b.exe', idleSeconds: (m - 13) * 60 })
    }
    await t.send(20, { ...active, exe: 'app-b.exe', idleSeconds: 2 })
    await t.send(21, { ...active, exe: 'app-b.exe', idleSeconds: 30 })
    await t.send(22, { locked: true, idleSeconds: 5 })
    // Unlocked into an app the owner never named: other.
    for (let m = 25; m <= 27; m++) await t.send(m, { ...active, exe: 'app-c.exe', idleSeconds: 1 })

    expect(named$(t.emitted)).toEqual([
      { topic: 'activity.appChanged', payload: { appId: a, at: iso(0) } },
      { topic: 'activity.appChanged', payload: { appId: b, at: iso(10) } },
      { topic: 'activity.idle', payload: { at: iso(18) } },
      { topic: 'activity.active', payload: { at: iso(20) } },
      { topic: 'activity.locked', payload: { at: iso(22) } },
      { topic: 'activity.unlocked', payload: { at: iso(25) } },
      { topic: 'activity.appChanged', payload: { appId: OTHER, at: iso(25) } },
    ])
    const rows = await t.db
      .select({
        appId: spans.appId,
        groupId: spans.groupId,
        fromAt: spans.fromAt,
        toAt: spans.toAt,
      })
      .from(spans)
      .orderBy(asc(spans.fromAt))
    expect(rows).toEqual([
      { appId: a, groupId: focus, fromAt: iso(0), toAt: iso(10) },
      { appId: b, groupId: drift, fromAt: iso(10), toAt: iso(13) },
      { appId: b, groupId: drift, fromAt: iso(20), toAt: iso(22) },
      { appId: OTHER, groupId: null, fromAt: iso(25), toAt: iso(27) },
    ])
    const view = await t.call<{
      groups: { id: string; minutes: number }[]
      otherMinutes: number
      current: unknown
    }>(today, {}, at(27))
    expect(view.groups.map((g) => [g.id, g.minutes]).sort()).toEqual(
      [
        [focus, 10],
        [drift, 3 + 2],
      ].sort(),
    )
    expect(view.otherMinutes).toBe(2)
    expect(view.current).toEqual({ appId: OTHER, label: 'Other' })
  })

  it("gives Silas today's minutes by group label and the total, with no app or what is in front (#1083)", async () => {
    const t = setup()
    await named(t)
    for (let m = 0; m <= 10; m++)
      await t.send(m, { locked: false, exe: 'app-a.exe', idleSeconds: 0 })
    for (let m = 11; m <= 14; m++)
      await t.send(m, { locked: false, exe: 'app-b.exe', idleSeconds: 0 })
    for (let m = 15; m <= 17; m++)
      await t.send(m, { locked: false, exe: 'app-c.exe', idleSeconds: 0 })
    const out = await t.call<Record<string, unknown>>(summary, {}, at(17))
    expect(out).toEqual({
      day: '2026-03-02',
      groups: [
        { label: 'Zorbulon drift', minutes: 4 },
        { label: 'Zorbulon focus', minutes: 11 },
      ],
      otherMinutes: 2,
      totalMinutes: 17,
    })
    expect(JSON.stringify(out)).not.toMatch(/current|appId|app-|App [ABC]/)
    // A tool for Silas, unlike the widget's view.
    expect(summary.tool).toBe(true)
    expect(today.tool).toBe(false)
  })

  it('stores nothing and answers collect: false while paused', async () => {
    const t = setup()
    await t.call(setPaused, { paused: true })
    t.emitted.length = 0
    expect(
      await t.send(0, { locked: false, exe: 'app-a.exe', idleSeconds: 0, title: 'Zorb' }),
    ).toEqual({
      collect: false,
      titles: false,
    })
    const setup$ = await t.call<{ kept: Record<string, { count: number }> }>(listApps, {})
    expect(Object.values(setup$.kept).map((k) => k.count)).toEqual([0, 0])
    // A paused sense publishes nothing, the owner's own changes included (decision 4).
    await t.call(setSettings, { idleAfterMinutes: 9 })
    expect(t.emitted).toEqual([])
    // Resumed: the next sample is taken, as a new start (no lock or idle event before it).
    await t.call(setPaused, { paused: false }, at(1))
    expect(await t.send(2, { locked: false, exe: 'app-a.exe', idleSeconds: 0 })).toEqual({
      collect: true,
      titles: false,
    })
    expect(named$(t.emitted).map((e) => e.topic)).toEqual(['activity.appChanged'])
  })

  it('ends a span at a silence and at midnight, and starts the next at the sample after', async () => {
    const t = setup()
    const late = new Date('2026-03-02T23:58:00.000Z')
    const m = (n: number) => new Date(late.getTime() + n * 60_000)
    const go = (n: number) =>
      t.call(
        sample,
        { at: m(n).toISOString(), locked: false, exe: 'app-a.exe', idleSeconds: 0 },
        m(n),
      )
    for (const n of [0, 1, 3, 4, 10, 11]) await go(n)
    const rows = await t.db
      .select({ fromAt: spans.fromAt, toAt: spans.toAt, day: spans.day })
      .from(spans)
      .orderBy(asc(spans.fromAt))
    expect(rows).toEqual([
      { fromAt: m(0).toISOString(), toAt: m(1).toISOString(), day: '2026-03-02' },
      { fromAt: m(3).toISOString(), toAt: m(4).toISOString(), day: '2026-03-03' },
      { fromAt: m(10).toISOString(), toAt: m(11).toISOString(), day: '2026-03-03' },
    ])
    // Still the same app in front throughout: no event says otherwise.
    expect(named$(t.emitted).map((e) => e.topic)).toEqual(['activity.appChanged'])
  })

  it('keeps no title while titles are off, and prunes titles past a day, spans past 400 days', async () => {
    const t = setup()
    await t.send(0, { locked: false, exe: 'app-a.exe', idleSeconds: 0, title: 'Zorbulon notes' })
    let kept = (await t.call<{ kept: { titles: { count: number } } }>(listApps, {}, at(1))).kept
    expect(kept.titles.count).toBe(0)
    expect(await t.call(setSettings, { titles: true }, at(1))).toMatchObject({ titles: true })
    expect(
      await t.send(2, { locked: false, exe: 'app-a.exe', idleSeconds: 0, title: 'Zorbulon notes' }),
    ).toEqual({
      collect: true,
      titles: true,
    })
    kept = (await t.call<{ kept: { titles: { count: number } } }>(listApps, {}, at(3))).kept
    expect(kept.titles.count).toBe(1)
    const later = at(25 * 60)
    const job = t.plugin.jobs.find((j) => j.name === 'activity.prune')
    await job?.run(t.make(later).job)
    const after = await t.call<{ kept: Record<string, { count: number }> }>(listApps, {}, later)
    expect([after.kept.titles?.count, after.kept.spans?.count]).toEqual([0, 1])
    await job?.run(t.make(new Date(T0.getTime() + 401 * 86_400_000)).job)
    expect(
      (await t.call<{ kept: { spans: { count: number } } }>(listApps, {}, later)).kept.spans.count,
    ).toBe(0)
  })

  it('switching titles off deletes the titles kept', async () => {
    const t = setup()
    await t.call(setSettings, { titles: true })
    await t.send(0, { locked: false, exe: 'app-a.exe', idleSeconds: 0, title: 'Zorbulon notes' })
    await t.call(setSettings, { titles: false }, at(1))
    expect(
      (await t.call<{ kept: { titles: { count: number } } }>(listApps, {}, at(1))).kept.titles
        .count,
    ).toBe(0)
  })

  it('puts no executable name, label or title in an event or a log line', async () => {
    const t = setup()
    await named(t)
    await t.call(setSettings, { titles: true })
    for (const [m, exe] of [
      [0, 'app-a.exe'],
      [1, 'app-b.exe'],
      [2, 'app-c.exe'],
    ] as const) {
      await t.send(m, { locked: false, exe, idleSeconds: 0, title: `Zorbulon window ${String(m)}` })
    }
    await t.send(3, { locked: true, idleSeconds: 0 })
    await t.send(9, { locked: false, exe: 'app-a.exe', idleSeconds: 400 })
    await t.call(forget, {}, at(10))
    const out = JSON.stringify([t.emitted, t.logged]).toLowerCase()
    // App ids are "app-" and hex, so the names are checked by their ".exe" and the labels' words.
    for (const raw of ['.exe', 'zorbulon', 'app a', 'app b']) {
      expect(out).not.toContain(raw)
    }
    expect(named$(t.emitted).length).toBeGreaterThan(3)
  })

  it('refuses a time far from the clock, and ignores a sample older than the last', async () => {
    const t = setup()
    await expect(
      t.call(sample, { at: iso(5), locked: false, idleSeconds: 0 }, T0),
    ).rejects.toMatchObject({
      code: 'bad_time',
    })
    await t.send(1, { locked: false, exe: 'app-a.exe', idleSeconds: 0 })
    t.emitted.length = 0
    await t.call(sample, { at: iso(0), locked: true, idleSeconds: 0 }, at(1))
    expect(t.emitted).toEqual([])
  })

  it('deletes everything kept and keeps the app list, the groups and the settings', async () => {
    const t = setup()
    await named(t)
    await t.call(setSettings, { titles: true, idleAfterMinutes: 7 })
    await t.send(0, { locked: false, exe: 'app-a.exe', idleSeconds: 0, title: 'Zorbulon notes' })
    await t.send(1, { locked: false, exe: 'app-b.exe', idleSeconds: 0, title: 'Zorbulon list' })
    expect(await t.call(forget, {}, at(2))).toEqual({ spans: 2, titles: 2 })
    const left = await t.call<{
      apps: unknown[]
      groups: unknown[]
      settings: unknown
      kept: Record<string, { count: number }>
    }>(listApps, {}, at(2))
    expect([left.apps.length, left.groups.length]).toEqual([2, 2])
    expect(left.settings).toEqual({ paused: false, titles: true, idleAfterMinutes: 7 })
    expect(Object.values(left.kept).map((k) => k.count)).toEqual([0, 0])
    // What the last sample saw stays: the next is no new start, so no app change is published.
    t.emitted.length = 0
    await t.send(3, { locked: false, exe: 'app-b.exe', idleSeconds: 0 })
    expect(named$(t.emitted)).toEqual([])
  })

  it('needs an app named, and fails while its prune does', async () => {
    const db = testDb(activityPlugin().migrations)
    const t = setup(db)
    expect(await t.plugin.status?.(t.make(T0).ctx)).toEqual({
      state: 'needs-setup',
      step: NAME_STEP,
    })
    await named(t)
    expect(await t.plugin.status?.(t.make(T0).ctx)).toEqual({ state: 'ready' })
    const broken = new Proxy(db, {
      get: (target, key) =>
        key === 'batch'
          ? () => Promise.reject(new Error('disk gone'))
          : (Reflect.get(target, key) as unknown),
    })
    const job = t.plugin.jobs.find((j) => j.name === 'activity.prune')
    await expect(job?.run(fakeContext({ now: T0, db: broken }).job)).rejects.toThrow('disk gone')
    expect(await t.plugin.status?.(t.make(T0).ctx)).toEqual({
      state: 'failing',
      cause: PRUNE_CAUSE,
    })
    await job?.run(t.make(T0).job)
    expect(await t.plugin.status?.(t.make(T0).ctx)).toEqual({ state: 'ready' })
  })
})
