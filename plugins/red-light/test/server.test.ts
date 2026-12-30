// Red Light on the server (#491), with synthetic nudges of an invented portal and synthetic days.
import { DuePayload, GLANCE_TIMEOUT_MS, LinePayload } from '@silas/sdk'
import { fakeContext, fakeEvent } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it, vi } from 'vitest'
import { score, Score } from '../contract.ts'
import { redLightPlugin } from '../server/index.ts'
import { RECORD_MEASURE, recordWeekOf, type Run } from '../server/score.ts'

const PORTAL = 'example-portal'
const A = 'example-portal.goalA'
const B = 'example-portal.goalB'
/** Thursday of the week from Monday 2026-11-16, at noon UTC. */
const THU = new Date('2026-11-19T12:00:00.000Z')
/** The calendar week's fields, only for a caller that sends `week`. */
const WEEK_KEYS = [
  'week',
  'dodged',
  'fixed',
  'gaveUp',
  'fastestFixSeconds',
  'redMinutes',
  'lastWeekRedMinutes',
  'bulbs',
  'fixedAllTime',
  'dodgedAllTime',
  'fastestFixEverSeconds',
  'cleanWeeks',
  'longRed',
  'recordWeek',
]

function setup(calls?: Record<string, () => unknown>, timeZone = 'UTC') {
  const plugin = redLightPlugin()
  const db = testDb(plugin.migrations)
  const at = (now: Date) =>
    fakeContext({ now, db, owner: { timeZone }, ...(calls === undefined ? {} : { calls }) })
  const send = async (topic: string, payload: object, now = THU) => {
    const listener = plugin.listeners.find((l) => l.topic === topic)
    if (listener === undefined) throw new Error(`no listener for ${topic}`)
    const fake = at(now)
    await listener.run(fakeEvent(topic, payload), fake.ctx)
    return fake.emitted
  }
  const action = (contract: unknown) => {
    const found = plugin.actions.find((a) => a.contract === contract)
    if (found === undefined) throw new Error('no such action')
    return found
  }
  const scoreAt = async (now = THU, week?: string) =>
    Score.parse(await action(score).run(week === undefined ? {} : { week }, at(now).ctx))
  const base = (nudge: string, day: string, lock = true) => ({ nudge, portal: PORTAL, day, lock })
  const dodge = (nudge: string, day: string, lock = true) =>
    send('core.nudgeDodged', { ...base(nudge, day, lock), at: `${day}T09:00:00.000Z` })
  const start = (nudge: string, day: string, time = '09:00:00', lock = true) =>
    send('core.nudgeStarted', { ...base(nudge, day, lock), at: `${day}T${time}.000Z` })
  const end = (nudge: string, day: string, outcome: string, seconds: number, lock = true) =>
    send('core.nudgeEnded', {
      ...base(nudge, day, lock),
      outcome,
      by: 'event',
      seconds,
      at: `${day}T10:00:00.000Z`,
    })
  return { plugin, at, send, action, scoreAt, dodge, start, end }
}

/**
 * The 7 days before the period (6 to 12 Nov): a late light and a failed one, 690 red seconds. The
 * period (13 to 19 Nov): three dodges, a late one, a failed one and one still open.
 */
async function twoWeeks(t: ReturnType<typeof setup>, lock = true) {
  await t.start(A, '2026-11-09', '09:00:00', lock)
  await t.end(A, '2026-11-09', 'acted', 600, lock)
  await t.end(A, '2026-11-10', 'expired', 90, lock) // an end whose start Red Light never saw
  await t.dodge(A, '2026-11-16', lock)
  await t.start(A, '2026-11-17', '09:00:00', lock)
  await t.end(A, '2026-11-17', 'acted', 300, lock)
  await t.dodge(B, '2026-11-17', lock)
  await t.start(A, '2026-11-18', '09:00:00', lock)
  await t.end(A, '2026-11-18', 'dismissed', 120, lock)
  await t.dodge(A, '2026-11-19', lock)
  await t.start(B, '2026-11-19', '11:48:00', lock)
}

