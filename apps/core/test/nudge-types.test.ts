// Nudges' types and rules (#145, ADR-0033): masterProblems() on a declared nudge, the owner's
// lock and room for a nudge, the `nudge` caller kind and core's three nudge events. Synthetic
// portals, rooms and values only.
import {
  defineAction,
  defineCommand,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  DEFAULT_LADDER,
  implement,
  masterProblems,
  namedEventProblems,
  windowOf,
  type MasterNudge,
  type PortalMaster,
} from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { startCore } from '../src/core.ts'
import { EventBus } from '../src/events/bus.ts'
import { freshCause } from '../src/events/cause.ts'
import { CORE_EVENT_CONTRACTS } from '../src/events/core-events.ts'
import { cleanValues } from '../src/masters/masters.ts'
import { formatMaster, parseMasterArgs, setMaster } from '../src/ops/masters.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import {
  fakeAi,
  MemoryLedger,
  silentLogger,
  tempHome,
  testApp,
  testConfig,
  testProfile,
} from './helpers.ts'

const WANTS = z.object({
  readyBy: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .nullable()
    .default(null)
    .describe('Ready by this time of day'),
  count: z.int().min(1).nullable().default(null).describe('Things a day'),
})

const LOGGED = defineEvent({
  topic: 'zorbulon.logged',
  description: 'A thing was logged.',
  payload: z.object({ day: z.iso.date(), at: z.iso.datetime() }),
  retain: false,
})

const lockNudge: MasterNudge = {
  name: 'zorbulon.ready',
  title: 'Get ready',
  description: 'Holds a room until the thing is done.',
  text: 'Time to do **the thing**.',
  startAt: { want: 'readyBy' },
  resolveOn: { topic: 'zorbulon.logged', want: 'readyBy' },
  ladder: [
    { kind: 'lock', afterMinutes: 0 },
    { kind: 'message', afterMinutes: 45 },
  ],
}

const master = (nudges: NonNullable<PortalMaster['nudges']>) =>
  defineMaster({ wants: WANTS, nudges })
const own = { actions: [], commands: ['go'], events: ['zorbulon.logged'] }

