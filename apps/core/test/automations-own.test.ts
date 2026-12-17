// The owner's light rules from the Lights body (ADR-0068 decisions 3 and 4, conditions 1 to 6,
// 9 and 11): only the owner's door, a spec bound to the calling portal's own actions, light rules
// only, on only at Auto, no payload in the check, and an audit row for each write and each
// refusal, never with the input. Synthetic portals, lights, events and titles only.
import {
  defineAction,
  defineAutomation,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  ownerOf,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { AlertService } from '../src/alerts/service.ts'
import { AutomationEngine } from '../src/automations/engine.ts'
import {
  AutomationOwnActions,
  lightRuleLocks,
  READS_ELSEWHERE,
} from '../src/automations/own-actions.ts'
import { startCore } from '../src/core.ts'
import { openDatabase } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import { EventBus } from '../src/events/bus.ts'
import { Delivery } from '../src/events/delivery.ts'
import { MasterStore } from '../src/masters/masters.ts'
import { NUDGE_DEFAULTS } from '../src/nudges/settings.ts'
import type { AuditRow, CallAudit } from '../src/plugins/audit.ts'
import { ownersDoorCaller, PluginHost, servedBy, type Caller } from '../src/plugins/host.ts'
import { onCoreAllowList, PluginRegistry, usesTargets } from '../src/plugins/registry.ts'
import {
  fakeAi,
  MemoryLedger,
  randomToken,
  silentLogger,
  tempHome,
  testConfig,
  testProfile,
} from './helpers.ts'

const ROW_KEYS = ['action', 'at', 'callerId', 'callerKind', 'causeId', 'depth', 'ms', 'outcome']
const OWN = ['checkOwn', 'saveOwn', 'switchOwn', 'removeOwn', 'ownFor', 'eventsFor'].map(
  (n) => `automations.${n}`,
)

const write = (name: string, input: z.ZodObject, aliases?: string[]) =>
  implement(
    defineAction({
      name,
      description: 'A synthetic write.',
      input,
      output: z.object({ ok: z.boolean() }),
      mutates: true,
      tool: false,
      automatable: true,
      ...(aliases === undefined ? {} : { aliases }),
    }),
    () => ({ ok: true }),
  )

const read = (name: string) =>
  implement(
    defineAction({
      name,
      description: 'A synthetic list of choices.',
      input: z.object({}),
      output: z.object({ choices: z.array(z.object({ id: z.string(), label: z.string() })) }),
      mutates: false,
    }),
    () => ({ choices: [{ id: '7', label: 'Example Lamp' }] }),
  )

/** The lights portal, by its id: a write, the lock's three, a read and one default. */
const lights: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'hue',
    name: 'Lights',
    version: '0.0.0',
    description: 'A synthetic lights portal.',
    apiVersion: SDK_API_VERSION,
    uses: OWN,
    master: defineMaster({}),
  }),
  actions: [
    write('hue.glow', z.object({ light: EventId })),
    write('hue.lock', z.object({ key: z.string() }), ['hue.holdRed']),
    write('hue.unlock', z.object({ key: z.string() })),
    write('hue.unlockAll', z.object({})),
    read('hue.bulbs'),
  ],
  automations: [
    defineAutomation({
      id: 'hue.nightOff',
      title: 'Night off',
      description: 'Synthetic.',
      spec: { trigger: { at: '23:00' }, actions: [{ call: 'hue.glow', input: { light: '7' } }] },
    }),
  ],
})

/** "Zorbtimer": another portal, whose event a light rule may hear and whose actions it may not call. */
const timer: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbtimer',
    name: 'Zorbtimer',
    version: '0.0.0',
    description: 'A synthetic timer.',
    apiVersion: SDK_API_VERSION,
  }),
  events: [
    defineEvent({
      topic: 'zorbtimer.rang',
      description: 'The synthetic timer rang.',
      payload: z.object({ minutes: z.number() }),
    }),
  ],
  actions: [
    write('zorbtimer.start', z.object({})),
    read('zorbtimer.list'),
    // A check (ADR-0088): what the timer knows now, which a light rule may ask but never be told.
    implement(
      defineAction({
        name: 'zorbtimer.left',
        label: 'The synthetic timer',
        description: 'A synthetic check: the minutes the timer has left.',
        input: z.object({}),
        output: z.object({ minutes: z.number() }),
        check: true,
      }),
      () => ({ minutes: 4321 }),
    ),
  ],
})

