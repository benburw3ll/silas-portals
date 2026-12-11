// A nudge's text from its portal at send time (#780): `knows.nudgeText` on core's engine with a
// fake clock. A synthetic portal whose hook answers a string, null, '', throws or is late; the
// cut at a line end. Synthetic foods and an invented time only.
import {
  defineManifest,
  defineMaster,
  definePlugin,
  MAX_NUDGE_TEXT_CHARS,
  SDK_API_VERSION,
  type PluginContext,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { pino } from 'pino'
import { beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { nudgeOutcomes, nudges } from '../src/db/schema/core.ts'
import { cutNudgeText } from '../src/nudges/steps.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T09:00:00.000Z`)
const at = (hhmm: string) => {
  clock = new Date(`${DAY}T${hhmm}:00.000Z`)
}

const DECLARED = 'Something on the list is still **left**.'
type Answer = (run: { nudge: string; key: string; day: string }, ctx: PluginContext) => unknown
let answer: Answer = () => null

/** Two message steps: at the time, and 30 minutes later. */
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal whose nudge says what is left.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        leftBy: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Say what is left at'),
      }),
      nudges: [
        {
          name: 'zorbulon.left',
          title: 'Left',
          description: 'Says what is left on the list.',
          text: DECLARED,
          startAt: { want: 'leftBy' },
          ladder: [
            { kind: 'message', afterMinutes: 0 },
            { kind: 'message', afterMinutes: 30 },
          ],
          window: 120,
        },
        {
          // A second nudge, off unless a test turns it on.
          name: 'zorbulon.right',
          title: 'Right',
          description: 'Says what is right on the list.',
          text: 'Something on the list is **right**.',
          startAt: { want: 'leftBy' },
          ladder: [
            { kind: 'message', afterMinutes: 0 },
            { kind: 'message', afterMinutes: 30 },
          ],
          window: 120,
        },
      ],
      learns: { memory: false, outcomes: ['zorbulon.left'] },
    }),
  }),
  knows: {
    dailyLine: () => null,
    met: () => false,
    nudgeText: (run, ctx) => answer(run, ctx) as string | null,
  },
})

const sent = (t: TestApp) => t.fakeTelegram.delivered
const row = async (t: TestApp) =>
  (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'zorbulon.left')))[0]
/** The run's tracking row (#146): how many steps went. */
const outcome = async (t: TestApp) =>
  (
    await t.db.orm
      .select({ steps: nudgeOutcomes.steps })
      .from(nudgeOutcomes)
      .where(eq(nudgeOutcomes.name, 'zorbulon.left'))
  )[0]

async function setup(): Promise<{ t: TestApp; lines: Record<string, unknown>[] }> {
  const lines: Record<string, unknown>[] = []
  const log = pino(
    { level: 'debug' },
    { write: (s: string) => void lines.push(JSON.parse(s) as Record<string, unknown>) },
  )
  const t = await testApp({
    plugins: [examplePlugin, zorbulon],
    nudges: true,
    now: () => clock,
    log,
  })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  await t.masters.update(zorbulon, {
    wants: { leftBy: '09:00' },
    nudges: { 'zorbulon.left': { on: true } },
  })
  return { t, lines }
}

const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))

beforeEach(() => {
  at('09:00')
  answer = () => null
})

