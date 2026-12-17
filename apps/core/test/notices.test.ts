// What Silas notices, end to end (ADR-0095): the nightly look over invented portals' timelines,
// what it keeps, what the owner's answers and consent leave out, and the doors that read it. The
// rules themselves are in notices-find.test.ts. The clock is a fixed day in UTC.
import {
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
} from '@silas/sdk'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { NOTICED_ACTION } from '../src/assistant/prompt.ts'
import { migrate } from '../src/db/migrate.ts'
import { openDatabase } from '../src/db/client.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { notices as table, nudgeOutcomes, timelineMetrics } from '../src/db/schema/core.ts'
import { coreJobs } from '../src/jobs/core-jobs.ts'
import { noticesList, briefPreview, reportSwitch } from '../src/ops/coach.ts'
import { addDays } from '../src/time.ts'
import { silentLogger, tempHome, testApp, testConfig, type TestApp } from './helpers.ts'

/** Yesterday, the last whole day, is a Saturday. */
const NOW = new Date('2030-06-02T06:00:00Z')
const TO = '2030-06-01'
const DAY = 86_400_000
const inDays = (n: number) => new Date(NOW.getTime() + n * DAY)

/** An invented portal: glow, which weekends change, a fizz per gum, and a goal it can judge. */
const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Zorb Lab',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      knows: {
        data: [
          {
            name: 'zorb.glow',
            kind: 'metric',
            about: 'The glow of a day',
            unit: 'percent',
            granularity: 'day',
            class: 'health',
            readBy: [],
            notice: { label: 'glow', role: 'both', better: 'higher' },
          },
          {
            name: 'zorb.fizz',
            kind: 'metric',
            about: 'Fizzes a day, by gum',
            unit: 'count',
            granularity: 'day',
            class: 'general',
            readBy: [],
            notice: { label: 'fizzes', role: 'lever' },
          },
        ],
      },
      wants: z.object({
        hums: z.int().nullable().default(null).describe('Hums a day'),
      }),
      nudges: [
        {
          name: 'zorb.dust',
          title: 'Dust the orb',
          description: 'Asks once.',
          text: 'Time to dust.',
          resolveOn: { topic: 'zorb.dusted' },
          ladder: [{ kind: 'message', afterMinutes: 0 }],
        },
      ],
    }),
  }),
  events: [
    defineEvent({
      topic: 'zorb.dusted',
      description: 'The orb was dusted.',
      payload: z.object({}),
    }),
  ],
  knows: {
    dailyLine: () => null,
    // Met every day until two weeks ago, never since.
    met: (_goal, day) => day <= addDays(TO, -14),
    // One gum has a name; the other was deleted.
    subjectLabel: (_entry, subject) => (subject === 'g1' ? 'Zest gum' : null),
  },
})

/** An invented portal whose one want is its nudge's start time; `met` says "nothing due". */
const chime = definePlugin({
  manifest: defineManifest({
    id: 'chime',
    name: 'Chime Lab',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        ringAt: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Ring at'),
      }),
      nudges: [
        {
          name: 'chime.ring',
          title: 'Ring the chime',
          description: 'Rings once at the set time.',
          text: 'Ring.',
          startAt: { want: 'ringAt' },
          ladder: [{ kind: 'message', afterMinutes: 0 }],
        },
      ],
    }),
  }),
  knows: {
    dailyLine: () => null,
    met: (_goal, day) => day <= addDays(TO, -14),
  },
})

/** `n` days up to yesterday of one metric. */
async function metric(
  t: TestApp,
  name: string,
  n: number,
  value: (day: string, i: number) => number,
  subject = '',
) {
  const rows = Array.from({ length: n }, (_, i) => {
    const day = addDays(TO, i + 1 - n)
    return {
      portal: 'zorb',
      metric: name,
      subject,
      day,
      value: value(day, i),
      unit: name === 'glow' ? ('percent' as const) : ('count' as const),
      updatedAt: NOW.toISOString(),
    }
  })
  await t.db.orm.insert(timelineMetrics).values(rows)
}
const weekend = (day: string) => [0, 6].includes(new Date(day).getUTCDay())
const wobble = (i: number) => ((i * 7) % 5) - 2