const door = ownersDoorCaller('hue')
const glow = { call: 'hue.glow', input: { light: '7' } }
const start = { call: 'zorbtimer.start', input: {} }
const onRang = (...actions: object[]) => ({ trigger: { event: 'zorbtimer.rang' }, actions })

/** The nudge settings' lock actions as the test sets them: the shipped ones by default. */
type LockSettings = Parameters<typeof lightRuleLocks>[0]

async function setup(opts: { maxRules?: number; locks?: LockSettings } = {}) {
  const { maxRules } = opts
  const db = openDatabase(':memory:')
  await migrate(db.sqlite, [CORE_MIGRATIONS])
  const masters = await MasterStore.open(db)
  const rows: AuditRow[] = []
  const audit = {
    record: (row: AuditRow) => {
      rows.push(row)
      return Promise.resolve()
    },
  } as unknown as CallAudit
  const registry = new PluginRegistry([lights, timer])
  const log = silentLogger()
  const bus = new EventBus(log)
  const own = new AutomationOwnActions({
    // The engine is made below, after the host: read at call time, as core wires it.
    engine: () => automations,
    registry,
    mayFor: (name) => host.mayFor(name),
    // As core wires it: the settings' lock actions and the shipped ones.
    locks: () => Promise.resolve(lightRuleLocks(opts.locks ?? NUDGE_DEFAULTS)),
    profile: () => testProfile(),
    log,
    ...(maxRules === undefined ? {} : { maxRules }),
  })
  const host: PluginHost = new PluginHost(registry, {
    bus,
    log,
    ai: fakeAi({ ledger: new MemoryLedger() }).ai,
    profile: () => testProfile(),
    audit,
    extraActions: [own],
    ownerMay: async (action) => {
      await masters.refresh()
      return masters.values(ownerOf(action)).may[action]
    },
  })
  const automations = new AutomationEngine({
    db,
    registry,
    host,
    alerts: { def: () => undefined } as unknown as AlertService,
    bus,
    profile: () => testProfile(),
    log,
  })
  await automations.start(
    new Delivery({ bus, log, retained: (topic) => registry.event(topic)?.retain ?? false }),
  )
  const call = (name: string, input: unknown, caller: Caller = door) =>
    host.call(`automations.${name}`, input, { caller })
  const close = () => {
    automations.stop()
    db.close()
  }
  return { host, engine: automations, masters, rows, bus, own, call, close }
}

/** A call's output; a refusal fails the test with its outcome. */
const outputOf = (outcome: { ok: boolean; output?: unknown }): unknown => {
  if (!outcome.ok) throw new Error(`refused: ${JSON.stringify(outcome)}`)
  return outcome.output
}

interface Check {
  problems: string[]
  on: boolean
  reason: string | null
}

interface Rules {
  rules: { id: string; next: string | null }[]
}

