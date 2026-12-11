// The weekly appearance check (#686): the draw, the ask, its answer by photo, its misses and the
// moment kept hidden. Synthetic data only: a made-up zone, hours and photos of random bytes.
import { ActionError, type AiRequest, type AlertStatus, type PluginContext } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { randomBytes } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { DEFAULT_APPEARANCE_PROMPT } from '../server/appearance-judge.ts'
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
/** A made-up judgement in the shape Claude answers. */
const verdict = (over: Record<string, unknown> = {}) => ({
  scores: { hair: 6.4, facial_hair: 12, skin: 8, clothes_fit: 0, overall: 7.2 },
  notes: ['Synthetic note one', 'Synthetic note two', 'three', 'four', 'five'],
  do_next: [
    { item: 'Synthetic item A', youtube_search: 'synthetic how-to (A)' },
    { item: 'Synthetic item B', youtube_search: '' },
    { item: 'Synthetic item C', youtube_search: '' },
    { item: 'Synthetic item D', youtube_search: 'd' },
  ],
  previous: [],
  learned: ['Synthetic look line one', ' Synthetic look line two '],
  ...over,
})
const jpeg = () => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...randomBytes(48)])

function harness(
  opts: {
    wants?: Record<string, unknown>
    random?: () => number
    status?: AlertStatus
    json?: (r: AiRequest) => unknown
  } = {},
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
  const requests: AiRequest[] = []
  const answer = opts.json
  const make = (now: Date): PluginContext => {
    const fake = fakeContext({
      now,
      db,
      blobs,
      wants,
      owner: { timeZone: TZ },
      log: { debug: log, info: log, warn: log, error: log },
      ...(answer === undefined
        ? {}
        : {
            json: (r: AiRequest) => {
              requests.push(r)
              return answer(r)
            },
          }),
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
    if (arg === null) return { arg, text: null, buttons: undefined }
    const reply = await handler.run(arg, p, ctx)
    return { arg, text: reply.text, buttons: reply.buttons }
  }
  /** `/physique <arg>` typed, or a button pressed. */
  const typed = async (arg: string, now: Date) => await command?.run(arg, make(now))
  const call = async (name: string, input: unknown, now: Date) => {
    const a = plugin.actions.find((x) => x.contract.name === name)
    if (a === undefined) throw new Error(name)
    return await a.run(a.contract.input.parse(input), make(now))
  }
  const dash = async (now: Date) => {
    const a = plugin.actions.find((x) => x.contract.name === 'physique.dashboard')
    return JSON.stringify(await a?.run({}, make(now)))
  }
  return {
    requests,
    typed,
    call,
    plugin,
    db,
    blobs,
    lines,
    raised,
    resolved,
    emitted,
    tick,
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
  it('draws and asks nothing while off or without hours', async () => {
    for (const wants of [
      { ...ON, appearanceCheck: false },
      { ...ON, appearanceUntil: null },
      { ...ON, appearanceFrom: '22:00', appearanceUntil: '10:00' },
    ]) {
      const h = harness({ wants })
      for (const now of hours) await h.tick(now)
      expect(await h.rows()).toEqual([])
      expect(h.raised).toEqual([])
    }
  })

  it('draws a moment inside the window, keeps it hidden, and asks at it', async () => {
    const h = harness()
    await h.tick(at(MONDAY, '08:00'))
    const [drawn] = await h.rows()
    expect(drawn).toMatchObject({ week: isoWeek(MONDAY), attempt: 1, state: 'drawn' })
    // 0.5 of 7 days of 12 hours: Thursday, 16:00.
    const due = new Date(drawn?.dueAt ?? '')
    expect(due).toEqual(at(day(3), '16:00'))

    // Nothing names it before it fires: not the dashboard, not a log line.
    const hidden = [due.toISOString(), drawn?.dueAt ?? '-', '16:00']
    const before = await h.dash(at(day(3), '15:59'))
    // A drawn check is in neither the latest nor the history (#688).
    expect((JSON.parse(before) as { appearance: unknown }).appearance).toEqual({
      on: true,
      windowSet: true,
      learned: [],
      latest: null,
      history: [],
    })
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
    const h = harness({ json: () => verdict() })
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))

    const checkin = await h.send('physique', at(day(3), '16:05'))
    expect(checkin.arg).toBe('')
    const answer = await h.send('', at(day(3), '16:06'))
    expect(answer.arg).toBe(`${APPEARANCE_ARG}1`)
    expect(answer.text).toMatch(/^Appearance check: \*\*7\/10\*\*/)
    const [row] = await h.rows()
    expect(row).toMatchObject({ state: 'answered', answeredAt: at(day(3), '16:06').toISOString() })
    expect(row?.photo).toMatch(/^appearance\/20261126-160600\.jpg$/)
    const kept = await h.db.select().from(files)
    expect(kept.map((f) => f.path)).toContain(row?.photo)
    expect(h.resolved).toEqual(['appearance:2026-W48:1'])

    // The ask is over: a bare photo is Photos' again (ADR-0041), a check-in only by its words.
    expect((await h.send('', at(day(3), '16:07'))).arg).toBeNull()
    expect((await h.send('check in', at(day(3), '16:07'))).arg).toBe('check in')
    expect((await h.send('what is this?', at(day(3), '16:08'))).arg).toBeNull()
  })

  it('misses an unanswered ask, asks once more, then misses the week; Not now counts', async () => {
    const h = harness()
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
    // A photo now is no answer: a bare one is left to Photos (ADR-0041).
    expect((await h.send('', new Date(due.getTime() + 60_000))).arg).toBeNull()
  })

  it('draws again when its day went by unasked, and a week that runs out is not asked', async () => {
    const h = harness({ random: () => 0 })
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

  it('takes a held-back ask back at once and keeps the moment drawn', async () => {
    const h = harness({ status: 'snoozed' })
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))
    expect(h.resolved).toEqual(['appearance:2026-W48:1'])
    expect((await h.rows())[0]).toMatchObject({ state: 'drawn' })
  })
})

