// The owner's OK for one automation (#1353, ADR-0082): a ticked Save on the desktop's list or the
// hub's switch lets that automation's own `ask` calls run; a change to its spec or a value that
// applies makes it lapse; `never`, another automation, Silas and an item marked outside are judged
// as before; Silas's tool and Telegram's Confirm never give it. Audited with ids only. The fake AI
// client, a synthetic portal, a fake clock and invented words only.
import type Anthropic from '@anthropic-ai/sdk'
import {
  defineAction,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  EventId,
  implement,
  SDK_API_VERSION,
} from '@silas/sdk'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply } from '../src/ai/fake-client.ts'
import { DESKTOP_PLAN_CHAT } from '../src/assistant/actions.ts'
import { AUTOMATIONS_ACTION } from '../src/assistant/prompt.ts'
import { OK_AUDIT_ACTION } from '../src/automations/engine.ts'
import { CallAudit } from '../src/plugins/audit.ts'
import { RAN_UNDER_OK } from '../src/plugins/host.ts'
import { toolName } from '../src/plugins/tools.ts'
import { testApp, type TestApp } from './helpers.ts'

/** What the synthetic portal was asked to do. */
let glowed: unknown[] = []
/** What `zorbulon.settle` waits for. */
let gate: Promise<void> = Promise.resolve()

