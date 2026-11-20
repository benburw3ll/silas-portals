// Red Light on the server (#491), with synthetic nudges of an invented portal and synthetic days.
import { DuePayload, LinePayload } from '@silas/sdk'
import { fakeContext, fakeEvent } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { score, Score } from '../contract.ts'
import { redLightPlugin } from '../server/index.ts'
import { RECORD_MEASURE, recordWeekOf, type Run } from '../server/score.ts'

const PORTAL = 'example-portal'
const A = 'example-portal.goalA'
const B = 'example-portal.goalB'
/** Thursday of the week from Monday 2026-11-16, at noon UTC. */
const THU = new Date('2026-11-19T12:00:00.000Z')

function setup(calls?: Record<string, () => unknown>) {
  const plugin = redLightPlugin()
  const db = testDb(plugin.migrations)
  const at = (now: Date) =>
    fakeContext({ now, db, owner: { timeZone: 'UTC' }, ...(calls === undefined ? {} : { calls }) })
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

/** Last week: 690 red seconds; this week: three dodges, a fix, a give-up and one still open. */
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

  it('scores this week and last from synthetic nudge events', async () => {
    const t = setup()
    await twoWeeks(t)
    const s = await t.scoreAt()
    expect(s).toMatchObject({
      week: '2026-11-16',
      dodged: 3,
      fixed: 1,
      gaveUp: 1,
      fastestFixSeconds: 300,
      redMinutes: 7,
      lastWeekRedMinutes: 12,
      cleanWeeks: 0,
      red: { since: '2026-11-19T11:48:00.000Z', open: true, nudges: [B] },
    })
    expect(s.bulbs.map((b) => b.bulb)).toEqual([
      'warm', // a dodge, no red
      'red', // fixed after 5 minutes
      'red', // given up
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

  it('changes nothing for events whose lock is off', async () => {
    const t = setup()
    await twoWeeks(t, false)
    expect(await t.dodge(B, '2026-11-20', false)).toEqual([]) // and nothing is announced
    const s = await t.scoreAt()
    expect(s).toMatchObject({
      dodged: 0,
      fixed: 0,
      gaveUp: 0,
      fastestFixSeconds: null,
      redMinutes: 0,
      lastWeekRedMinutes: 0,
      red: null,
    })
    expect(s.bulbs.every((b) => b.bulb === 'grey')).toBe(true)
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
      dodged: 1,
      fixed: 1,
      gaveUp: 0,
      redMinutes: 4,
      red: null,
    })
  })

  it('counts a clean week only once it has finished, with at least three warm days', async () => {
    const t = setup()
    // The week of 2026-11-09: two warm days only.
    await t.dodge(A, '2026-11-09')
    await t.dodge(A, '2026-11-10')
    // This week: three warm days; a fix with no red seconds doesn't turn its day red.
    await t.dodge(A, '2026-11-16')
    await t.dodge(A, '2026-11-17')
    await t.dodge(A, '2026-11-18')
    await t.end(B, '2026-11-18', 'acted', 0)
    expect((await t.scoreAt()).cleanWeeks).toBe(0)
    const nextMonday = new Date('2026-11-23T08:00:00.000Z')
    expect((await t.scoreAt(nextMonday)).cleanWeeks).toBe(1)
    // A red day spoils a week, however many are warm.
    await t.dodge(A, '2026-11-23', true)
    await t.dodge(A, '2026-11-24')
    await t.dodge(A, '2026-11-25')
    await t.end(A, '2026-11-26', 'expired', 30)
    expect((await t.scoreAt(new Date('2026-12-01T08:00:00.000Z'))).cleanWeeks).toBe(1)
  })

  it('takes the week in the owner’s time zone', async () => {
    const t = setup()
    const sundayUtc = new Date('2026-11-15T12:00:00.000Z') // Monday the 16th at UTC+14
    const { ctx } = fakeContext({
      now: sundayUtc,
      db: testDb(t.plugin.migrations),
      owner: { timeZone: 'Etc/GMT-14' },
    })
    expect(Score.parse(await t.action(score).run({}, ctx)).week).toBe('2026-11-16')
  })

  it('counts all time: turned off, dodged, red over 4 hours, the fastest fix and the record week', async () => {
    const t = setup()
    // The week of 2026-11-02: three dodges, a 45-second fix, a 5-hour fix, a 4-hour give-up.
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
    expect(await t.scoreAt(friday)).toMatchObject({
      fixedAllTime: 4,
      dodgedAllTime: 6,
      longRed: 1,
      fastestFixEverSeconds: 45,
      // Three dodges in both weeks: the earliest holds the record.
      recordWeek: { week: '2026-11-02', measure: 'dodged', count: 3 },
    })
    // All time whatever the week asked.
    expect((await t.scoreAt(friday, '2026-11-02')).dodgedAllTime).toBe(6)
    await t.end(A, '2026-11-20', 'acted', 4 * 3600 + 1)
    await t.dodge(B, '2026-11-21')
    expect(await t.scoreAt(friday)).toMatchObject({
      fixedAllTime: 5,
      longRed: 2,
      recordWeek: { week: '2026-11-16', measure: 'dodged', count: 4 },
    })
  })

  it('picks the record week by RECORD_MEASURE alone', () => {
    const run = (day: string, outcome: Run['outcome']): Run => ({
      day,
      startedAt: null,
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
    const rule = (goal: string, nextStart: string, on = true) => ({
      name: `${PORTAL}.${goal.toLowerCase().replace(' ', '')}`,
      goal,
      time: nextStart.slice(11, 16),
      nextStart,
      on,
    })
    let rules = [
      rule('Goal C', '2026-11-19T18:00:00.000Z'),
      rule('Goal A', '2026-11-19T14:00:00.000Z'),
      rule('Goal B', '2026-11-19T13:00:00.000Z', false),
      rule('Goal D', '2026-11-19T11:00:00.000Z'),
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
    // No rule on: nothing.
    lit = [{ ...lamp, locked: false }]
    rules = [rule('Goal B', '2026-11-19T13:00:00.000Z', false)]
    expect(await due(new Date(later.getTime() + 61_000))).toBeNull()
    // An older core without the action: nothing, as before.
    const old = setup({ 'hue.lights': () => ({ choices: lit }) })
    expect(await old.plugin.glance?.('next', old.at(THU).ctx)).toBeNull()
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

  it('leaves today’s bulb unlit for an open run that holds no light, red only while one is held (#685)', async () => {
    const lamp = { id: '11', label: 'Example Lamp', room: null, kind: 'color', reachable: true }
    let locked = false
    const t = setup({ 'hue.lights': () => ({ choices: [{ ...lamp, locked }] }) })
    const bulb = (s: Score, day: string) => s.bulbs.find((b) => b.day === day)?.bulb
    // A run left open from yesterday (a lost end) keeps its day red, as before.
    await t.start(A, '2026-11-18', '13:00:00')
    // Today's run started, and its lock step was skipped (the lock action at Ask): no light held.
    await t.start(B, '2026-11-19', '09:00:00')
    const skipped = await t.scoreAt()
    expect(skipped.red).toBeNull()
    expect(bulb(skipped, '2026-11-19')).toBe('grey')
    expect(bulb(skipped, '2026-11-18')).toBe('red')
    // The line says the goal is overdue, never a red light (#673).
    const { ctx } = t.at(THU)
    expect(LinePayload.parse(await t.plugin.glance?.('line', ctx))).toMatchObject({
      value: 'Overdue',
    })
    // The lights portal holds the lamp (read again after its minute): today's bulb is red.
    locked = true
    const held = await t.scoreAt(new Date(THU.getTime() + 61_000))
    expect(held.red).not.toBeNull()
    expect(bulb(held, '2026-11-19')).toBe('red')
  })

  it('opens a run older than a day no more', async () => {
    const t = setup()
    await t.start(B, '2026-11-19', '11:40:00')
    const later = new Date('2026-11-20T12:00:00.000Z')
    expect((await t.scoreAt(later)).red).toBeNull()
  })

  it('gives the line and the daily line their shapes', async () => {
    const t = setup()
    await twoWeeks(t)
    const { ctx } = t.at(THU)
    expect(LinePayload.parse(await t.plugin.glance?.('line', ctx))).toEqual({
      value: 'Red light · 12 min',
      state: '',
      tone: 'bad',
    })
    await t.end(B, '2026-11-19', 'acted', 720)
    expect(LinePayload.parse(await t.plugin.glance?.('line', t.at(THU).ctx))).toEqual({
      value: '3 dodged · 19 red min',
      state: '',
      tone: 'neutral',
    })
    expect(await t.plugin.knows?.dailyLine('2026-11-17', ctx)).toBe(
      'Red lights: 1 dodged, 1 fixed, 5 minutes red.',
    )
    expect(await t.plugin.knows?.dailyLine('2026-11-16', ctx)).toBe(
      'Red lights: 1 dodged, 0 fixed, 0 minutes red.',
    )
  })
})