/** A home where weekends halve the glow and one reminder is nearly always skipped. */
async function home(now: () => Date = () => NOW): Promise<TestApp> {
  const t = await testApp({ plugins: [zorb], now })
  await metric(t, 'glow', 84, (day, i) => (weekend(day) ? 40 : 80) + wobble(i))
  for (let i = 0; i < 25; i++) {
    const day = addDays(TO, -i)
    await t.db.orm.insert(nudgeOutcomes).values({
      name: 'zorb.dust',
      portal: 'zorb',
      day,
      weekday: 1,
      steps: 1,
      firstSentAt: `${day}T10:00:00.000Z`,
      outcome: 'ignored',
    })
  }
  await t.masters.update(zorb, { nudges: { 'zorb.dust': { on: true } } })
  await t.notices.run(NOW)
  return t
}
const kinds = (all: readonly { kind: string }[]) => all.map((n) => n.kind)
const rows = async (t: TestApp) => await t.db.orm.select().from(table)

describe('the nightly look', () => {
  it('keeps what passes the bar, changes nothing on a rerun, and marks what no longer holds', async () => {
    const t = await home()
    const { notices } = await t.notices.list()
    expect(kinds(notices)).toEqual(['reminder-ignored', 'weekday'])
    expect(notices[1]?.text).toMatch(
      /^Your glow averaged \d+% on weekends and \d+% on weekdays, over 1\d weeks\.$/,
    )
    const kept = await rows(t)
    // Ids and numbers only: no reminder's, portal's or habit's name is stored.
    expect(JSON.stringify(kept)).not.toMatch(/Dust the orb|Zorb Lab|glow averaged/)
    await t.notices.run(NOW)
    expect(await rows(t)).toEqual(kept)
    await t.masters.update(zorb, { nudges: { 'zorb.dust': { on: false } } })
    await t.notices.run(inDays(1))
    expect(kinds((await t.notices.list()).notices)).toEqual(['weekday'])
    expect((await rows(t)).find((r) => r.kind === 'reminder-ignored')?.gone).toBe('2030-06-02')
    // No AI, and nothing sent.
    expect(t.fakeAi.requests).toHaveLength(0)
    expect(t.fakeTelegram.calls).toHaveLength(0)
  })

  it('asks the portals to judge their goals and name their subjects; a deleted one is left out', async () => {
    const t = await testApp({ plugins: [zorb], now: () => NOW })
    await t.masters.update(zorb, { wants: { hums: 3 } })
    await metric(t, 'fizz', 60, (_day, i) => i % 4, 'g1')
    await metric(t, 'fizz', 60, (_day, i) => i % 3, 'gone')
    const facts = await t.notices.gather(NOW)
    expect(facts.signals.map((s) => [s.entry, s.subject])).toEqual([['zorb.fizz', 'g1']])
    await t.notices.run(NOW)
    expect((await t.notices.list()).notices.map((n) => n.text)).toEqual([
      '“Hums a day” (Zorb Lab) was met on 0 of the last 14 days, against 42 of the 42 before.',
    ])
  })

  it('counts a dismissed run as ignored only when the owner pressed it (#1492)', async () => {
    const t = await testApp({ plugins: [zorb], now: () => NOW })
    await t.masters.update(zorb, { nudges: { 'zorb.dust': { on: true } } })
    for (let i = 0; i < 20; i++) {
      const day = addDays(TO, -i)
      await t.db.orm.insert(nudgeOutcomes).values({
        name: 'zorb.dust',
        portal: 'zorb',
        day,
        weekday: 1,
        steps: 1,
        firstSentAt: `${day}T10:00:00.000Z`,
        // The portal closed 19 days (#1216); one was acted on.
        outcome: i === 0 ? 'acted' : 'dismissed',
        resolvedBy: i === 0 ? 'event' : null,
      })
    }
    await t.notices.run(NOW)
    expect(kinds((await t.notices.list()).notices)).toEqual([])
    await t.db.orm
      .update(nudgeOutcomes)
      .set({ resolvedBy: 'button' })
      .where(eq(nudgeOutcomes.outcome, 'dismissed'))
    await t.notices.run(NOW)
    expect(kinds((await t.notices.list()).notices)).toEqual(['reminder-ignored'])
  })

  it("asks no goal of a want that is only a nudge's start time (#1492)", async () => {
    const t = await testApp({ plugins: [chime], now: () => NOW })
    await t.masters.update(chime, { wants: { ringAt: '09:00' } })
    expect((await t.notices.gather(NOW)).goals).toEqual([])
    await t.notices.run(NOW)
    expect((await t.notices.list()).notices).toEqual([])
  })

  it('is the job core.notices: nightly, caught up, and only there with something to look with', async () => {
    const t = await home()
    const ran: Date[] = []
    const job = (notices?: { run: (at: Date) => Promise<unknown> }) =>
      coreJobs({
        db: t.db,
        log: silentLogger(),
        timeZone: () => 'UTC',
        now: () => NOW,
        ...(notices === undefined ? {} : { notices }),
      } as unknown as Parameters<typeof coreJobs>[0]).find((j) => j.name === 'core.notices')
    expect(job()).toBeUndefined()
    const made = job({ run: (at) => Promise.resolve(ran.push(at)) })
    expect(made).toMatchObject({ schedule: '40 5 * * *', catchUp: true })
    await made?.run(new AbortController().signal, NOW)
    expect(ran).toEqual([NOW])
  })
})