describe('masterProblems on nudges', () => {
  it('passes a lock nudge beside a check-in, whose window runs to the end of its day by default', () => {
    const checkIn = {
      name: 'zorbulon.evening',
      title: 'Evening',
      checkIn: { label: 'Go', command: 'go' },
    }
    expect(masterProblems('zorbulon', master([lockNudge, checkIn]), own)).toEqual([])
    expect(windowOf(lockNudge)).toBe('untilDayEnd')
    expect(windowOf({})).toBe(120)
    expect(DEFAULT_LADDER.map((s) => s.kind)).toEqual(['message', 'cue', 'message', 'cue'])
  })

  it('refuses a fourth step, a second lock, unknown wants and a foreign event', () => {
    const problems = (n: Partial<MasterNudge>) =>
      masterProblems('zorbulon', master([{ ...lockNudge, ...n }]), own).join('\n')
    const message = { kind: 'message' as const, afterMinutes: 5 }
    expect(problems({ ladder: [message, message, message, message] })).toMatch(/at most 3 steps/)
    const lock = { kind: 'lock' as const, afterMinutes: 0 }
    expect(problems({ ladder: [lock, lock] })).toMatch(/at most one lock/)
    expect(problems({ startAt: { want: 'nope' } })).toMatch(/startAt names "nope", not one/)
    expect(problems({ startAt: { want: 'count' } })).toMatch(/not a time-of-day want/)
    expect(problems({ name: 'zorbulon.ready.lock' })).toMatch(/the name is "<plugin>.<name>"/)
    expect(problems({ resolveOn: { topic: 'zorbulon.logged', want: 'nope' } })).toMatch(
      /resolveOn names "nope", not one of its wants/,
    )
    for (const topic of ['other.logged', 'zorbulon.updated', 'zorbulon.undeclared']) {
      expect(problems({ resolveOn: { topic } })).toMatch(/not one of its own named events/)
    }
    expect(problems({ resolveOn: { topic: 'zorbulon.logged', key: 'a.b' } })).toMatch(
      /resolveOn.key is the name of one field/,
    )
    expect(
      problems({
        startAt: { want: 'readyBy' },
        resolveOn: { topic: 'zorbulon.logged', key: 'id' },
      }),
    ).toMatch(/a nudge with startAt has none/)
    expect(problems({ window: 0 })).toMatch(/at least a minute/)
    expect(problems({ window: 'later' as never })).toMatch(/untilDayEnd/)
  })

  it('refuses ownerGoals with a startAt or without a lock step, and a dayTurnsAt past 06:00 (ADR-0094)', () => {
    const problems = (n: Partial<MasterNudge>) =>
      masterProblems('zorbulon', master([{ ...lockNudge, ...n }]), own).join('\n')
    const base: MasterNudge = {
      name: lockNudge.name,
      title: lockNudge.title,
      description: lockNudge.description,
      text: lockNudge.text,
      ladder: [{ kind: 'lock', afterMinutes: 0 }],
    }
    const goals = (n: Partial<MasterNudge>) =>
      masterProblems('zorbulon', master([{ ...base, ownerGoals: true, ...n }]), own).join('\n')
    expect(goals({ dayTurnsAt: '04:00' })).toBe('')
    expect(problems({ ownerGoals: true })).toMatch(/it takes no startAt/)
    const message = { kind: 'message' as const, afterMinutes: 0 }
    expect(goals({ ladder: [message] })).toMatch(/needs a lock step/)
    for (const dayTurnsAt of ['06:01', '4:00', '23:00', 'late']) {
      expect(problems({ dayTurnsAt }), dayTurnsAt).toMatch(/dayTurnsAt is "HH:MM" from "00:00"/)
    }
    expect(problems({ dayTurnsAt: '06:00' })).toBe('')
  })

  it('refuses a step that comes at or after the window, since core ends the run first', () => {
    const problems = (n: MasterNudge) => masterProblems('zorbulon', master([n]), own).join('\n')
    const plain: MasterNudge = {
      name: 'zorbulon.plain',
      title: 'Plain',
      description: 'A nudge on core’s ladder.',
      text: 'Time to do the thing.',
    }
    // Core's ladder reaches 45 minutes: a 30-minute window ends the run before its last two steps.
    expect(problems({ ...plain, window: 30 })).toMatch(
      /step 3 of core's ladder .*at or after the window \(30 minutes\), so it never goes/,
    )
    expect(problems({ ...plain, window: 46 })).toBe('')
    const cue = { kind: 'cue' as const, afterMinutes: 15, strength: 'short' as const }
    expect(problems({ ...plain, ladder: [cue], window: 15 })).toMatch(
      /step 1 comes at 15 minutes, at or after the window/,
    )
    expect(problems({ ...plain, ladder: [cue], window: 16 })).toBe('')
  })

  it('takes the deprecated untilQuiet as untilDayEnd, and accepts and ignores a nudge’s quietHours (ADR-0066)', () => {
    const problems = (n: Partial<MasterNudge>) =>
      masterProblems('zorbulon', master([{ ...lockNudge, ...n }]), own)
    for (const window of ['untilQuiet', 'untilDayEnd'] as const) {
      expect(problems({ window }), window).toEqual([])
      expect(windowOf({ ...lockNudge, window }), window).toBe('untilDayEnd')
      expect(windowOf({ window }), window).toBe('untilDayEnd')
    }
    expect(windowOf({ ...lockNudge, window: 30 })).toBe(30)
    for (const quietHours of [
      { from: '22:00', to: '07:00' },
      { from: '22:00', to: 'late' },
    ]) {
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- the old field still loads (ADR-0066)
      expect(problems({ quietHours })).toEqual([])
    }
  })
})