const zorbulon = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Glow',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
    // The glow ships as ask; the hum the owner set to Never.
    master: defineMaster({ may: { 'zorbulon.glow': 'ask', 'zorbulon.hum': 'ask' } }),
  }),
  events: [
    defineEvent({
      topic: 'zorbulon.switched',
      label: "a synthetic room's glow goes on or off",
      description: 'Sent when a synthetic room goes from dark to lit or back. Carries its id.',
      payload: z.object({ roomId: EventId, on: z.boolean() }),
      retain: false,
    }),
  ],
  actions: [
    implement(
      defineAction({
        name: 'zorbulon.glow',
        label: 'Set the glow',
        description: 'Sets a synthetic room’s glow to a level.',
        input: z.object({ level: z.int().min(0).max(9) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (input) => {
        glowed.push(input)
        return { ok: true }
      },
    ),
    // A read that waits until the test lets it go: a run that is going, mid-way.
    implement(
      defineAction({
        name: 'zorbulon.settle',
        label: 'Settle the glow',
        description: 'Waits for the synthetic room to settle.',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
      }),
      async () => {
        await gate
        return { ok: true }
      },
    ),
    implement(
      defineAction({
        name: 'zorbulon.hum',
        label: 'Hum a tune',
        description: 'Makes the synthetic room hum.',
        input: z.object({}),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      () => ({ ok: true }),
    ),
  ],
})

const clock = new Date('2030-03-20T12:00:00.000Z')

/** When a synthetic room's glow changes, set the glow to the level setting (3 unless changed). */
const glowSpec = (
  call = 'zorbulon.glow',
  input: Record<string, unknown> = { level: { param: 'level' } },
) =>
  JSON.stringify({
    trigger: { event: 'zorbulon.switched' },
    conditions: [],
    actions: [{ call, input }],
    // Only when the call reads it: a setting nothing reads is a problem (#1352).
    params: JSON.stringify(input).includes('"param":"level"')
      ? { level: { type: 'number', label: 'Level', min: 0, max: 9, default: 3 } }
      : {},
    cooldownSeconds: 0,
  })

let ids = 0
const use = (input: unknown): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(AUTOMATIONS_ACTION),
  input,
  caller: { type: 'direct' },
})
const saving = (title: string, spec = glowSpec()) => ({ action: 'save', title, spec })

const app = async (replies: FakeReply[] = []) => {
  glowed = []
  const t = await testApp({
    plugins: [zorbulon],
    now: () => clock,
    automations: true,
    respond: () => replies.shift() ?? { text: 'It is on the list.' },
  })
  const token = (await t.tokens.create('bar', ['commands'])).token
  const post = async (path: string, body: unknown) =>
    (await (await t.call('POST', `/v1/commands/${path}`, { token, body })).json()) as {
      plan: { id: number; items: { n: number; show?: { okBox?: { text: string } } }[] } | null
      results: { n: number; ok: boolean; message: string }[]
    }
  return { t, post }
}

const viewOf = async (t: TestApp, title: string) =>
  (await t.automations?.list())?.find((a) => a.title === title)

/** The synthetic room's glow comes on: every automation on it gets the event. */
const switched = async (t: TestApp) => {
  t.bus.publish('zorbulon.switched', { roomId: 'r7', on: true }, { retain: false })
  await t.delivery?.idle()
  await t.automations?.idle()
}

const audited = (t: TestApp) => new CallAudit(t.db).newest(100)

describe('a ticked Save (#1353)', () => {
  it('makes the automation on, and its own call runs under its OK, audited; unticked it is off', async () => {
    const { t, post } = await app([
      { content: [use(saving('Glow by itself'))] },
      { text: 'On the list.' },
      { content: [use(saving('Glow when asked'))] },
      { text: 'On the list.' },
    ])
    const first = await post('plan', { text: 'Make the glow follow the room, without asking me.' })
    // The box is there, unticked: core gives the words, the desktop draws it.
    expect(first.plan?.items[0]?.show?.okBox?.text).toBe(
      'Without asking: this automation may set the glow by itself.',
    )
    const saved = await post(`plan/${String(first.plan?.id)}/run`, { keep: [1], ok: [1] })
    expect(saved.results[0]?.message).toMatch(
      /^Saved: .+\. It is on and runs without asking\. Find it on the hub's Automations page\.$/,
    )
    expect(saved.results[0]?.message).not.toContain('When a synthetic room')
    const mine = await viewOf(t, 'Glow by itself')
    expect(mine).toMatchObject({ on: true, ok: 'held', asks: ['zorbulon.glow'] })
    // `may` itself is untouched.
    expect(await t.host.mayFor('zorbulon.glow')).toBe('ask')

    await switched(t)
    expect(glowed).toEqual([{ level: 3 }])
    const rows = await audited(t)
    expect(rows).toContainEqual(
      expect.objectContaining({
        callerKind: 'automation',
        callerId: mine?.id,
        action: 'zorbulon.glow',
        outcome: RAN_UNDER_OK,
      }),
    )
    expect(rows).toContainEqual(
      expect.objectContaining({
        callerId: mine?.id,
        action: OK_AUDIT_ACTION,
        outcome: 'given:desktop',
      }),
    )
    // Ids only: never a spec, a title or a value.
    expect(JSON.stringify(rows)).not.toMatch(/Glow by itself|level|"3"/)

    // Unticked, it is saved off as before, with no OK.
    const second = await post('plan', { text: 'And one that asks.' })
    const off = await post(`plan/${String(second.plan?.id)}/run`, { keep: [1] })
    expect(off.results[0]?.message).toContain('Saved, switched off: ')
    expect(off.results[0]?.message).toContain('Switch on "Runs without asking"')
    expect(await viewOf(t, 'Glow when asked')).toMatchObject({ on: false, ok: 'none' })
  })

  it('lapses once its spec or a value that applies changes, and asks again until given again', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const made = await engine.create({ slug: 'glow', title: 'Glow', spec: JSON.parse(glowSpec()) })
    await engine.giveOk(made.id, 'hub')
    await engine.edit(made.id, { on: true })
    await switched(t)
    expect(glowed).toEqual([{ level: 3 }])

    // A value that applies changes: the OK no longer holds, and the call is refused.
    await engine.edit(made.id, { params: { level: 5 } })
    expect(await engine.get(made.id)).toMatchObject({ ok: 'lapsed', on: true })
    await switched(t)
    expect(glowed).toEqual([{ level: 3 }])
    expect(await audited(t)).toContainEqual(
      expect.objectContaining({ callerId: made.id, action: 'zorbulon.glow', outcome: 'needs_ok' }),
    )
    // Given again, it runs; a change of the spec makes it lapse the same way.
    await engine.giveOk(made.id, 'hub')
    await switched(t)
    expect(glowed).toEqual([{ level: 3 }, { level: 5 }])
    await engine.edit(made.id, { spec: JSON.parse(glowSpec('zorbulon.glow', { level: 1 })) })
    expect(await engine.get(made.id)).toMatchObject({ ok: 'lapsed' })
    await switched(t)
    expect(glowed).toHaveLength(2)
  })

  it('never lifts Never, and another automation and Silas on the same action still ask', async () => {
    const { t } = await app([
      {
        content: [
          {
            type: 'tool_use',
            id: 'toolu_glow',
            name: toolName('zorbulon.glow'),
            input: { level: 7 },
            caller: { type: 'direct' },
          },
        ],
      },
      { text: 'Held for the owner.' },
    ])
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    // The owner sets the hum to Never: its OK, though given, lets nothing through.
    await t.masters.update(zorbulon, { may: { 'zorbulon.hum': 'never' } })
    const hum = await engine.create({
      slug: 'hum',
      title: 'Hum',
      spec: JSON.parse(glowSpec('zorbulon.hum', {})),
    })
    await engine.giveOk(hum.id, 'hub')
    await engine.edit(hum.id, { on: true })
    // Another automation on the glow, with no OK of its own, beside one that has it.
    const other = await engine.create({
      slug: 'other',
      title: 'Other',
      spec: JSON.parse(glowSpec()),
    })
    await engine.edit(other.id, { on: true })
    await switched(t)
    const rows = await audited(t)
    expect(rows).toContainEqual(
      expect.objectContaining({ callerId: hum.id, action: 'zorbulon.hum', outcome: 'not_allowed' }),
    )
    expect(rows).toContainEqual(
      expect.objectContaining({ callerId: other.id, action: 'zorbulon.glow', outcome: 'needs_ok' }),
    )
    expect(glowed).toEqual([])

    // Silas's own call on the glow, in a turn Silas started, is held as before.
    const glow = await engine.create({ slug: 'glow', title: 'Glow', spec: JSON.parse(glowSpec()) })
    await engine.giveOk(glow.id, 'hub')
    const turn = await t.assistant.ask(
      'telegram',
      '1',
      'Morning check.',
      AbortSignal.timeout(5000),
      {
        started: true,
      },
    )
    expect(turn.held).toMatchObject([{ action: 'zorbulon.glow' }])
    expect(glowed).toEqual([])
  })

  it('gives no OK to an item marked outside, nor through any input of Silas’s tool or a Confirm', async () => {
    const { t, post } = await app()
    // An item that may come from text the owner didn't type, ticked in the request all the same.
    const { plan } = await t.plans.add(DESKTOP_PLAN_CHAT, [
      {
        tool: toolName(AUTOMATIONS_ACTION),
        action: AUTOMATIONS_ACTION,
        label: 'See, switch and make automations',
        input: saving('From outside'),
        outside: true,
      },
    ])
    expect((plan?.items[0]?.show as { okBox?: unknown } | undefined)?.okBox).toBeUndefined()
    const run = await post(`plan/${String(plan?.id)}/run`, { keep: [1], ok: [1] })
    expect(run.results[0]?.ok).toBe(true)
    expect(await viewOf(t, 'From outside')).toMatchObject({ on: false, ok: 'none' })

    // Every input of Silas's tool, an OK field tried too, and the question's Confirm: none gives it.
    const call = (input: unknown) => t.host.call(AUTOMATIONS_ACTION, input)
    const asked = await call({ ...saving('Asked for'), ok: true })
    const id = (asked as { output: { confirm: { id: number } } }).output.confirm.id
    await t.confirms.pressFromHub(id, 'confirm', AbortSignal.timeout(5000))
    const made = await viewOf(t, 'Asked for')
    for (const input of [
      { action: 'on', n: made?.n, ok: true },
      { action: 'show', n: made?.n },
      { action: 'draft', spec: glowSpec(), ok: true },
    ]) {
      await call(input)
    }
    expect(await viewOf(t, 'Asked for')).toMatchObject({ ok: 'none' })

    // A change of one that holds the OK, confirmed without the tick, takes it away.
    if (made === undefined) throw new Error('not saved')
    await t.automations?.giveOk(made.id, 'hub')
    const change = await call({ ...saving('Asked for'), replaces: made.n })
    const changeId = (change as { output: { confirm: { id: number } } }).output.confirm.id
    await t.confirms.pressFromHub(changeId, 'confirm', AbortSignal.timeout(5000))
    expect(await viewOf(t, 'Asked for')).toMatchObject({ ok: 'none' })
    expect(await audited(t)).toContainEqual(
      expect.objectContaining({
        callerId: made.id,
        action: OK_AUDIT_ACTION,
        outcome: 'taken:replaced',
      }),
    )
  })
})

describe('what the OK never reaches (#1353, review)', () => {
  /** A spec of calls in order, on the level setting where a call names it. */
  const specOf = (...calls: { call: string; input: Record<string, unknown> }[]) => ({
    trigger: { event: 'zorbulon.switched' },
    conditions: [],
    actions: calls,
    params: { level: { type: 'number', label: 'Level', min: 0, max: 9, default: 3 } },
    cooldownSeconds: 0,
  })
  const glow = { call: 'zorbulon.glow', input: { level: { param: 'level' } } }

  it('lets no run that started before the OK gain it, though its automation now holds one', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const made = await engine.create({
      slug: 'settle',
      title: 'Settle then glow',
      spec: specOf({ call: 'zorbulon.settle', input: {} }, glow),
      on: true,
    })
    let release = (): void => undefined
    gate = new Promise((r) => {
      release = r
    })
    // A run starts on level 3 with no OK, and waits mid-way.
    t.bus.publish('zorbulon.switched', { roomId: 'r7', on: true }, { retain: false })
    await t.delivery?.idle()
    // Meanwhile the owner changes the value and gives the OK to the automation as it is now.
    await engine.edit(made.id, { params: { level: 5 } })
    await engine.giveOk(made.id, 'hub')
    release()
    await engine.idle()
    // The run that was going asks as it did when it started: its call is refused.
    expect(glowed).toEqual([])
    expect(await audited(t)).toContainEqual(
      expect.objectContaining({ callerId: made.id, action: 'zorbulon.glow', outcome: 'needs_ok' }),
    )
    // A run that starts now, on what the OK covers, runs.
    gate = Promise.resolve()
    await switched(t)
    expect(glowed).toEqual([{ level: 5 }])
  })

  it('lapses when the owner later sets one of its calls that was Auto to ask', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    await t.masters.update(zorbulon, { may: { 'zorbulon.hum': 'auto' } })
    const made = await engine.create({
      slug: 'both',
      title: 'Glow and hum',
      spec: specOf(glow, { call: 'zorbulon.hum', input: {} }),
    })
    expect(await engine.giveOk(made.id, 'hub')).toMatchObject({
      ok: 'held',
      asks: ['zorbulon.glow'],
    })
    // The owner tightens the hum: the OK given while it was Auto no longer holds.
    await t.masters.update(zorbulon, { may: { 'zorbulon.hum': 'ask' } })
    expect(await engine.get(made.id)).toMatchObject({ ok: 'lapsed' })
    await engine.edit(made.id, { on: true })
    await switched(t)
    expect(glowed).toEqual([])
  })

  it('reads a waiting change as stale once a value was changed in the hub before the press', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const made = await engine.create({ slug: 'glow', title: 'Glow', spec: JSON.parse(glowSpec()) })
    const asked = await t.host.call(AUTOMATIONS_ACTION, { ...saving('Glow'), replaces: made.n })
    const id = (asked as { output: { confirm: { id: number } } }).output.confirm.id
    // A value the card never showed, set in the hub while the question waits.
    await engine.edit(made.id, { params: { level: 8 } })
    expect(await t.confirms.pressFromHub(id, 'confirm', AbortSignal.timeout(5000))).toContain(
      'changed since',
    )
  })

  it('tells Silas no step for an ask call its OK covers when it switches one on', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const made = await engine.create({ slug: 'glow', title: 'Glow', spec: JSON.parse(glowSpec()) })
    const on = () => t.host.call(AUTOMATIONS_ACTION, { action: 'on', n: made.n })
    expect(await on()).toMatchObject({ ok: true, output: { needsOk: [{ may: 'ask' }] } })
    await engine.edit(made.id, { on: false })
    await engine.giveOk(made.id, 'hub')
    const held = await on()
    expect(held).toMatchObject({ ok: true, output: { automation: { on: true } } })
    expect((held as { output: { needsOk?: unknown } }).output.needsOk).toBeUndefined()
  })
})