describe('what Silas may say', () => {
  it('leaves out Not useful for good, rests a kind after two, and takes both back', async () => {
    const t = await home()
    const other = {
      kind: 'weekday' as const,
      score: 1,
      strength: 'clear' as const,
      first: TO,
      last: TO,
    }
    await t.db.orm.insert(table).values({
      ...other,
      key: 'weekday:zorb.fizz/g1',
      facts: {
        kind: 'weekday',
        metric: { entry: 'zorb.fizz', subject: 'g1' },
        weekdays: { n: 40, mean: 2 },
        weekends: { n: 16, mean: 5 },
        weeks: 8,
      },
    })
    const ids = (await t.notices.list()).notices.filter((n) => n.kind === 'weekday')
    const post = (id: number, answer: unknown) =>
      t.call('POST', `/v1/coach/notices/${String(id)}`, { token: t.admin, body: { answer } })
    expect((await post(9999, 'not-useful')).status).toBe(404)
    expect((await post(ids[0]?.id ?? 0, 'meh')).status).toBe(400)
    await post(ids[0]?.id ?? 0, 'not-useful')
    expect(kinds(await t.notices.tellable())).toEqual(['reminder-ignored', 'weekday'])
    const res = await post(ids[1]?.id ?? 0, 'not-useful')
    expect(await res.json()).toMatchObject({
      resting: [{ kind: 'weekday', until: '2030-08-31' }],
    })
    expect(kinds(await t.notices.tellable())).toEqual(['reminder-ignored'])
    // A new one of a resting kind waits too; after 90 days only the two themselves stay out.
    expect(await t.notices.resting(inDays(89))).toHaveLength(1)
    expect(await t.notices.resting(inDays(91))).toEqual([])
    await post(ids[0]?.id ?? 0, null)
    expect(await t.notices.resting()).toEqual([])
    expect(kinds(await t.notices.tellable())).toEqual(['reminder-ignored', 'weekday'])
    // The hub's alone.
    const widget = await t.tokens.create('widget:zorb', ['plugin:zorb'])
    expect((await t.call('GET', '/v1/coach/notices', { token: widget.token })).status).toBe(403)
  })

  it('keeps a class the owner holds back from the AI out of the chat and the report', async () => {
    const t = await home()
    await t.consent.store.set('health', 'ai', false)
    // The glow by its own class, and a reminder by the strictest class its portal holds.
    expect(kinds(await t.notices.tellable())).toEqual([])
    const told = await t.host.call(NOTICED_ACTION, {})
    expect(JSON.stringify(told)).not.toMatch(/glow|Dust/)
    expect(await t.brief.preview(NOW)).toMatchObject({ via: 'none', told: 0 })
    expect(t.fakeAi.requests).toHaveLength(0)
    // The hub still shows the owner everything.
    expect(kinds((await t.notices.list()).notices)).toContain('weekday')
  })

  it('answers a chat with the findings, or with what more days would let him compare', async () => {
    const t = await home()
    const out = await t.host.call(NOTICED_ACTION, {})
    expect(out).toMatchObject({
      ok: true,
      output: {
        notices: [
          {
            found: expect.stringContaining('you acted on it never') as string,
            told: false,
            change: expect.stringContaining('Switch the “Dust the orb” reminder off') as string,
          },
          { found: expect.stringContaining('on weekends') as string },
        ],
      },
    })
    // Reading files nothing and changes nothing.
    expect(await t.proposals.pending()).toEqual([])
    const young = await testApp({ plugins: [zorb], now: () => NOW })
    await metric(young, 'glow', 12, (_day, i) => 60 + wobble(i))
    const none = await young.host.call(NOTICED_ACTION, {})
    expect(none).toMatchObject({ ok: true, output: { notices: [] } })
    expect((none as { output: { missing?: string } }).output.missing ?? '').toMatch(/glow|^$/)
  })

  it("stops the quiet week's second look on the report's signal (#1492)", async () => {
    const t = await testApp({ plugins: [zorb], now: () => NOW })
    await expect(t.notices.missing(NOW, false, AbortSignal.abort())).rejects.toThrow()
    const missing = vi.spyOn(t.notices, 'missing')
    const signal = new AbortController().signal
    await t.brief.preview(NOW, signal)
    expect(missing).toHaveBeenCalledWith(NOW, false, signal)
  })
})