describe("the owner's lock and room for a nudge", () => {
  let cleanup: (() => Promise<void>) | undefined
  afterEach(async () => {
    await cleanup?.()
    cleanup = undefined
  })

  const portal = definePlugin({
    manifest: defineManifest({
      id: 'zorbulon',
      name: 'Zorbulon',
      version: '0.1.0',
      description: 'A test portal.',
      apiVersion: 1,
      master: master([
        lockNudge,
        { name: 'zorbulon.evening', title: 'Evening', checkIn: { label: 'Go', command: 'go' } },
      ]),
    }),
    events: [LOGGED],
    commands: [defineCommand({ command: 'go', description: 'Go.', run: () => ({ text: 'Go.' }) })],
    knows: { dailyLine: () => null },
  })

  it('ships off, reads leniently, and takes a lock and a room id from the hub', async () => {
    expect(cleanValues({ nudges: { 'zorbulon.ready': { on: true, lock: 'yes' } } })).toEqual({
      wants: {},
      may: {},
      memory: null,
      nudges: {
        'zorbulon.ready': {
          on: true,
          share: null,
          lock: { on: false, room: null, lights: [], backAfter: {} },
          saying: null,
          goals: {},
        },
      },
    })
    const app = await testApp({ plugins: [portal] })
    const patch = (nudges: unknown) =>
      app.call('PATCH', '/v1/masters/zorbulon', { token: app.admin, body: { nudges } })
    const shipped = await (await app.call('GET', '/v1/masters', { token: app.admin })).json()
    expect(JSON.stringify(shipped)).toMatch(
      /"name":"zorbulon.ready","title":"Get ready","on":false,"share":null,"lock":\{"on":false,"room":null,"lights":\[\],"backAfter":\{\}\},"lockStep":true/,
    )
    const res = await patch({ 'zorbulon.ready': { lock: { on: true, room: '7' } } })
    expect(res.status).toBe(200)
    const view = (await res.json()) as { nudges: { name: string; lock: unknown }[] }
    expect(view.nudges[0]).toMatchObject({ on: false, lock: { on: true, room: '7' } })
    // A name is no room id, and a check-in has no lock step.
    expect((await patch({ 'zorbulon.ready': { lock: { room: 'Zorb room' } } })).status).toBe(400)
    expect((await patch({ 'zorbulon.evening': { lock: { on: true } } })).status).toBe(400)
  })

  it('cli masters set sets a nudge’s lock and room, and none takes the room out', async () => {
    expect(
      parseMasterArgs(['nudge.zorbulon.ready.lock=on', 'nudge.zorbulon.ready.room=7']),
    ).toEqual({ nudges: { 'zorbulon.ready': { lock: { on: true, room: '7' } } } })
    // One dot left: the nudge named "zorbulon.lock" itself.
    expect(parseMasterArgs(['nudge.zorbulon.lock=on'])).toEqual({
      nudges: { 'zorbulon.lock': { on: true } },
    })
    const home = await tempHome()
    cleanup = home.cleanup
    const config = testConfig(home.home)
    const core = await startCore(config, { stdout: false, plugins: [portal] })
    await core.stop('test')
    const args = [
      'nudge.zorbulon.ready=on',
      'nudge.zorbulon.ready.lock=on',
      'nudge.zorbulon.ready.room=7',
    ]
    const set = await setMaster(config, 'zorbulon', args, [portal])
    expect(formatMaster(set, true)).toEqual(
      expect.arrayContaining([
        '  nudge.zorbulon.ready=on  (Get ready)',
        '  nudge.zorbulon.ready.lock=on',
        '  nudge.zorbulon.ready.room=7',
        '  nudge.zorbulon.evening=off  (Evening)',
      ]),
    )
    const none = await setMaster(config, 'zorbulon', ['nudge.zorbulon.ready.room=none'], [portal])
    expect(none.nudges[0]?.lock).toEqual({ on: true, room: null, lights: [], backAfter: {} })
    await expect(
      setMaster(config, 'zorbulon', ['nudge.zorbulon.evening.lock=on'], [portal]),
    ).rejects.toThrow(/has no lock step/)
  })
})