/** The days of the strip with a mark, as "MM-DD mark". */
const marked = (s: Score) =>
  s.days.filter((d) => d.mark !== 'none').map((d) => `${d.day.slice(5)} ${d.mark}`)

describe('red-light on the server', () => {
  it('reports ready, and has no line for a day with no runs', async () => {
    const t = setup()
    const { ctx } = t.at(THU)
    expect(await t.plugin.status?.(ctx)).toEqual({ state: 'ready' })
    expect(await t.plugin.knows?.dailyLine('2026-11-19', ctx)).toBeNull()
    // Nothing on the scene until a lock nudge has counted once.
    expect(await t.plugin.glance?.('line', ctx)).toBeNull()
    expect((await t.scoreAt()).anyRuns).toBe(false)
  })

  it('counts the last 7 days and the 7 before in three outcomes, with the 14 days and the newest runs', async () => {
    const t = setup()
    await twoWeeks(t)
    const s = await t.scoreAt()
    expect(s).toMatchObject({
      period: { from: '2026-11-13', to: '2026-11-19' },
      last7: {
        dodged: 3,
        late: 1,
        failed: 1,
        unlit: 0,
        lateSeconds: { typical: 300, fastest: 300, longest: 300 },
      },
      previous7: { dodged: 0, late: 1, failed: 1 },
      red: { since: '2026-11-19T11:48:00.000Z', open: true, nudges: [B] },
    })
    // Each day's worst; today's open run is red while its light is.
    expect(s.days[0]?.day).toBe('2026-11-06')
    expect(marked(s)).toEqual([
      '11-09 late',
      '11-10 failed',
      '11-16 dodged',
      '11-17 late',
      '11-18 failed',
      '11-19 red',
    ])
    // Newest first, by day and then by end; the open run is not among them.
    expect(s.recent).toEqual([
      { day: '2026-11-19', nudge: A, outcome: 'dodged', redSeconds: null },
      { day: '2026-11-18', nudge: A, outcome: 'failed', redSeconds: 120 },
      { day: '2026-11-17', nudge: A, outcome: 'late', redSeconds: 300 },
      { day: '2026-11-17', nudge: B, outcome: 'dodged', redSeconds: null },
      { day: '2026-11-16', nudge: A, outcome: 'dodged', redSeconds: null },
      { day: '2026-11-10', nudge: A, outcome: 'failed', redSeconds: 90 },
      { day: '2026-11-09', nudge: A, outcome: 'late', redSeconds: 600 },
    ])
    // A call with no `week` carries none of the calendar week's fields.
    const raw = await t.action(score).run({}, t.at(THU).ctx)
    for (const key of WEEK_KEYS) expect(raw).not.toHaveProperty(key)
  })

  it('still answers a calendar week’s numbers, as before, for a caller that sends `week`', async () => {
    const t = setup()
    await twoWeeks(t)
    const s = await t.scoreAt(THU, '2026-11-19')
    expect(s).toMatchObject({
      week: '2026-11-16',
      dodged: 3,
      fixed: 1,
      gaveUp: 1,
      fastestFixSeconds: 300,
      redMinutes: 7,
      lastWeekRedMinutes: 12,
      fixedAllTime: 2,
      dodgedAllTime: 3,
      fastestFixEverSeconds: 300,
      cleanWeeks: 0,
      longRed: 0,
      recordWeek: { measure: 'dodged' },
      // The rolling part comes too.
      last7: { dodged: 3, late: 1, failed: 1 },
    })
    expect(s.bulbs?.map((b) => b.bulb)).toEqual([
      'warm', // a dodge, no red
      'red', // late after 5 minutes
      'red', // failed
      'red', // still open
      'grey', // not yet
      'grey',
      'grey',
    ])
    // Last week, asked for by any of its days.
    expect(await t.scoreAt(THU, '2026-11-12')).toMatchObject({
      week: '2026-11-09',
      dodged: 0,
      fixed: 1,
      gaveUp: 1,
      fastestFixSeconds: 600,
      redMinutes: 12,
      lastWeekRedMinutes: 0,
    })
  })

  it('counts red from when the lock held, and a run no lock held as unlit, apart from the three (#685)', async () => {
    const t = setup()
    await twoWeeks(t)
    const ended = (nudge: string, day: string, outcome: string, lockedSeconds: number) =>
      t.send('core.nudgeEnded', {
        nudge,
        portal: PORTAL,
        day,
        lock: true,
        outcome,
        by: 'event',
        seconds: 3600,
        lockedSeconds,
        at: `${day}T10:00:00.000Z`,
      })
    // A lock step skipped: 60 minutes open, no light held.
    await ended(B, '2026-11-16', 'acted', 0)
    const unlit = await t.scoreAt()
    expect(unlit.last7).toEqual({
      dodged: 3,
      late: 1,
      failed: 1,
      unlit: 1,
      lateSeconds: { typical: 300, fastest: 300, longest: 300 },
    })
    expect(unlit.days.find((d) => d.day === '2026-11-16')?.mark).toBe('dodged')
    expect(unlit.recent.some((r) => r.nudge === B && r.day === '2026-11-16')).toBe(false)
    // A lock that held from 09:05 to 09:20 in a run that started at 09:00: 15 red minutes.
    await ended(B, '2026-11-18', 'acted', 900)
    expect((await t.scoreAt()).last7).toMatchObject({
      late: 2,
      lateSeconds: { typical: 600, fastest: 300, longest: 900 },
    })
  })

  it('changes nothing for events whose lock is off', async () => {
    const t = setup()
    await twoWeeks(t, false)
    expect(await t.dodge(B, '2026-11-20', false)).toEqual([]) // and nothing is announced
    const s = await t.scoreAt()
    expect(s).toMatchObject({
      anyRuns: false,
      last7: { dodged: 0, late: 0, failed: 0, unlit: 0, lateSeconds: null },
      previous7: { dodged: 0, late: 0, failed: 0 },
      recent: [],
      red: null,
    })
    expect(marked(s)).toEqual([])
  })

  it('keeps one row per nudge and day through repeated events', async () => {
    const t = setup()
    await t.start(A, '2026-11-19', '09:00:00')
    await t.start(A, '2026-11-19', '09:30:00')
    expect((await t.scoreAt()).red?.since).toBe('2026-11-19T09:00:00.000Z') // the first start
    await t.end(A, '2026-11-19', 'acted', 240)
    await t.end(A, '2026-11-19', 'expired', 999)
    await t.dodge(A, '2026-11-19')
    await t.dodge(B, '2026-11-19')
    await t.dodge(B, '2026-11-19')
    expect(await t.scoreAt()).toMatchObject({
      last7: { dodged: 1, late: 1, failed: 0, lateSeconds: { typical: 240 } },
      red: null,
    })
  })

  it('counts a clean week only once it has finished, with at least three warm days', async () => {
    const t = setup()
    const clean = async (now?: Date) => (await t.scoreAt(now)).allTime.cleanWeeks
    // The week of 2026-11-09: two warm days only.
    await t.dodge(A, '2026-11-09')
    await t.dodge(A, '2026-11-10')
    // This week: three warm days; a late run with no red seconds doesn't turn its day red.
    await t.dodge(A, '2026-11-16')
    await t.dodge(A, '2026-11-17')
    await t.dodge(A, '2026-11-18')
    await t.end(B, '2026-11-18', 'acted', 0)
    expect(await clean()).toBe(0)
    expect(await clean(new Date('2026-11-23T08:00:00.000Z'))).toBe(1)
    // A red day spoils a week, however many are warm.
    await t.dodge(A, '2026-11-23', true)
    await t.dodge(A, '2026-11-24')
    await t.dodge(A, '2026-11-25')
    await t.end(A, '2026-11-26', 'expired', 30)
    expect(await clean(new Date('2026-12-01T08:00:00.000Z'))).toBe(1)
  })

  it('counts the period from the owner’s today, not the UTC date', async () => {
    // At noon UTC on Thursday the 19th it is already Friday the 20th at UTC+14.
    const count = async (timeZone: string) => {
      const t = setup(undefined, timeZone)
      await t.end(A, '2026-11-13', 'acted', 60)
      await t.dodge(A, '2026-11-14')
      return t.scoreAt()
    }
    const utc = await count('UTC')
    expect(utc).toMatchObject({
      period: { from: '2026-11-13', to: '2026-11-19' },
      last7: { dodged: 1, late: 1 },
      previous7: { late: 0 },
    })
    const ahead = await count('Etc/GMT-14')
    expect(ahead).toMatchObject({
      period: { from: '2026-11-14', to: '2026-11-20' },
      last7: { dodged: 1, late: 0 },
      previous7: { late: 1 },
    })
    expect(ahead.days.at(-1)?.day).toBe('2026-11-20')
  })

  it('counts all time: dodged, late, failed, red over 4 hours, the fastest late light and the record week', async () => {
    const t = setup()
    // The week of 2026-11-02: three dodges, a 45-second late light, a 5-hour one, a 4-hour failed one.
    await t.dodge(A, '2026-11-02')
    await t.dodge(A, '2026-11-03')
    await t.dodge(A, '2026-11-04')
    await t.end(B, '2026-11-03', 'acted', 45)
    await t.end(B, '2026-11-05', 'acted', 5 * 3600)
    await t.end(B, '2026-11-06', 'expired', 4 * 3600) // exactly 4 hours: not over
    await twoWeeks(t)
    // An open run red for over 4 hours counts only once it ends.
    await t.start(A, '2026-11-20', '00:00:00')
    const friday = new Date('2026-11-20T08:00:00.000Z')
    expect((await t.scoreAt(friday)).allTime).toEqual({
      dodged: 6,
      late: 4,
      failed: 3,
      fastestLateSeconds: 45,
      longRed: 1,
      cleanWeeks: 0,
      // Three dodges in both weeks: the earliest holds the record.
      recordWeek: { week: '2026-11-02', measure: 'dodged', count: 3 },
    })
    // The week's older all-time names say the same.
    expect(await t.scoreAt(friday, '2026-11-02')).toMatchObject({
      fixedAllTime: 4,
      dodgedAllTime: 6,
      fastestFixEverSeconds: 45,
    })
    await t.end(A, '2026-11-20', 'acted', 4 * 3600 + 1)
    await t.dodge(B, '2026-11-21')
    expect((await t.scoreAt(friday)).allTime).toMatchObject({
      late: 5,
      longRed: 2,
      recordWeek: { week: '2026-11-16', measure: 'dodged', count: 4 },
    })
  })

  it('picks the record week by RECORD_MEASURE alone', () => {
    const run = (day: string, outcome: Run['outcome']): Run => ({
      day,
      nudge: A,
      startedAt: null,
      endedAt: null,
      outcome,
      seconds: outcome === 'fixed' ? 60 : null,
    })
    const rows = [
      run('2026-11-02', 'dodged'),
      run('2026-11-03', 'dodged'),
      run('2026-11-09', 'fixed'),
      run('2026-11-10', 'fixed'),
      run('2026-11-11', 'fixed'),
    ]
    expect(RECORD_MEASURE).toBe('dodged')
    expect(recordWeekOf(rows)).toEqual({ week: '2026-11-02', measure: 'dodged', count: 2 })
    expect(recordWeekOf(rows, 'fixed')).toEqual({ week: '2026-11-09', measure: 'fixed', count: 3 })
    expect(recordWeekOf([])).toBeNull()
    // A tie goes to the earliest week, whatever order the rows come in.
    const tie = [run('2026-11-16', 'dodged'), run('2026-11-17', 'dodged'), ...rows]
    expect(recordWeekOf(tie)).toEqual({ week: '2026-11-02', measure: 'dodged', count: 2 })
  })

  it('follows the lights portal’s lock for the red state and its start', async () => {
    const t = setup()
    await t.start(B, '2026-11-19', '11:40:00')
    expect((await t.scoreAt()).red?.since).toBe('2026-11-19T11:40:00.000Z') // no lock event yet
    const room = { roomId: '7' }
    await t.send('hue.lockChanged', { ...room, locked: true, at: '2026-11-19T11:48:00.000Z' })
    expect((await t.scoreAt()).red?.since).toBe('2026-11-19T11:48:00.000Z')
    // A day later with no "back" event (lost), the lock no longer counts; nor does the open run.
    expect((await t.scoreAt(new Date('2026-11-20T12:00:00.000Z'))).red).toBeNull()
    await t.send('hue.lockChanged', { ...room, locked: false, at: '2026-11-19T11:59:00.000Z' })
    expect((await t.scoreAt()).red).toBeNull()
  })

  it('answers a rule’s lock with no run open as red with no goal, and counts it in none of the three (#1418)', async () => {
    const t = setup()
    await t.dodge(A, '2026-11-17')
    await t.start(A, '2026-11-18', '09:00:00')
    await t.end(A, '2026-11-18', 'acted', 300)
    const counts = (s: Score) => ({
      period: s.period,
      last7: s.last7,
      previous7: s.previous7,
      days: s.days,
      recent: s.recent,
      allTime: s.allTime,
    })
    const before = await t.scoreAt()
    expect(before.red).toBeNull()
    // The owner's own rule holds a room red: no lock nudge started, so no run is open.
    await t.send('hue.lockChanged', { roomId: '7', locked: true, at: '2026-11-19T11:30:00.000Z' })
    const held = await t.scoreAt()
    expect(held).toMatchObject({
      red: { since: '2026-11-19T11:30:00.000Z', open: false, nudges: [] },
      overdue: [],
    })
    expect(counts(held)).toEqual(counts(before))
  })

  it('is red only while the lights portal holds a light; an open run alone is overdue (#673)', async () => {
    const bulb = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let locked = false
    const t = setup({ 'hue.lights': () => ({ choices: [{ ...bulb, locked }] }) })
    await t.start(B, '2026-11-19', '11:40:00')
    expect(await t.scoreAt()).toMatchObject({ red: null, overdue: [B] })
    const { ctx } = t.at(THU)
    expect(await t.plugin.glance?.('line', ctx)).toMatchObject({ value: 'Overdue' })
    locked = true
    // Kept a minute: the same answer within it, the lights portal's new one after.
    expect((await t.scoreAt()).red).toBeNull()
    expect(await t.scoreAt(new Date(THU.getTime() + 61_000))).toMatchObject({
      red: { since: '2026-11-19T11:40:00.000Z', open: true, nudges: [B] },
      overdue: [],
    })
  })

  it('counts down to the nearest armed rule while nothing is red, as before while red (#740)', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let lit = [{ ...lamp, locked: false }]
    interface Rule {
      name: string
      goal: string
      time: string | null
      nextStart: string | null
      on: boolean
    }
    const rule = (goal: string, nextStart: string, on = true): Rule => ({
      name: `${PORTAL}.${goal.toLowerCase().replace(' ', '')}`,
      goal,
      time: nextStart.slice(11, 16),
      nextStart,
      on,
    })
    let rules: Rule[] = [
      rule('Goal C', '2026-11-19T18:00:00.000Z'),
      rule('Goal A', '2026-11-19T14:00:00.000Z'),
      rule('Goal B', '2026-11-19T13:00:00.000Z', false),
      rule('Goal D', '2026-11-19T11:00:00.000Z'),
      // A rule whose goal has no time set: on, but nothing to count down to.
      { name: `${PORTAL}.goalE`, goal: 'Goal E', time: null, nextStart: null, on: true },
    ]
    const t = setup({ 'hue.lights': () => ({ choices: lit }), 'nudges.list': () => ({ rules }) })
    const due = async (now: Date) => {
      const v = await t.plugin.glance?.('next', t.at(now).ctx)
      return v === null || v === undefined ? null : DuePayload.parse(v)
    }
    // The nearest rule that is on and still ahead: not the switched-off one, not one passed.
    expect(await due(THU)).toEqual({
      title: 'Goal A',
      at: '2026-11-19T14:00:00.000Z',
      state: 'Armed',
    })
    // A light red: the answer is what is red, as before.
    await t.start(B, '2026-11-19', '11:40:00')
    lit = [{ ...lamp, locked: true }]
    const later = new Date(THU.getTime() + 61_000)
    expect((await due(later))?.state).toBe('Red')
    // No rule on, or no rule at all: nothing.
    lit = [{ ...lamp, locked: false }]
    const after = new Date(later.getTime() + 61_000)
    rules = [rule('Goal B', '2026-11-19T13:00:00.000Z', false)]
    expect(await due(after)).toBeNull()
    rules = []
    expect(await due(after)).toBeNull()
    // An older core without the action: nothing, as before.
    const old = setup({ 'hue.lights': () => ({ choices: lit }) })
    expect(await old.plugin.glance?.('next', old.at(THU).ctx)).toBeNull()
  })

  it('says Paused while core’s rules are paused, counts down to nothing, and reads again on the news (ADR-0097)', async () => {
    const since = '2026-11-18T20:00:00.000Z'
    let paused: { since: string } | null = { since }
    const nextStart = '2026-11-19T14:00:00.000Z'
    const rules = [{ name: A, goal: 'Goal A', time: '14:00', nextStart, on: true }]
    const t = setup({ 'nudges.list': () => ({ rules, paused }) })
    expect((await t.scoreAt()).paused).toEqual({ since })
    // The line shows from the first day, before any run has counted; nothing is armed.
    expect(LinePayload.parse(await t.plugin.glance?.('line', t.at(THU).ctx))).toEqual({
      value: 'Paused',
      state: 'no light turns red',
      tone: 'neutral',
    })
    expect(await t.plugin.glance?.('next', t.at(THU).ctx)).toBeNull()
    // Core's news of a change has the widget read again; resumed, the rule counts down again.
    const news = await t.send('core.lockPauseChanged', { paused: false, at: THU.toISOString() })
    expect(news.map((e) => e.topic)).toEqual(['red-light.updated'])
    paused = null
    expect((await t.scoreAt()).paused).toBeNull()
    expect(DuePayload.parse(await t.plugin.glance?.('next', t.at(THU).ctx))).toMatchObject({
      title: 'Goal A',
      at: nextStart,
      state: 'Armed',
    })
    // A core that doesn't answer the list: nothing is known to be paused.
    expect((await setup().scoreAt()).paused).toBeNull()
  })

  it('offers its due view: what is red and since when, and nothing while no light is red (#701)', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let lit = [{ ...lamp, locked: false }]
    const t = setup({ 'hue.lights': () => ({ choices: lit }) })
    const due = async (now: Date) => {
      const v = await t.plugin.glance?.('next', t.at(now).ctx)
      return v === null || v === undefined ? null : DuePayload.parse(v)
    }
    expect(await due(THU)).toBeNull()
    // A goal whose time passed with no light held is overdue, not red: no item.
    await t.start(B, '2026-11-19', '11:40:00')
    expect(await due(THU)).toBeNull()
    // The lights portal holds the lamp (read again after its minute): red since the run began.
    lit = [{ ...lamp, locked: true }]
    const later = new Date(THU.getTime() + 61_000)
    expect(await due(later)).toEqual({
      title: 'Example Lamp is red',
      at: '2026-11-19T11:40:00.000Z',
      state: 'Red',
    })
    lit = [
      { ...lamp, locked: true },
      { ...lamp, id: '12', label: 'Example Strip', locked: true },
    ]
    expect((await due(new Date(later.getTime() + 61_000)))?.title).toBe('2 lights are red')
    // Released: nothing again.
    lit = [{ ...lamp, locked: false }]
    expect(await due(new Date(later.getTime() + 122_000))).toBeNull()

    // The lights portal can't be read: the run stands in, and the title names no light.
    const blind = setup({
      'hue.lights': () => {
        throw new Error('no bridge')
      },
    })
    await blind.start(B, '2026-11-19', '11:40:00')
    expect(DuePayload.parse(await blind.plugin.glance?.('next', blind.at(THU).ctx))).toEqual({
      title: 'A light is red',
      at: '2026-11-19T11:40:00.000Z',
      state: 'Red',
    })
  })

  it('answers without the lights portal when it is slow, and takes its answer when it lands', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    // A bridge slower than a glance view's whole second: the read lands only when let go.
    let land = (): void => undefined
    let asked = 0
    let lit = true
    const t = setup({
      'hue.lights': async () => {
        asked++
        await new Promise<void>((resolve) => {
          land = resolve
        })
        return { choices: [{ ...lamp, locked: lit }] }
      },
    })
    await t.start(B, '2026-11-19', '11:40:00')
    const f = t.at(THU)
    const started = Date.now()
    // The line and the due view together share one read, and neither waits it out: the open run
    // stands in, so the rail says red, never "Not responding".
    const [line, due] = await Promise.all([
      t.plugin.glance?.('line', f.ctx),
      t.plugin.glance?.('next', f.ctx),
    ])
    expect(Date.now() - started).toBeLessThan(GLANCE_TIMEOUT_MS)
    expect(asked).toBe(1)
    expect(LinePayload.parse(line)).toMatchObject({ tone: 'bad' })
    expect(DuePayload.parse(due).title).toBe('A light is red')
    // The answer lands: the next view names the lamp with no second read.
    land()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(DuePayload.parse(await t.plugin.glance?.('next', f.ctx)).title).toBe(
      'Example Lamp is red',
    )
    expect(asked).toBe(1)

    // A read begun before a lock change is out of date when it lands: after the change a new
    // one is asked, and the old one's answer (still "held") is never believed.
    const later = t.at(new Date(THU.getTime() + 61_000))
    const slow = t.plugin.glance?.('next', later.ctx)
    await vi.waitFor(() => {
      expect(asked).toBe(2)
    })
    const old = land
    await t.send('hue.lockChanged', {
      roomId: '7',
      locked: false,
      at: '2026-11-19T12:01:00.000Z',
    })
    await slow
    old()
    await new Promise((resolve) => setTimeout(resolve, 0))
    lit = false
    const after = t.plugin.glance?.('next', later.ctx)
    await vi.waitFor(() => {
      expect(asked).toBe(3)
    })
    land()
    expect(await after).toBeNull()
  })

  it('keeps nothing from a read its caller cut off, so the next score asks again', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let asked = 0
    const cut = new AbortController()
    const t = setup({
      'hue.lights': () => {
        asked++
        // The first read ends as core ends it at its caller's deadline; the second answers.
        if (asked === 1) {
          cut.abort()
          throw new Error('aborted')
        }
        return { choices: [{ ...lamp, locked: true }] }
      },
    })
    await t.start(B, '2026-11-19', '11:40:00')
    const f = t.at(THU)
    const first = await t.plugin.glance?.('next', { ...f.ctx, signal: cut.signal })
    expect(DuePayload.parse(first).title).toBe('A light is red')
    // Not kept for ten seconds as a bridge that can't be read is: asked again at once.
    expect(DuePayload.parse(await t.plugin.glance?.('next', f.ctx)).title).toBe(
      'Example Lamp is red',
    )
    expect(asked).toBe(2)
  })

  it('marks a day red only while a light is held, and a run whose end was lost as failed (#685)', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let locked = false
    const t = setup({ 'hue.lights': () => ({ choices: [{ ...lamp, locked }] }) })
    const mark = (s: Score, day: string) => s.days.find((d) => d.day === day)?.mark
    // A run left open since yesterday morning: over a day, so its end was lost.
    await t.start(A, '2026-11-18', '09:00:00')
    // Today's run started, and its lock step was skipped (the lock action at Ask): no light held.
    await t.start(B, '2026-11-19', '09:00:00')
    const skipped = await t.scoreAt()
    expect(skipped.red).toBeNull()
    expect(mark(skipped, '2026-11-19')).toBe('none')
    expect(mark(skipped, '2026-11-18')).toBe('failed')
    expect(skipped.recent).toEqual([
      { day: '2026-11-18', nudge: A, outcome: 'failed', redSeconds: null },
    ])
    // The line says the goal is overdue, never a red light (#673).
    const { ctx } = t.at(THU)
    expect(LinePayload.parse(await t.plugin.glance?.('line', ctx))).toMatchObject({
      value: 'Overdue',
    })
    // The lights portal holds the lamp (read again after its minute): today is red.
    locked = true
    const held = await t.scoreAt(new Date(THU.getTime() + 61_000))
    expect(held.red).not.toBeNull()
    expect(mark(held, '2026-11-19')).toBe('red')
  })

  it('counts an open run in none, and once it is older than a day, as failed with no time', async () => {
    const t = setup()
    await t.start(B, '2026-11-19', '11:40:00')
    expect((await t.scoreAt()).last7).toMatchObject({ dodged: 0, late: 0, failed: 0 })
    const later = await t.scoreAt(new Date('2026-11-20T12:00:00.000Z'))
    expect(later.red).toBeNull()
    expect(later.last7).toMatchObject({ failed: 1, lateSeconds: null })
    expect(later.recent).toEqual([
      { day: '2026-11-19', nudge: B, outcome: 'failed', redSeconds: null },
    ])
  })

  it('gives the line and the daily line their words', async () => {
    const t = setup()
    await twoWeeks(t)
    const { ctx } = t.at(THU)
    const line = async (now: Date) =>
      LinePayload.parse(await t.plugin.glance?.('line', t.at(now).ctx))
    expect(await line(THU)).toEqual({ value: 'Red light · 12 min', state: '', tone: 'bad' })
    await t.end(B, '2026-11-19', 'acted', 720)
    expect(await line(THU)).toEqual({
      value: '3 dodged · 2 late · 1 failed',
      state: 'last 7 days',
      tone: 'neutral',
    })
    // Two weeks on, nothing came due in the period.
    expect(await line(new Date('2026-12-03T12:00:00.000Z'))).toEqual({
      value: 'Nothing came due',
      state: 'last 7 days',
      tone: 'neutral',
    })
    expect(await t.plugin.knows?.dailyLine('2026-11-17', ctx)).toBe(
      'Red lights: 1 dodged, 1 late, 0 failed, red for 5 min.',
    )
    expect(await t.plugin.knows?.dailyLine('2026-11-18', ctx)).toBe(
      'Red lights: 0 dodged, 0 late, 1 failed, red for 2 min.',
    )
    expect(await t.plugin.knows?.dailyLine('2026-11-16', ctx)).toBe(
      'Red lights: 1 dodged, 0 late, 0 failed.',
    )
  })
})