describe('the hub’s "Runs without asking" switch (#1353)', () => {
  it('gives the OK and takes it away on an admin session, and says when it lapsed', async () => {
    const { t } = await app()
    const engine = t.automations
    if (engine === undefined) throw new Error('no engine')
    const made = await engine.create({ slug: 'glow', title: 'Glow', spec: JSON.parse(glowSpec()) })
    const flip = (ok: boolean, token = t.admin) =>
      t.call('POST', `/v1/automations/${made.id}/ok`, { token, body: { ok } })
    const narrow = (await t.tokens.create('bar', ['commands'])).token
    expect((await flip(true, narrow)).status).toBe(403)
    expect(await engine.get(made.id)).toMatchObject({ ok: 'none' })

    expect(await (await flip(true)).json()).toMatchObject({ ok: 'held', asks: ['zorbulon.glow'] })
    await engine.edit(made.id, { params: { level: 6 } })
    expect(await engine.get(made.id)).toMatchObject({ ok: 'lapsed' })
    expect(await (await flip(false)).json()).toMatchObject({ ok: 'none' })
    const rows = await audited(t)
    expect(rows.filter((r) => r.action === OK_AUDIT_ACTION).map((r) => r.outcome)).toEqual([
      'taken:hub',
      'given:hub',
    ])
  })
})
