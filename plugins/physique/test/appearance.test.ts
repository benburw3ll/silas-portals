// The weekly appearance check (#686): the draw, the ask, its answer by photo, its misses and the
// moment kept hidden. Synthetic data only: a made-up zone, hours and photos of random bytes.
import type { AlertStatus, PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { isoWeek, localMoment } from '../server/appearance.ts'
import { APPEARANCE_ARG, physiquePlugin } from '../server/index.ts'
import { appearance, files } from '../server/schema.ts'

const TZ = 'Europe/Berlin'
/** A Monday, 08:00 in TZ: the start of week 2026-W48. */
const MONDAY = '2026-11-23'
const at = (day: string, hhmm: string) => {
  const [h = 0, m = 0] = hhmm.split(':').map(Number)
  return localMoment(day, h * 60 + m, TZ)
}
const day = (n: number) => `2026-11-${String(23 + n)}`
const ON = {
  appearanceCheck: true,
  appearanceFrom: '10:00',
  appearanceUntil: '22:00',
  appearanceAnswerMinutes: null,
}
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])

function harness(
  opts: { wants?: Record<string, unknown>; random?: () => number; status?: AlertStatus } = {},
) {
  const plugin = physiquePlugin({ random: opts.random ?? (() => 0.5) })
  const db = testDb(plugin.migrations)
  const blobs = new Map<string, Uint8Array>()
  const lines: string[] = []
  const log = (obj: object, msg?: string) => {
    lines.push(JSON.stringify({ obj, msg }))
  }
  const raised: { key: string; text: string }[] = []
  const resolved: string[] = []
  const emitted: { topic: string; payload: unknown }[] = []
  const wants = opts.wants ?? ON
  const make = (now: Date): PluginContext => {
    const fake = fakeContext({
      now,
      db,
      blobs,
      wants,
      owner: { timeZone: TZ },
      log: { debug: log, info: log, warn: log, error: log },
    })
    return {
      ...fake.ctx,
      emit: (event, payload) => {
        fake.ctx.emit(event, payload)
        emitted.push(fake.emitted.at(-1) ?? { topic: '', payload: null })
      },
      // One record across the contexts of a moving clock.
      alerts: {
        raise: (_alert, key, message) => {
          const status = opts.status ?? 'sent'
          if (status === 'sent') raised.push({ key, text: message.text })
          return Promise.resolve(status)
        },
        resolve: (_alert, key) => {
          resolved.push(key)
          return Promise.resolve(true)
        },
        options: async (alert) => await fake.ctx.alerts.options(alert),
      },
    }
  }
  const job = plugin.jobs.find((j) => j.name === 'physique.appearance')
  const command = plugin.commands.find((c) => c.command === 'physique')
  const handler = command?.photo
  const alert = plugin.alerts.find((a) => a.name === 'physique.appearanceAsk')
  if (job === undefined || handler === undefined || alert === undefined) throw new Error('setup')
  const tick = async (now: Date) => {
    await job.run({ ...make(now), scheduledFor: now })
  }
  const consent = async (now = at(MONDAY, '08:00')) => {
    const a = plugin.actions.find((x) => x.contract.name === 'physique.consent')
    await a?.run({ given: true }, make(now))
  }
  const rows = async () => await db.select().from(appearance).orderBy(appearance.id)
  const photo = (caption: string) => ({
    mediaType: 'image/jpeg' as const,
    data: jpeg(),
    width: 800,
    height: 600,
    caption,
  })
  /** A photo sent at `now`, claimed and run as core does. */
  const send = async (caption: string, now: Date) => {
    const ctx = make(now)
    const p = photo(caption)
    const arg = await handler.claim(p, ctx)
    if (arg === null) return { arg, text: null }
    return { arg, text: (await handler.run(arg, p, ctx)).text }
  }
  const dash = async (now: Date) => {
    const a = plugin.actions.find((x) => x.contract.name === 'physique.dashboard')
    return JSON.stringify(await a?.run({}, make(now)))
  }
  return {
    plugin,
    db,
    blobs,
    lines,
    raised,
    resolved,
    emitted,
    tick,
    consent,
    rows,
    send,
    dash,
    alert,
    make,
  }
}

/** Every hour of the week from Monday 08:00. */
const hours = Array.from(
  { length: 7 * 24 },
  (_, i) => new Date(at(MONDAY, '08:00').getTime() + i * 3_600_000),
)