describe('a nudge’s text from its portal', () => {
  it('sends what the hook answers, and the declared text when it answers null', async () => {
    const { t } = await setup()
    const runs: unknown[] = []
    answer = (run) => {
      runs.push(run)
      return 'Left: rice (200 g)'
    }
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(sent(t)[0]?.text).toContain('Left: rice (200 g)')
    expect(JSON.stringify(sent(t)[0])).toMatch(/Done.*Snooze.*Not today/)
    // The run's name, key and day, nothing else.
    expect(runs).toEqual([{ nudge: 'zorbulon.left', key: DAY, day: DAY }])
    answer = () => null
    at('09:30')
    await tick(t)
    expect(sent(t)).toHaveLength(2)
    expect(sent(t)[1]?.text).toContain('still <b>left</b>')
    expect(sent(t)[1]?.text).not.toContain('rice')
  })

  it("'' sends nothing and logs nothing to say; a later message step still sends", async () => {
    const { t, lines } = await setup()
    answer = () => ''
    await tick(t)
    expect(sent(t)).toEqual([])
    expect(await row(t)).toMatchObject({ state: 'open', step: 1 })
    // Not gone: tracking counts no step.
    expect(await outcome(t)).toEqual({ steps: 0 })
    expect(lines).toContainEqual(
      expect.objectContaining({
        nudge: 'zorbulon.left',
        step: 'message',
        status: 'nothing to say',
        msg: 'nudge step skipped',
      }),
    )
    // The second step raises the message afresh: there was no row to send again on.
    answer = () => 'Left: oats (80 g)'
    at('09:30')
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(sent(t)[0]?.text).toContain('Left: oats (80 g)')
    expect(JSON.stringify(sent(t)[0])).toMatch(/Done.*Snooze.*Not today/)
    // The skipped step never counted as sent; the one that went did.
    expect(await outcome(t)).toEqual({ steps: 1 })
    expect(lines.filter((l) => l.msg === 'nudge step ran')).toHaveLength(1)
  })

  it('sends nothing when a press ended the run while the hook was running', async () => {
    const { t, lines } = await setup()
    answer = async () => {
      // Done, pressed during the hook's second.
      await t.nudges?.press('zorbulon.left', DAY, 'done')
      return 'Left: rice (200 g)'
    }
    await tick(t)
    expect(await row(t)).toMatchObject({ state: 'ended', outcome: 'acted', endedBy: 'button' })
    expect(sent(t).filter((m) => m.text.includes('rice'))).toEqual([])
    expect(lines).toContainEqual(
      expect.objectContaining({ nudge: 'zorbulon.left', step: 'message', status: 'ended' }),
    )
  })

  it('a Snooze pressed while the hook runs holds the step until the snooze is over', async () => {
    const { t, lines } = await setup()
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    let pressed: unknown = null
    answer = async () => {
      // Snooze on the 09:00 message, pressed while the 09:30 step is on its way.
      pressed = await t.nudges?.press('zorbulon.left', DAY, 'snooze')
      return null
    }
    at('09:30')
    await tick(t)
    expect(pressed).toEqual({ text: '💤 Snoozed for 30 minutes: Left' })
    expect(sent(t)).toHaveLength(1)
    expect(await row(t)).toMatchObject({
      state: 'open',
      step: 1,
      snoozedUntil: `${DAY}T10:00:00.000Z`,
    })
    expect(lines).toContainEqual(
      expect.objectContaining({ nudge: 'zorbulon.left', step: 'message', status: 'snoozed' }),
    )
    // The snooze is over: the held step goes.
    answer = () => null
    at('10:00')
    await tick(t)
    expect(sent(t)).toHaveLength(2)
  })

  it('a Snooze pressed after the tick read the run holds its due step', async () => {
    const { t } = await setup()
    await t.masters.update(zorbulon, {
      wants: { leftBy: '09:00' },
      nudges: { 'zorbulon.left': { on: true }, 'zorbulon.right': { on: true } },
    })
    await tick(t)
    expect(sent(t)).toHaveLength(2)
    // The first run's hook at 09:30 presses Snooze on the other run, whose row this tick has
    // already read.
    let other = ''
    answer = async (run) => {
      if (other !== '') return null
      other = run.nudge === 'zorbulon.left' ? 'zorbulon.right' : 'zorbulon.left'
      await t.nudges?.press(other, DAY, 'snooze')
      return null
    }
    at('09:30')
    await tick(t)
    expect(sent(t)).toHaveLength(3)
    const [snoozed] = await t.db.orm.select().from(nudges).where(eq(nudges.name, other))
    expect(snoozed).toMatchObject({ step: 1, dueAt: `${DAY}T10:00:00.000Z` })
    answer = () => null
    at('10:00')
    await tick(t)
    expect(sent(t)).toHaveLength(4)
  })

  it('a hook that throws or is late sends the declared text and logs the id and error name only', async () => {
    const { t, lines } = await setup()
    answer = () => {
      throw new RangeError('rice (200 g) is the secret')
    }
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    expect(sent(t)[0]?.text).toContain('still <b>left</b>')
    const left = lines.filter((l) => l.msg === 'master nudgeText left out')
    expect(left).toEqual([expect.objectContaining({ plugin: 'zorbulon', err: 'RangeError' })])
    expect(JSON.stringify(lines)).not.toContain('rice')
    expect(lines).toContainEqual(
      expect.objectContaining({ nudge: 'zorbulon.left', status: 'fallback' }),
    )
    // Late: nothing answers within the hook's second.
    answer = (_run, ctx) =>
      new Promise((resolve) => {
        ctx.signal.addEventListener(
          'abort',
          () => {
            resolve('too late')
          },
          { once: true },
        )
      })
    at('09:30')
    await tick(t)
    expect(sent(t)).toHaveLength(2)
    expect(sent(t)[1]?.text).toContain('still <b>left</b>')
    expect(sent(t)[1]?.text).not.toContain('too late')
    expect(lines.filter((l) => l.msg === 'master nudgeText left out')).toHaveLength(2)
  }, 10_000)

  it('cuts a long text at a line end and still sends it with the buttons', async () => {
    const { t } = await setup()
    const list = Array.from({ length: 60 }, (_, i) => `- food ${String(i + 1)} (100 g)`)
    const long = ['**Left today**', ...list].join('\n')
    expect(long.length).toBeGreaterThan(MAX_NUDGE_TEXT_CHARS)
    answer = () => long
    await tick(t)
    expect(sent(t)).toHaveLength(1)
    const text = sent(t)[0]?.text ?? ''
    expect(text).toContain('food 1 (100 g)')
    expect(text).not.toContain('food 60')
    // Whole lines only: the last line is a complete item.
    expect(text.trimEnd()).toMatch(/\(100 g\)$/)
    expect(JSON.stringify(sent(t)[0])).toMatch(/Done.*Snooze.*Not today/)
  })
})

describe('cutNudgeText', () => {
  it('keeps a text within the limit, cuts a longer one at its last line end, or with an ellipsis', () => {
    expect(cutNudgeText('short')).toBe('short')
    const lines = Array.from({ length: 100 }, (_, i) => `line ${String(i)}`)
    const cut = cutNudgeText(lines.join('\n'))
    expect(cut.length).toBeLessThanOrEqual(MAX_NUDGE_TEXT_CHARS)
    expect(cut.endsWith('\n')).toBe(false)
    expect(lines.join('\n').startsWith(`${cut}\n`)).toBe(true)
    const oneLine = 'x'.repeat(MAX_NUDGE_TEXT_CHARS + 50)
    expect(cutNudgeText(oneLine)).toBe(`${'x'.repeat(MAX_NUDGE_TEXT_CHARS - 1)}…`)
    // Lines that end exactly at the limit all fit: the line end there is the cut.
    const exact = ['x'.repeat(100), ...Array.from({ length: 5 }, () => 'y'.repeat(99))].join('\n')
    expect(exact.length).toBe(MAX_NUDGE_TEXT_CHARS)
    expect(cutNudgeText(`${exact}\nmore`)).toBe(exact)
  })
})
