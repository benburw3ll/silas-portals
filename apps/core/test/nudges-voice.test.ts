// The voice step (#495) on a fake clock: a nudge's ladder calls the say action the nudge settings
// name with the saying the owner chose, as the `nudge` caller, only at `may: auto`; it is skipped,
// and the ladder goes on, with no saying, below auto and on `{ said: false }`.
// Also the owner's values, the settings check (against the Echo's real `echo.say`) and the CLI
// line. A stand-in say portal and synthetic ids only.
import {
  defineAction,
  defineManifest,
  defineMaster,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type MasterNudge,
} from '@silas/sdk'
import pino from 'pino'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import {
  removeSaying as echoRemoveSaying,
  say as echoSay,
  setSwitch as echoSetSwitch,
} from '../../../plugins/echo/contract.ts'
import { cleanValues } from '../src/masters/masters.ts'
import {
  NUDGE_DEFAULTS,
  releaseActionFits,
  sayActionFits,
  stepActionFits,
  type NudgeSettingsPatch,
} from '../src/nudges/settings.ts'
import { formatNudge } from '../src/ops/nudges.ts'
import type { NudgeView } from '../src/http/routes/nudges.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'

const DAY = '2030-01-02'
let clock = new Date(`${DAY}T09:00:00.000Z`)
const at = (hhmm: string) => {
  clock = new Date(`${DAY}T${hhmm}:00.000Z`)
}
const SAYING = 'sy-aaaaaaaa'

/** A quiet message, the voice at 10 minutes, the message again at 20. */
const water: MasterNudge = {
  name: 'zorbulon.water',
  title: 'Water',
  description: 'A drink by its time.',
  text: 'Time for a glass of water.',
  startAt: { want: 'waterBy' },
  ladder: [
    { kind: 'message', afterMinutes: 0, silent: true },
    { kind: 'voice', afterMinutes: 10 },
    { kind: 'message', afterMinutes: 20 },
  ],
}
const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal with a nudge that speaks.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({
        waterBy: z
          .string()
          .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
          .nullable()
          .default(null)
          .describe('Water by this time'),
      }),
      nudges: [water],
    }),
  }),
  knows: { dailyLine: () => null, met: () => false },
})

/** A stand-in for the Echo's say: the sayings it was asked to say, and what it answers. */
const said: unknown[] = []
let answer: { said: boolean; retryInSeconds?: number } = { said: true }
const voiceSay = defineAction({
  name: 'zorbvoice.say',
  description: 'Says a stand-in saying.',
  input: z.object({ sayingId: z.string().regex(/^sy-[a-z]{8}$/) }),
  output: z.object({ said: z.boolean(), retryInSeconds: z.int().min(1).optional() }),
  mutates: true,
})
const zorbvoice = definePlugin({
  manifest: defineManifest({
    id: 'zorbvoice',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'A stand-in speaker.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({ may: { 'zorbvoice.say': 'ask' } }),
  }),
  actions: [
    implement(voiceSay, (input) => {
      said.push(input)
      return answer
    }),
  ],
})

let logged: Record<string, unknown>[] = []

async function setup(
  opts: {
    saying?: string | null
    auto?: boolean
    /** null keeps the default say action. */
    sayAction?: null
    settings?: NudgeSettingsPatch
  } = {},
): Promise<TestApp> {
  const log = pino(
    { level: 'debug' },
    { write: (s: string) => logged.push(JSON.parse(s) as Record<string, unknown>) },
  )
  const t = await testApp({
    plugins: [examplePlugin, zorbulon, zorbvoice],
    nudges: true,
    now: () => clock,
    log,
  })
  await t.telegramStore.update({ mode: 'on', chatId: 7 })
  const { host } = t
  await t.nudgeSettings?.update(
    {
      ...(opts.sayAction === null ? {} : { sayAction: 'zorbvoice.say' }),
      ...opts.settings,
    },
    stepActionFits(host),
    clock,
    releaseActionFits(host),
    sayActionFits(host),
  )
  await t.masters.update(zorbulon, {
    wants: { waterBy: '09:00' },
    nudges: {
      'zorbulon.water': { on: true, saying: opts.saying === undefined ? SAYING : opts.saying },
    },
  })
  if (opts.auto !== false) {
    await t.masters.update(zorbvoice, { may: { 'zorbvoice.say': 'auto' } })
  }
  return t
}

const tick = (t: TestApp) => t.nudges?.tick() ?? Promise.reject(new Error('no engine'))
/** Runs the ladder: the message at 09:00, the voice at 09:10, the message again at 09:20. */
async function climb(t: TestApp): Promise<void> {
  for (const hhmm of ['09:00', '09:10', '09:20']) {
    at(hhmm)
    await tick(t)
  }
}
const voiceLines = () => logged.filter((l) => l.step === 'voice')

beforeEach(() => {
  said.length = 0
  answer = { said: true }
  logged = []
  at('09:00')
})