describe('the appearance check (#686)', () => {
  it('draws and asks nothing while off, without hours, or without consent', async () => {
    for (const [wants, consent] of [
      [{ ...ON, appearanceCheck: false }, true],
      [{ ...ON, appearanceUntil: null }, true],
      [{ ...ON, appearanceFrom: '22:00', appearanceUntil: '10:00' }, true],
      [ON, false],
    ] as const) {
      const h = harness({ wants })
      if (consent) await h.consent()
      for (const now of hours) await h.tick(now)
      expect(await h.rows()).toEqual([])
      expect(h.raised).toEqual([])
    }
  })

  it('draws a moment inside the window, keeps it hidden, and asks at it', async () => {
    const h = harness()
    await h.consent()
    await h.tick(at(MONDAY, '08:00'))
    const [drawn] = await h.rows()
    expect(drawn).toMatchObject({ week: isoWeek(MONDAY), attempt: 1, state: 'drawn' })
    // 0.5 of 7 days of 12 hours: Thursday, 16:00.
    const due = new Date(drawn?.dueAt ?? '')
    expect(due).toEqual(at(day(3), '16:00'))

    // Nothing names it before it fires: not the dashboard, not a log line.
    const hidden = [due.toISOString(), drawn?.dueAt ?? '-', '16:00']
    const before = await h.dash(at(day(3), '15:59'))
    await h.tick(at(day(3), '15:59'))
    for (const s of hidden) {
      expect(before).not.toContain(s)
      expect(h.lines.join('\n')).not.toContain(s)
    }
    expect(h.raised).toEqual([])

    await h.tick(at(day(3), '16:00'))
    expect(h.raised).toEqual([
      {
        key: 'appearance:2026-W48:1',
        text: 'Appearance check: send a photo of yourself now, as you are. You have 30 minutes.',
      },
    ])
    expect((await h.rows())[0]).toMatchObject({ state: 'asked' })
    expect(h.emitted.find((e) => e.topic === 'physique.appearanceChecked')?.payload).toEqual({
      weekOf: MONDAY,
      attempt: 1,
      state: 'asked',
      askedAt: at(day(3), '16:00').toISOString(),
      answeredAt: null,
      at: at(day(3), '16:00').toISOString(),
    })
  })

  it('takes a bare photo during the ask as its answer; "physique" stays a check-in', async () => {
    const h = harness()
    await h.consent()
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))

    const checkin = await h.send('physique', at(day(3), '16:05'))
    expect(checkin.arg).toBe('')
    const answer = await h.send('', at(day(3), '16:06'))
    expect(answer.arg).toBe(`${APPEARANCE_ARG}1`)
    expect(answer.text).toBe('Saved for this week’s appearance check.')
    const [row] = await h.rows()
    expect(row).toMatchObject({ state: 'answered', answeredAt: at(day(3), '16:06').toISOString() })
    expect(row?.photo).toMatch(/^appearance\/20261126-160600\.jpg$/)
    const kept = await h.db.select().from(files)
    expect(kept.map((f) => f.path)).toContain(row?.photo)
    expect(h.resolved).toEqual(['appearance:2026-W48:1'])

    // The ask is over: a bare photo is a check-in photo again (#746).
    expect((await h.send('', at(day(3), '16:07'))).arg).toBe('')
    expect((await h.send('what is this?', at(day(3), '16:08'))).arg).toBeNull()
  })

  it('misses an unanswered ask, asks once more, then misses the week; Not now counts', async () => {
    const h = harness()
    await h.consent()
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))
    // Past its 30 minutes: missed, and a second moment at least an hour on.
    await h.tick(at(day(3), '16:30'))
    const [first, second] = await h.rows()
    expect(first).toMatchObject({ attempt: 1, state: 'missed' })
    expect(second).toMatchObject({ attempt: 2, state: 'drawn' })
    const due = new Date(second?.dueAt ?? '')
    expect(due.getTime()).toBeGreaterThanOrEqual(at(day(3), '17:30').getTime())
    expect(h.resolved).toEqual(['appearance:2026-W48:1'])

    await h.tick(due)
    expect(h.raised.map((r) => r.key)).toEqual(['appearance:2026-W48:1', 'appearance:2026-W48:2'])
    const answer = await h.alert.onButton(
      { key: 'appearance:2026-W48:2', button: 'notnow' },
      h.make(due),
    )
    expect(answer).toEqual({
      text: 'Not now. This week’s appearance check is missed.',
      resolve: true,
    })
    expect((await h.rows()).map((r) => r.state)).toEqual(['missed', 'missed'])
    // A photo now is no answer: a bare one is a check-in photo.
    expect((await h.send('', new Date(due.getTime() + 60_000))).arg).toBe('')
  })

  it('draws again when its day went by unasked, and a week that runs out is not asked', async () => {
    const h = harness({ random: () => 0 })
    await h.consent()
    await h.tick(at(MONDAY, '08:00'))
    expect(new Date((await h.rows())[0]?.dueAt ?? '')).toEqual(at(MONDAY, '10:00'))
    // The hub was off all Monday: the next run draws in the days left.
    await h.tick(at(MONDAY, '23:00'))
    const [row] = await h.rows()
    expect(row).toMatchObject({ state: 'drawn', attempt: 1 })
    expect(new Date(row?.dueAt ?? '')).toEqual(at(day(1), '10:00'))
    expect(h.raised).toEqual([])

    // Off until Sunday night: nothing left in the week.
    await h.tick(at(day(6), '22:30'))
    expect((await h.rows())[0]).toMatchObject({ state: 'not_asked' })
    expect(h.raised).toEqual([])
  })

  it('takes a quiet-hours hold back at once and keeps the moment drawn', async () => {
    const h = harness({ status: 'snoozed' })
    await h.consent()
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))
    expect(h.resolved).toEqual(['appearance:2026-W48:1'])
    expect((await h.rows())[0]).toMatchObject({ state: 'drawn' })
  })
})