describe('the appearance check judged (#687)', () => {
  /** The week's ask on Thursday 16:00, and its answer a minute later. */
  async function answered(h: ReturnType<typeof harness>, week = 0) {
    const monday = `2026-${week === 0 ? '11-23' : '11-30'}`
    const thursday = `2026-${week === 0 ? '11-26' : '12-03'}`
    await h.tick(at(monday, '08:00'))
    await h.tick(at(thursday, '16:00'))
    return await h.send('', at(thursday, '16:01'))
  }

  it('judges an answer once, saves it, and the next check marks last time’s items', async () => {
    let next: Record<string, unknown> = {}
    const h = harness({ json: () => verdict(next) })
    const first = await answered(h)
    expect(h.requests).toHaveLength(1)
    expect(first.text).toBe(
      [
        'Appearance check: **7/10**',
        'Hair 6 · Facial hair 10 · Skin 8 · Clothes fit 1',
        '',
        '**Do next**',
        '- Synthetic item A · [▶ how-to videos](https://www.youtube.com/results?search_query=synthetic+how-to+A)',
        '- Synthetic item B',
        '- Synthetic item C',
      ].join('\n'),
    )
    const [row] = await h.rows()
    expect(JSON.parse(row?.notes ?? '[]')).toHaveLength(4)
    expect(row?.judgedAt).not.toBeNull()

    // Silas reads what the judge saw and said, never the photo, with no AI call.
    const read = (await h.call('physique.appearanceChecks', {}, at('2026-11-26', '17:00'))) as {
      checks: Record<string, unknown>[]
    }
    expect(h.requests).toHaveLength(1)
    expect(read.checks).toHaveLength(1)
    expect(read.checks[0]).toMatchObject({
      weekOf: MONDAY,
      answeredOn: '2026-11-26',
      scores: { overall: 7, clothes_fit: 1 },
      notes: ['Synthetic note one', 'Synthetic note two', 'three', 'four'],
      doNext: [
        {
          item: 'Synthetic item A',
          youtube: 'https://www.youtube.com/results?search_query=synthetic+how-to+A',
        },
        { item: 'Synthetic item B', youtube: null },
        { item: 'Synthetic item C', youtube: null },
      ],
    })
    expect(JSON.stringify(read)).not.toContain('appearance/')

    next = {
      previous: [
        { number: 1, state: 'done', remark: 'Synthetic remark on A' },
        { number: 2, state: 'not_done', remark: ' ' },
        { number: 3, state: 'cant_tell', remark: 'Synthetic remark on C' },
        { number: 9, state: 'done', remark: 'Synthetic remark on nothing' },
      ],
    }
    const second = await answered(h, 1)
    const sent = JSON.stringify(h.requests[1]?.messages)
    expect(sent).toContain("Last time's items, judge each from this photo:\\n1. Synthetic item A")
    expect(second.text).toContain(
      [
        '**Last time**',
        '- ✅ Synthetic item A · Synthetic remark on A',
        '- ❌ Synthetic item B',
        '- ❔ Synthetic item C · Synthetic remark on C',
      ].join('\n'),
    )
    // No score, note or item reaches a log line.
    for (const secret of ['Synthetic', 'synthetic', '7.2', 'note one']) {
      expect(h.lines.join('\n')).not.toContain(secret)
    }
  })

  it('tells the judge what came before, and keeps what it learned about the look', async () => {
    let next: Record<string, unknown> = {}
    const h = harness({ json: () => verdict(next) })
    const images = (i: number) => {
      const content = h.requests[i]?.messages[0]?.content
      return content === undefined || typeof content === 'string'
        ? []
        : content.filter((c) => c.type === 'image')
    }
    const text = (i: number) => JSON.stringify(h.requests[i]?.messages)

    // The first check: one photo, nothing from before, and never posture or the photo itself.
    await answered(h)
    expect(images(0)).toHaveLength(1)
    expect(text(0)).not.toContain('earlier checks')
    expect(h.requests[0]?.system).toContain('Never score or advise on posture')
    expect(JSON.parse((await h.rows())[0]?.learned ?? '[]')).toEqual([
      'Synthetic look line one',
      'Synthetic look line two',
    ])

    // The second: last time's photo to compare with, its scores, its items and the lines learned.
    next = {
      previous: [{ number: 1, state: 'done', remark: 'Synthetic remark on A' }],
      do_next: [{ item: 'Synthetic item E', youtube_search: '' }],
      // No lines handed back: what was known stays.
      learned: [],
    }
    await answered(h, 1)
    expect(images(1)).toHaveLength(2)
    expect(text(1)).toContain('my photo from last time (2026-11-26)')
    expect(text(1)).toContain(
      'What you have learned about my look so far:\\n- Synthetic look line one\\n- Synthetic look line two',
    )
    expect(text(1)).toContain('I scored: hair 6, facial hair 10, skin 8, clothes fit 1, overall 7.')
    expect(text(1)).not.toContain('Items from the checks before that')
    const rows = await h.rows()
    expect(JSON.parse(rows.at(-1)?.learned ?? '[]')).toHaveLength(2)

    // Judged again: last time is still the first check, and its items' outcome now shows as
    // earlier history only from the check after.
    next = { learned: ['Synthetic look line three'] }
    await h.call('physique.judgeAppearance', { id: rows.at(-1)?.id }, at('2026-12-03', '17:00'))
    expect(text(2)).toContain('1. Synthetic item A')
    expect(text(2)).not.toContain('Synthetic item E')

    // What the widget and Silas get: the newest lines, and each last-time item's remark.
    const read = (await h.call('physique.appearanceChecks', {}, at('2026-12-03', '17:05'))) as {
      learned: string[]
      checks: { previous: unknown[] }[]
    }
    expect(read.learned).toEqual(['Synthetic look line three'])
    const dash = (await h.call('physique.dashboard', {}, at('2026-12-03', '17:05'))) as {
      appearance: { learned: string[] }
    }
    expect(dash.appearance.learned).toEqual(['Synthetic look line three'])
    for (const secret of ['Synthetic', 'look line']) {
      expect(h.lines.join('\n')).not.toContain(secret)
    }
  })

  it('shows the judge the items of the checks before last time, with how each went', async () => {
    const h = harness({ json: () => verdict() })
    await answered(h)
    // Two more judged checks, as rows: the harness's weeks end at the second.
    const [first] = await h.rows()
    if (first === undefined) throw new Error('setup')
    // The first check's row without its id, so each copy gets its own.
    const base = {
      attempt: first.attempt,
      dueAt: first.dueAt,
      askedAt: first.askedAt,
      answeredAt: first.answeredAt,
      state: first.state,
      photo: first.photo,
      scores: first.scores,
      notes: first.notes,
      watch: first.watch,
      judgedAt: first.judgedAt,
      model: first.model,
    }
    await h.db.insert(appearance).values([
      {
        ...base,
        week: '2026-W49',
        doNext: JSON.stringify(['Synthetic item F']),
        previous: JSON.stringify([
          { item: 'Synthetic item A', state: 'done', remark: 'Synthetic remark' },
          { item: 'Synthetic item B', state: 'not_done' },
        ]),
        learned: null,
      },
      { ...base, week: '2026-W50', scores: null, judgedAt: null, doNext: null, previous: null },
    ])
    await h.call('physique.judgeAppearance', { id: 3 }, at('2026-12-10', '12:00'))
    const sent = JSON.stringify(h.requests.at(-1)?.messages)
    expect(sent).toContain(
      'Items from the checks before that, with how each went (never give these again):\\n- Synthetic item A (done)\\n- Synthetic item B (not done)',
    )
    expect(sent).toContain("Last time's items, judge each from this photo:\\n1. Synthetic item F")
    // The lines come from the newest check that kept any.
    expect(sent).toContain('- Synthetic look line one')
  })

  it('judges a kept photo again on Judge again after a cap stopped it', async () => {
    let capped = true
    const h = harness({
      json: () => {
        if (capped) throw new ActionError('ai_cap_reached', 'Synthetic cap line.', 429)
        return verdict()
      },
    })
    await h.tick(at(MONDAY, '08:00'))
    await h.tick(at(day(3), '16:00'))
    const saved = await h.send('', at(day(3), '16:01'))
    expect(saved.text).toBe('⚠️ Synthetic cap line.')
    expect(saved.buttons).toEqual([[{ text: 'Judge again', command: '/physique look again' }]])
    expect((await h.rows())[0]).toMatchObject({ state: 'answered', scores: null })

    capped = false
    const again = await h.typed('look again', at(day(3), '16:02'))
    expect(again?.text).toMatch(/^Appearance check: \*\*7\/10\*\*/)
    // The capped try and the press: no call of its own on "look".
    expect(h.requests).toHaveLength(2)
    expect((await h.typed('look', at(day(3), '16:03')))?.text).toBe(again?.text)
    expect(h.requests).toHaveLength(2)
  })

  it('keeps the photo with no scores when a cap or a refusal stops the call', async () => {
    for (const [code, line] of [
      ['ai_cap_reached', '⚠️ Synthetic cap line.'],
      ['ai_declined', 'Claude declined to judge this photo.'],
    ] as const) {
      const h = harness({
        json: () => {
          throw new ActionError(code, 'Synthetic cap line.', 429)
        },
      })
      const reply = await answered(h)
      expect(reply.text).toBe(line)
      expect(reply.buttons).toEqual([[{ text: 'Judge again', command: '/physique look again' }]])
      expect((await h.rows())[0]).toMatchObject({ state: 'answered', scores: null })
      expect((await h.rows())[0]?.photo).toMatch(/^appearance\//)
    }
  })

  it('judges with the owner’s prompt when one is saved, else the built-in one', async () => {
    const h = harness({ json: () => verdict() })
    await answered(h)
    expect(h.requests[0]?.system).toContain(DEFAULT_APPEARANCE_PROMPT)
    await h.call(
      'physique.setAppearancePrompt',
      { prompt: 'Synthetic owner prompt.' },
      at(day(3), '17:00'),
    )
    const out = await h.call('physique.judgeAppearance', { id: 1 }, at(day(3), '17:01'))
    expect(out).toMatchObject({ overall: 7, doNext: 3 })
    expect(h.requests[1]?.system).toMatch(/^Synthetic owner prompt\./)
    await expect(
      h.call('physique.judgeAppearance', { id: 99 }, at(day(3), '17:02')),
    ).rejects.toMatchObject({
      code: 'not_answered',
    })
  })
})