describe('the voice step', () => {
  it('calls the say action once at auto with the chosen saying, as the nudge, and the ladder goes on', async () => {
    const t = await setup()
    const calls = vi.spyOn(t.host, 'call')
    await climb(t)
    expect(said).toEqual([{ sayingId: SAYING }])
    // As the nudge caller, so the host's guard holds it to `may: auto`.
    expect(calls.mock.calls.filter(([name]) => name === 'zorbvoice.say')).toEqual([
      ['zorbvoice.say', { sayingId: SAYING }, { caller: { kind: 'nudge', id: 'zorbulon.water' } }],
    ])
    expect(t.fakeTelegram.delivered).toHaveLength(2)
    expect(voiceLines()).toEqual([
      expect.objectContaining({ nudge: 'zorbulon.water', step: 'voice', status: 'ok' }),
    ])
    // Names, steps and statuses only: no line holds the saying.
    expect(logged.map((l) => JSON.stringify(l)).join('\n')).not.toContain(SAYING)
  })

  it('is skipped, and the next step still runs, with no saying, no action, below auto, or when it was not said', async () => {
    const cases = [
      { opts: { saying: null }, calls: 0, status: 'no saying' },
      // The default, echo.say: the Echo portal isn't in this home.
      { opts: { sayAction: null }, calls: 0, status: 'no action' },
      { opts: { auto: false }, calls: 0, status: 'not auto' },
      { opts: {}, calls: 1, status: 'not said', answer: { said: false, retryInSeconds: 12 } },
    ]
    for (const c of cases) {
      said.length = 0
      logged = []
      answer = c.answer ?? { said: true }
      const t = await setup(c.opts)
      await climb(t)
      expect(said).toHaveLength(c.calls)
      expect(voiceLines()).toEqual([expect.objectContaining({ step: 'voice', status: c.status })])
      // The message at 20 minutes went all the same.
      expect(t.fakeTelegram.delivered).toHaveLength(2)
    }
  })

  it('says at night like every step, with no hour holding it', async () => {
    at('23:30')
    const t = await setup()
    await t.masters.update(zorbulon, { wants: { waterBy: '23:30' } })
    await tick(t)
    at('23:40')
    await tick(t)
    expect(said).toEqual([{ sayingId: SAYING }])
  })
})

describe("the owner's saying and the say action", () => {
  it('keeps a saying id, reads a bad one as null, and refuses one for a nudge with no voice step', async () => {
    const values = (saying: unknown) =>
      cleanValues({ nudges: { 'zorbulon.water': { on: true, saying } } }).nudges['zorbulon.water']
    expect(values(SAYING)?.saying).toBe(SAYING)
    for (const bad of ['', 'a saying with spaces', 42, null, undefined, { id: SAYING }]) {
      expect(values(bad)?.saying).toBeNull()
    }
    const t = await setup()
    await expect(
      t.masters.update(examplePlugin, { nudges: { 'example.noteDue': { saying: SAYING } } }),
    ).rejects.toThrow(/no voice step/)
  })

  it("takes the Echo's own echo.say by default, and refuses an action that doesn't take { sayingId } or answer said", async () => {
    expect(NUDGE_DEFAULTS.sayAction).toBe('echo.say')
    // echo.removeSaying takes { sayingId } too, but answers the sayings, not `said`.
    const contracts = [echoSay, echoSetSwitch, echoRemoveSaying]
    const fits = sayActionFits({
      action: (name: string) => {
        const contract = contracts.find((c) => c.name === name)
        return contract === undefined ? undefined : ({ contract } as never)
      },
    })
    expect(fits('echo.say')).toBe(true)
    expect(fits('echo.setSwitch')).toBe(false)
    expect(fits('echo.removeSaying')).toBe(false)
    const t = await setup()
    const patch = (body: unknown) =>
      t.call('PATCH', '/v1/nudges/settings', { token: t.admin, body })
    for (const sayAction of ['example.fakeLock', 'example.fakeUnlock', 'example.echo']) {
      expect((await patch({ sayAction })).status).toBe(400)
    }
    expect((await patch({ sayAction: 'zorbvoice.say' })).status).toBe(200)
  })

  it('prints the voice step in `cli nudges list` as chosen or off, never the saying', () => {
    const view: NudgeView = {
      name: 'zorbulon.water',
      title: 'Water',
      description: 'A synthetic nudge.',
      portal: 'zorbulon',
      on: true,
      share: null,
      lock: { on: false, room: null, lights: [], backAfter: {} },
      lockStep: false,
      voiceStep: true,
      saying: SAYING,
      startsAtGoal: false,
      next: null,
      nextStart: null,
      key: null,
      ownerGoals: false,
    }
    expect(formatNudge(view)).toBe('zorbulon.water=on  voice (saying chosen)  (Water)')
    expect(formatNudge({ ...view, saying: null })).toBe('zorbulon.water=on  voice (off)  (Water)')
    expect(formatNudge({ ...view, voiceStep: false })).toBe('zorbulon.water=on  (Water)')
  })
})