describe('the Lights body’s light rules (ADR-0068 decision 4)', () => {
  it('saves a rule that calls only its own actions and alert after its dry run, off while a call asks (condition 5)', async () => {
    const t = await setup()
    const spec = onRang(glow, { alert: { text: 'The synthetic timer rang.' } })
    const check = outputOf(await t.call('checkOwn', { spec })) as Check
    expect(check).toMatchObject({
      problems: [],
      summary: expect.any(String) as unknown,
      on: false,
      reason: expect.stringMatching(/asks first/) as unknown,
      next: null,
      // It hears another portal's event: nothing is said about now, not even "no event yet".
      fires: null,
      verdict: READS_ELSEWHERE,
      warnings: [],
    })
    const saved = await t.call('saveOwn', { title: '  Timer glow  ', spec })
    expect(saved).toMatchObject({
      ok: true,
      output: { id: 'core.lights1', title: 'Timer glow', on: false, reason: check.reason },
    })
    expect(await t.engine.get('core.lights1')).toMatchObject({
      owner: 'core',
      source: 'owner',
      on: false,
    })
    // Switched on only once its call is at Auto; nothing here writes a `may`.
    const on = { id: 'core.lights1', on: true }
    expect(await t.call('switchOwn', on)).toMatchObject({
      ok: false,
      status: 409,
      error: 'cant_switch_on',
    })
    await t.masters.update(lights, { may: { 'hue.glow': 'auto' } })
    expect(await t.call('switchOwn', on)).toEqual({ ok: true, output: on })
    expect(await t.call('saveOwn', { title: 'Timer glow too', spec })).toMatchObject({
      ok: true,
      output: { id: 'core.lights2', on: true, reason: null },
    })
    // Each write and each refusal has its row, never with the input; the check has none.
    expect(t.rows.map((r) => [r.callerKind, r.callerId, r.action, r.outcome])).toEqual([
      ['http', 'hue', 'automations.saveOwn', 'ok'],
      ['http', 'hue', 'automations.switchOwn', 'cant_switch_on'],
      ['http', 'hue', 'automations.switchOwn', 'ok'],
      ['http', 'hue', 'automations.saveOwn', 'ok'],
    ])
    for (const r of t.rows) expect(Object.keys(r).sort()).toEqual(ROW_KEYS)
    expect(JSON.stringify(t.rows)).not.toMatch(/Timer glow|synthetic timer|zorbtimer|"7"/)
    t.close()
  })

  it('refuses a spec past the bound with invalid_automation, saving nothing (condition 3)', async () => {
    const t = await setup()
    const choice = {
      ...onRang({ call: 'hue.glow', input: { light: { param: 'bulb' } } }),
      params: { bulb: { type: 'choice', label: 'Bulb', from: 'zorbtimer.list', default: '7' } },
    }
    const cases: [string, object, RegExp][] = [
      ['another portal’s action', onRang(glow, start), /"zorbtimer\.start" isn't this portal's/],
      ['the lock', onRang({ call: 'hue.lock', input: { key: 'k1' } }), /"hue\.lock" is the lock's/],
      [
        'an alias of the lock',
        onRang({ call: 'hue.holdRed', input: { key: 'k1' } }),
        /"hue\.holdRed" is the lock's/,
      ],
      ['the unlock-all', onRang({ call: 'hue.unlockAll', input: {} }), /"hue\.unlockAll" is the/],
      ['a nudge', onRang(glow, { nudge: { name: 'zorbtimer.nag' } }), /never starts a nudge/],
      ['a choice read elsewhere', choice, /"zorbtimer\.list" isn't this portal's own read/],
      ['no call', onRang({ alert: { text: 'Rang.' } }), /calls at least one/],
    ]
    for (const [what, spec, problem] of cases) {
      const check = outputOf(await t.call('checkOwn', { spec })) as Check
      expect(
        check.problems.some((p) => problem.test(p)),
        what,
      ).toBe(true)
      expect(check.on, what).toBe(false)
      expect(await t.call('saveOwn', { title: 'Refused', spec }), what).toMatchObject({
        ok: false,
        status: 422,
        error: 'invalid_automation',
        message: expect.stringMatching(problem) as unknown,
      })
    }
    expect((await t.engine.list()).map((v) => v.id)).toEqual(['hue.nightOff'])
    expect(t.rows.map((r) => r.outcome)).toEqual(cases.map(() => 'invalid_automation'))
    t.close()
  })

  it('refuses every caller but the door before reading the input, and audits each (condition 1)', async () => {
    const t = await setup()
    const callers: (Caller | undefined)[] = [
      undefined,
      { kind: 'plugin', id: 'hue' },
      { kind: 'automation', id: 'core.lights1' },
      { kind: 'nudge', id: 'zorbtimer.nag' },
      { kind: 'assistant', id: 'loop' },
      { kind: 'telegram', id: 'terminal' },
      { kind: 'core', id: 'shell' },
      // The door's ids, but not a caller the door made: a token named so, say.
      { kind: 'http', id: 'hue' },
      { kind: 'http', id: 'admin' },
    ]
    for (const name of OWN) {
      for (const caller of callers) {
        let read = false
        const input = {
          get spec() {
            read = true
            return onRang(glow)
          },
          get id() {
            read = true
            return 'core.lights1'
          },
        }
        const outcome = await t.host.call(name, input, caller === undefined ? {} : { caller })
        expect(outcome, `${name} ${caller?.kind ?? 'none'}`).toMatchObject({
          ok: false,
          error: 'not_allowed',
        })
        expect(read).toBe(false)
      }
    }
    expect(t.rows).toHaveLength(OWN.length * callers.length)
    expect(t.rows.every((r) => r.outcome === 'not_allowed')).toBe(true)
    // Defence in depth: a context no door served, or one served to a portal's code.
    const ctx = t.host.context('automations', new AbortController().signal)
    const run = (c: typeof ctx) =>
      t.own.action('automations.saveOwn')?.run({ title: 'Direct', spec: onRang(glow) }, c)
    await expect(run(ctx)).rejects.toMatchObject({ code: 'not_allowed' })
    await expect(run(servedBy(ctx, { kind: 'plugin', id: 'hue' }))).rejects.toMatchObject({
      code: 'not_allowed',
    })
    expect((await t.engine.list()).map((v) => v.id)).toEqual(['hue.nightOff'])
    t.close()
  })

  it('switches, replaces and removes light rules only: never a default or a rule that calls another portal (condition 4)', async () => {
    const t = await setup()
    await t.masters.update(lights, { may: { 'hue.glow': 'auto' } })
    // One Silas saved that calls another portal too, beside the portal's default.
    const mixed = onRang(glow, start)
    await t.engine.create({ slug: 'chat1', title: 'Mixed', spec: mixed, source: 'owner' })
    const refused = { ok: false, status: 409, error: 'not_allowed' }
    for (const id of ['hue.nightOff', 'core.chat1']) {
      expect(await t.call('switchOwn', { id, on: false }), id).toMatchObject(refused)
      expect(await t.call('removeOwn', { id }), id).toMatchObject(refused)
      const over = { title: 'Taken over', spec: onRang(glow), replaces: id }
      expect(await t.call('saveOwn', over), id).toMatchObject(refused)
    }
    expect(await t.call('removeOwn', { id: 'core.none' })).toMatchObject({
      ok: false,
      status: 404,
      error: 'unknown_automation',
    })
    expect(await t.engine.get('hue.nightOff')).toMatchObject({ title: 'Night off', on: false })
    expect(await t.engine.get('core.chat1')).toMatchObject({
      title: 'Mixed',
      spec: { actions: [{}, {}] },
    })
    // A light rule: saved on, replaced keeping its switch, off once its call asks again, removed.
    const id = 'core.lights1'
    expect(
      outputOf(await t.call('saveOwn', { title: 'Timer glow', spec: onRang(glow) })),
    ).toMatchObject({ id, on: true })
    const brighter = { title: 'Timer glow, again', spec: onRang(glow, glow), replaces: id }
    expect(await t.call('saveOwn', brighter)).toMatchObject({ ok: true, output: { id, on: true } })
    await t.masters.update(lights, { may: { 'hue.glow': 'ask' } })
    expect(await t.call('saveOwn', { ...brighter, title: 'Timer glow, asks' })).toMatchObject({
      ok: true,
      output: { id, on: false, reason: expect.stringMatching(/asks first/) as unknown },
    })
    expect(await t.call('removeOwn', { id })).toEqual({ ok: true, output: { id, removed: true } })
    expect(await t.engine.get(id)).toBeUndefined()
    t.close()
  })

  it('ownFor lists only the automations whose calls are the caller’s own, with no audit row', async () => {
    const t = await setup()
    await t.masters.update(lights, { may: { 'hue.glow': 'auto' } })
    outputOf(await t.call('saveOwn', { title: 'Timer glow', spec: onRang(glow) }))
    const at = { trigger: { at: '21:30' }, actions: [glow] }
    for (const [slug, title, spec] of [
      ['chat1', 'Mixed', onRang(glow, start)],
      ['chat2', 'Glow from a chat', at],
      ['chat3', 'Timer only', onRang(start)],
    ] as const) {
      await t.engine.create({ slug, title, spec, on: slug === 'chat2', source: 'owner' })
    }
    const before = t.rows.length
    for (const caller of [door, ownersDoorCaller('admin')]) {
      const { rules } = outputOf(await t.call('ownFor', {}, caller)) as Rules
      expect(rules.map((r) => r.id).sort()).toEqual(['core.chat2', 'core.lights1'])
      expect(rules.find((r) => r.id === 'core.chat2')).toMatchObject({
        title: 'Glow from a chat',
        summary: expect.any(String) as unknown,
        on: true,
        reason: null,
        next: expect.stringMatching(/T21:30:00/) as unknown,
        spec: at,
      })
    }
    expect(t.rows).toHaveLength(before)
    t.close()
  })

  it('eventsFor lists the events of the portals that are on, in words, with no value and no audit row (#1262)', async () => {
    const t = await setup()
    const before = t.rows.length
    const rang = {
      topic: 'zorbtimer.rang',
      portal: 'zorbtimer',
      portalName: 'Zorbtimer',
      label: null,
      description: 'The synthetic timer rang.',
      fields: ['minutes'],
    }
    expect(outputOf(await t.call('eventsFor', {}))).toEqual({ events: [rang] })
    expect(t.rows).toHaveLength(before)
    // A portal that is off sends nothing, so it names nothing.
    const off = new AutomationOwnActions({
      engine: () => t.engine,
      registry: new PluginRegistry([lights], [timer]),
      mayFor: (name) => t.host.mayFor(name),
      locks: () => Promise.resolve(lightRuleLocks(NUDGE_DEFAULTS)),
      profile: () => testProfile(),
      log: silentLogger(),
    })
    const ctx = servedBy(t.host.context('automations', new AbortController().signal), door)
    expect(await off.action('automations.eventsFor')?.run({}, ctx)).toEqual({ events: [] })
    t.close()
  })

  it('checkOwn is no oracle on another portal’s latest payload: a high and a low value answer alike, with no value, reading or age (condition 6)', async () => {
    const t = await setup()
    t.bus.publish('zorbtimer.rang', { minutes: 4321 }, { retain: true })
    const at = { trigger: { at: '21:30' }, actions: [glow] }
    const reading = (value: number) => ({
      ...at,
      conditions: [{ latest: 'zorbtimer.rang', path: 'minutes', op: 'gt', value }],
    })
    // The engine's dry run reads the payload: a high and a low value answer differently there.
    const dry = await t.engine.dryRun({ spec: reading(5000) })
    expect(JSON.stringify(dry)).toContain('4321')
    expect(dry.verdict.fires).toBe(false)
    expect((await t.engine.dryRun({ spec: reading(1) })).verdict.fires).toBe(true)
    // A check on another portal (ADR-0088) is the same: the admin's dry run asks it and reads it.
    const asking = (value: number) => ({
      ...at,
      conditions: [{ check: 'zorbtimer.left', path: 'minutes', op: 'gt', value }],
    })
    expect((await t.engine.dryRun({ spec: asking(5000), ask: true })).verdict.fires).toBe(false)
    expect((await t.engine.dryRun({ spec: asking(1), ask: true })).verdict.fires).toBe(true)
    // The body's check answers both alike, and so for another portal's trigger or an answer.
    const closed = { fires: null, verdict: READS_ELSEWHERE }
    const checks: unknown[] = []
    for (const spec of [
      reading(5000),
      reading(1),
      asking(5000),
      asking(1),
      { ...onRang(glow), conditions: [{ payload: 'minutes', op: 'gt', value: 1 }] },
      { trigger: { answer: { alert: 'core.automation' } }, actions: [glow] },
    ]) {
      const check = await t.call('checkOwn', { spec })
      expect(check, JSON.stringify(spec)).toMatchObject({ ok: true, output: closed })
      checks.push(check)
    }
    expect(JSON.stringify(checks)).not.toMatch(/4321|ageSeconds|"value"|"payload"/)
    // A rule that reads nothing of another portal's still gets its real verdict.
    expect(await t.call('checkOwn', { spec: at })).toMatchObject({
      ok: true,
      output: {
        problems: [],
        fires: true,
        verdict: 'it would run at its next time',
        next: expect.stringMatching(/T21:30:00/) as unknown,
      },
    })
    t.close()
  })

  it('keeps the shipped lock and unlock-all actions out of a light rule when the settings point the lock elsewhere (condition 3)', async () => {
    const t = await setup({
      locks: {
        lockAction: 'zorbtimer.start',
        unlockAction: 'zorbtimer.start',
        unlockAllAction: 'zorbtimer.start',
      },
    })
    for (const action of [
      { call: 'hue.lock', input: { key: 'k1' } },
      { call: 'hue.unlockAll', input: {} },
    ]) {
      const spec = { trigger: { at: '21:30' }, actions: [action] }
      expect(await t.call('saveOwn', { title: 'Unlock nightly', spec }), action.call).toMatchObject(
        {
          ok: false,
          status: 422,
          error: 'invalid_automation',
          message: expect.stringMatching(/is the lock's own/) as unknown,
        },
      )
    }
    expect((await t.engine.list()).map((v) => v.id)).toEqual(['hue.nightOff'])
    t.close()
  })

  it('refuses a new rule once the home holds the most light rules, and a title past 100 characters (condition 11)', async () => {
    const t = await setup({ maxRules: 2 })
    for (const title of ['One', 'Two']) {
      outputOf(await t.call('saveOwn', { title, spec: onRang(glow) }))
    }
    expect(await t.call('saveOwn', { title: 'Three', spec: onRang(glow) })).toMatchObject({
      ok: false,
      status: 409,
      error: 'too_many_rules',
    })
    // A replace adds none, so it still saves.
    const again = { title: 'One again', spec: onRang(glow), replaces: 'core.lights1' }
    expect(await t.call('saveOwn', again)).toMatchObject({ ok: true })
    const long = { title: 'x'.repeat(101), spec: onRang(glow), replaces: 'core.lights1' }
    expect(await t.call('saveOwn', long)).toMatchObject({ ok: false, error: 'invalid_input' })
    expect((await t.engine.list()).filter((v) => v.id.startsWith('core.'))).toHaveLength(2)
    t.close()
  })
})

describe('the allow-list (ADR-0068 condition 2)', () => {
  const portal = (id: string, uses: string[]): PluginDef =>
    definePlugin({
      manifest: defineManifest({
        id,
        name: id,
        version: '0.0.0',
        description: 'test',
        apiVersion: SDK_API_VERSION,
        uses,
      }),
    })

  it('admits the five for the lights portal only; a second portal naming them is refused at registration', () => {
    expect(() => new PluginRegistry([lights, timer])).not.toThrow()
    expect(usesTargets([lights])).toEqual([])
    expect(() => new PluginRegistry([portal('zorbulon', ['automations.saveOwn'])])).toThrow(
      /core's/,
    )
    expect(() => new PluginRegistry([portal('red-light', ['automations.ownFor'])])).toThrow(
      /core's/,
    )
    expect(() => new PluginRegistry([portal('hue', ['automations.saveOwnX'])])).toThrow(/core's/)
    expect(() => new PluginRegistry([portal('automations', [])])).toThrow(/reserved/)
    // Only a portal with the lock-rule pairs files a `nudge` proposal: the lights portal doesn't.
    expect(onCoreAllowList('hue')).toBe(false)
    expect(onCoreAllowList('red-light')).toBe(true)
  })
})

describe('POST /v1/actions/automations.saveOwn', () => {
  it('opens for the lights portal’s exact scope, wired through core, and audits the door’s refusal', async () => {
    const home = await tempHome()
    const admin = randomToken()
    const core = await startCore(testConfig(home.home, { bootstrapToken: admin }), {
      stdout: false,
      plugins: [lights, timer],
    })
    const widget = randomToken()
    const other = randomToken()
    core.tokens.addEphemeral(widget, 'hue', ['plugin:hue'])
    core.tokens.addEphemeral(other, 'zorbtimer', ['plugin:zorbtimer'])
    const api = async (path: string, token: string, body?: object) => {
      const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      return { status: res.status, body: (await res.json()) as Record<string, unknown> }
    }
    try {
      const body = { title: 'Timer glow', spec: onRang(glow) }
      expect((await api('/actions/automations.saveOwn', other, body)).status).toBe(403)
      expect(await api('/actions/automations.saveOwn', widget, body)).toMatchObject({
        status: 200,
        body: { output: { id: 'core.lights1', on: false } },
      })
      const reach = { title: 'Reach', spec: onRang(start) }
      expect(await api('/actions/automations.saveOwn', widget, reach)).toMatchObject({
        status: 422,
        body: { error: 'invalid_automation' },
      })
      expect(await api('/actions/automations.eventsFor', widget, {})).toMatchObject({
        status: 200,
        body: { output: { events: [{ topic: 'zorbtimer.rang' }] } },
      })
      expect(await api('/actions/automations.ownFor', widget, {})).toMatchObject({
        status: 200,
        body: { output: { rules: [{ id: 'core.lights1', title: 'Timer glow' }] } },
      })
      // They ship at auto in the lights portal's master, where the owner sets Never.
      expect(JSON.stringify((await api('/masters', admin)).body)).toContain(
        '{"action":"automations.saveOwn","label":"Save a light rule","mutates":true,"may":"auto"}',
      )
      const audit = (await api('/audit?limit=20', admin)).body.rows as AuditRow[]
      expect(audit.map((r) => [r.callerKind, r.callerId, r.action, r.outcome]).reverse()).toEqual([
        ['http', 'none', 'automations.saveOwn', 'forbidden'],
        ['http', 'hue', 'automations.saveOwn', 'ok'],
        ['http', 'hue', 'automations.saveOwn', 'invalid_automation'],
      ])
    } finally {
      await core.stop('test done')
      await home.cleanup()
    }
  })
})