describe('the nudge caller kind', () => {
  const lamp = definePlugin({
    manifest: defineManifest({
      id: 'lamp',
      name: 'Lamp',
      version: '0.1.0',
      description: 'test',
      apiVersion: 1,
    }),
    actions: ['lamp.glow', 'lamp.fade', 'lamp.blink'].map((name) =>
      implement(
        defineAction({
          name,
          description: 'test',
          input: z.object({}),
          output: z.object({ ok: z.boolean() }),
          mutates: true,
        }),
        async (_input, ctx) => {
          // A nudge's chain gets no AI, like an automation's.
          await expect(ctx.ai.ask({ maxTokens: 5, messages: [] })).rejects.toMatchObject({
            code: 'no_ai',
          })
          return { ok: true }
        },
      ),
    ),
  })

  it('runs a write only at may auto; an ask write is refused with needs_ok and audited', async () => {
    const rows: AuditRow[] = []
    const audit = {
      record: (r: AuditRow) => Promise.resolve(void rows.push(r)),
    } as unknown as CallAudit
    const { ai } = fakeAi({ ledger: new MemoryLedger() })
    const host = new PluginHost(new PluginRegistry([lamp]), {
      bus: new EventBus(silentLogger()),
      log: silentLogger(),
      ai,
      profile: () => testProfile(),
      audit,
      ownerMay: (name) =>
        Promise.resolve(({ 'lamp.glow': 'auto', 'lamp.blink': 'never' } as const)[name]),
    })
    const caller = { caller: { kind: 'nudge' as const, id: 'zorbulon.ready' } }
    expect(await host.call('lamp.glow', {}, caller)).toEqual({ ok: true, output: { ok: true } })
    expect(await host.call('lamp.fade', {}, caller)).toMatchObject({ ok: false, error: 'needs_ok' })
    // Even in a chain the owner's click began, a nudge's ask write waits, as an automation's does.
    for (const kind of ['http', 'command'] as const) {
      const clicked = { ...caller, cause: freshCause(kind) }
      expect(await host.call('lamp.fade', {}, clicked)).toMatchObject({ error: 'needs_ok' })
    }
    expect(await host.call('lamp.blink', {}, caller)).toMatchObject({ error: 'not_allowed' })
    expect(rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
      ['nudge', 'zorbulon.ready', 'lamp.glow', 'ok'],
      ['nudge', 'zorbulon.ready', 'lamp.fade', 'needs_ok'],
      ['nudge', 'zorbulon.ready', 'lamp.fade', 'needs_ok'],
      ['nudge', 'zorbulon.ready', 'lamp.fade', 'needs_ok'],
      ['nudge', 'zorbulon.ready', 'lamp.blink', 'not_allowed'],
    ])
  })
})

describe("core's nudge events", () => {
  it('are named events of ids, a day, a switch, enums and times only, listed for listeners', () => {
    const topics = ['core.nudgeStarted', 'core.nudgeEnded', 'core.nudgeDodged']
    const contracts = CORE_EVENT_CONTRACTS.filter((e) => topics.includes(e.topic))
    expect(contracts.map((e) => e.topic)).toEqual(topics)
    for (const e of contracts) {
      expect(namedEventProblems(e)).toEqual([])
      expect(e.retain).toBe(false)
      const fields = Object.keys((e.payload as z.ZodObject).shape)
      expect(fields).toEqual(expect.arrayContaining(['nudge', 'portal', 'day', 'lock', 'at']))
      expect(fields.filter((f) => /text|room/.test(f))).toEqual([])
      // An owner goal's key only (ADR-0094): an id, and left out for every other run.
      const shape = (e.payload as z.ZodObject).shape as Record<string, z.ZodType>
      expect(shape.key?.safeParse(undefined).success).toBe(true)
      expect(shape.key?.safeParse('a note, with words').success).toBe(false)
    }
    const ended = contracts[1]?.payload.safeParse({
      nudge: 'zorbulon.ready',
      portal: 'zorbulon',
      day: '2030-01-02',
      lock: true,
      outcome: 'expired',
      by: 'quiet',
      seconds: 60,
      lockedSeconds: 0,
      at: '2030-01-02T22:00:00.000Z',
    })
    expect(ended?.success).toBe(true)
  })
})