describe('cli coach (#1482)', () => {
  it('switches the report, lists what was noticed, and previews without sending or filing', async () => {
    const { home: folder, cleanup } = await tempHome()
    try {
      const config = testConfig(folder)
      const db = openDatabase(`${folder}/silas-portals.db`)
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      db.close()
      expect(await reportSwitch(config, true, ['--day', 'mon', '--at', '08:30'])).toBe(
        'The weekly report is on: mon at 08:30.',
      )
      expect(await reportSwitch(config, false, [])).toBe('The weekly report is off.')
      for (const args of [['--day', 'someday'], ['--at', '25:00'], ['--at'], ['--now', 'yes']]) {
        await expect(reportSwitch(config, true, args)).rejects.toThrow()
      }
      expect(await noticesList(config, [zorb])).toBe('Nothing stands out.')
      expect(await briefPreview(config, [zorb])).toMatch(/nothing was sent/)
      const after = openDatabase(`${folder}/silas-portals.db`)
      const [{ n } = { n: -1 }] = after.sqlite
        .prepare('SELECT (SELECT count(*) FROM proposals) + (SELECT count(*) FROM confirms) AS n')
        .all() as { n: number }[]
      after.close()
      expect(n).toBe(0)
    } finally {
      await cleanup()
    }
  })

  it('answers a word that is not one of its commands with the usage, never the config (#1492)', async () => {
    const { home: folder, cleanup } = await tempHome()
    try {
      const cli = join(import.meta.dirname, '..', 'src', 'cli.ts')
      // Long enough for the config; made here, so no token-like text is in the file.
      const word = 'synthetic'.repeat(4)
      const run = spawn(process.execPath, [cli, 'coach', 'constructor'], {
        env: {
          ...process.env,
          SILAS_HOME: folder,
          SILAS_KEY_PROVIDER: 'file',
          SILAS_BOOTSTRAP_TOKEN: word,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let out = ''
      run.stdout.on('data', (d: Buffer) => (out += d.toString()))
      run.stderr.on('data', (d: Buffer) => (out += d.toString()))
      const code = await new Promise<number | null>((resolve) => run.once('exit', resolve))
      expect(code, out).toBe(2)
      expect(out).toContain('Usage:')
      expect(out).not.toContain(word)
      expect(out).not.toContain('bootstrapToken')
    } finally {
      await cleanup()
    }
  }, 30_000)
})
