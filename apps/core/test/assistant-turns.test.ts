// The turns' record (ADR-0065, #1199): every turn kept apart from chat memory, with the fake AI
// client, a fake clock and a synthetic lights portal only.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement } from '@silas/sdk'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { Assistant } from '../src/assistant/assistant.ts'
import {
  claimsChange,
  correctionOf,
  TurnMarks,
  turnMarks,
  type TurnFacts,
} from '../src/assistant/marks.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { FindingsStore } from '../src/findings/store.ts'
import { heldHandler, heldPayload, registerHeld } from '../src/confirm/held.ts'
import { Plans } from '../src/confirm/plan.ts'
import { GIST_CHARS, inputGist, TurnHistory, type NewTurn } from '../src/assistant/turns.ts'
import { openDatabase, type Db } from '../src/db/client.ts'
import { migrate } from '../src/db/migrate.ts'
import { assistantMessages } from '../src/db/schema/core.ts'
import { CORE_MIGRATIONS } from '../src/db/sources.ts'
import {
  closeMark,
  forgetTurns,
  formatMark,
  listMarks,
  listTurns,
  parseForgetArgs,
  parseMarksArgs,
  parseTurnsArgs,
} from '../src/ops/turns.ts'
import { resolvePaths } from '../src/paths.ts'
import { silentLogger, testApp, testConfig } from './helpers.ts'

const lights = definePlugin({
  manifest: defineManifest({
    id: 'lights',
    name: 'Lights',
    version: '0.1.0',
    description: 'Room lights.',
    apiVersion: 1,
  }),
  actions: [
    implement(
      defineAction({
        name: 'lights.status',
        description: 'Which rooms are on.',
        input: z.object({ room: z.string().optional() }),
        output: z.object({ on: z.array(z.string()) }),
      }),
      () => ({ on: ['den'] }),
    ),
    implement(
      defineAction({
        name: 'lights.set',
        label: 'Switch a room',
        description: 'Turns a room on or off.',
        input: z.object({ room: z.string(), on: z.boolean() }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (input) => {
        if (input.room === 'attic') throw new Error('the attic has no lights')
        return { ok: true }
      },
    ),
  ],
})

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})
const script =
  (...replies: (FakeReply | Error)[]): FakeResponder =>
  () => {
    const next = replies.shift() ?? { text: 'Done.' }
    if (next instanceof Error) throw next
    return next
  }

/** Silas on a fake clock, with the record, or a record of the test's own. */
async function silas(respond: FakeResponder, opts: { turns?: (db: Db) => TurnHistory } = {}) {
  const clock = { ms: Date.UTC(2030, 0, 1, 9, 0) }
  const now = () => new Date(clock.ms)
  const t = await testApp({ plugins: [lights], respond })
  const turns = new TurnHistory(t.db)
  const marks = new TurnMarks(t.db)
  const plans: Plans = new Plans({
    db: t.db,
    host: t.host,
    may: (action) => assistant.may(action),
    portalName: (id) => id,
    log: silentLogger(),
    now,
    settled: (plan, answer) => turns.settlePlan(plan, answer, now()),
  })
  const assistant: Assistant = new Assistant({
    plans,
    store: t.assistant.store,
    memory: new ChatMemory(t.db),
    turns: opts.turns?.(t.db) ?? turns,
    marks,
    host: t.host,
    ai: t.ai,
    log: silentLogger(),
    profile: () => t.profile.get(),
    now,
  })
  const ask = (channel: 'telegram' | 'hub' | 'desktop', chat: string, text: string, o = {}) =>
    assistant.ask(channel, chat, text, AbortSignal.timeout(10_000), o)
  return { t, clock, assistant, turns, marks, plans, now, ask }
}

describe('inputGist (#1199)', () => {
  it('keeps keys, numbers, booleans and single words, writes … for text, and stays short', () => {
    expect(inputGist({ room: 'den', on: true, level: 40, at: '07:30' })).toBe(
      'room=den on=true level=40 at=07:30',
    )
    expect(inputGist({ note: 'Zorbulon ate the moon', items: [1, 2, 3], deep: { a: 1 } })).toBe(
      'note=… items=[3] deep=…',
    )
    expect(inputGist({ word: 'x'.repeat(25), mail: 'a@example.com' })).toBe('word=… mail=…')
    const long = inputGist(Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`key${i}`, i])))
    expect(long.length).toBeLessThanOrEqual(GIST_CHARS)
    expect(long.endsWith(' …')).toBe(true)
  })
})

describe('the turns record (#1199)', () => {
  it('keeps every turn on two channels, with what was said, sent and run, past memoryTurns', async () => {
    const s = await silas(
      script(
        { content: [use('lights_status', { room: 'den' })] },
        { text: 'The den lights are on.' },
        // A late message holds its write (#86), and its answer starts with core's line.
        { content: [use('lights_set', { room: 'den', on: false })] },
        { text: 'That is waiting for your Run.' },
        { text: 'Lights are fine.' },
      ),
    )
    await s.t.assistant.store.update({ limits: { memoryTurns: 1 } })
    const first = await s.ask('hub', 'hub', 'are the lights on in the den')
    s.clock.ms += 60_000
    const late = await s.ask('telegram', '4242', 'turn the lights off', {
      late: { sentAt: new Date(s.clock.ms - 3 * 3_600_000) },
    })
    s.clock.ms += 60_000
    await s.ask('telegram', '4242', 'lights still fine?')
    const rows = await s.turns.list()
    expect(rows.map((r) => [r.channel, r.chat, r.asked])).toEqual([
      ['telegram', '4242', 'lights still fine?'],
      ['telegram', '4242', 'turn the lights off'],
      ['hub', 'hub', 'are the lights on in the den'],
    ])
    const [, held, read] = rows
    expect(first.turn).toBe(read?.id)
    expect(late.turn).toBe(held?.id)
    expect(read).toMatchObject({
      answer: 'The den lights are on.',
      stop: 'answered',
      portals: ['lights'],
      ran: [{ tool: 'lights_status', writes: false, outcome: 'done', gist: 'room=den' }],
      held: null,
      rounds: 2,
      day: '2030-01-01',
    })
    expect(read?.models).toHaveLength(1)
    expect(read?.usd).toBeGreaterThan(0)
    // The answer as sent: core's late line first.
    expect(held?.answer).toBe(late.text)
    expect(held?.answer).not.toBe('That is waiting for your Run.')
    expect(held).toMatchObject({
      late: true,
      ran: null,
      held: [{ tool: 'lights_set', gist: 'room=den on=false' }],
    })
    // Chat memory kept one turn of the chat; the record kept all of them.
    expect(await s.t.db.orm.select().from(assistantMessages)).toHaveLength(4)
  })

  it('keeps a turn that threw before a tool ran with stop error, and rethrows', async () => {
    const s = await silas(script(new Error('zorbulon is down')))
    await expect(s.ask('hub', 'hub', 'lights?')).rejects.toThrow('zorbulon is down')
    const [row] = await s.turns.list()
    expect(row).toMatchObject({ asked: 'lights?', answer: null, stop: 'error', ran: null })
  })

  it('leaves the answer unchanged when the record cannot be written', async () => {
    const broken = {
      keep: () => Promise.reject(new Error('disk full')),
    } as unknown as TurnHistory
    const s = await silas(script({ text: 'Lights are on.' }), { turns: () => broken })
    const r = await s.ask('hub', 'hub', 'lights?')
    expect(r.text).toBe('Lights are on.')
    expect(r.turn).toBeUndefined()
  })
})

describe("a held change's answer on its turn (#1200)", () => {
  const off = (room: string) => ({ content: [use('lights_set', { room, on: false })] })
  const lateBy = (s: Awaited<ReturnType<typeof silas>>) => ({
    late: { sentAt: new Date(s.clock.ms - 3_600_000) },
  })

  it("keeps Run on its turn, another turn's Cancel, and runs an older payload with no turn", async () => {
    const s = await silas(
      script(off('den'), { text: 'Held.' }, off('hall'), { text: 'Held.' }, off('porch'), {
        text: 'Held.',
      }),
    )
    const a = await s.ask('telegram', '4242', 'lights off in the den', lateBy(s))
    const b = await s.ask('telegram', '4242', 'lights off in the hall', lateBy(s))
    const c = await s.ask('telegram', '4242', 'lights off on the porch', lateBy(s))
    const log = silentLogger()
    const run = heldHandler({ host: s.t.host, may: () => Promise.resolve('auto'), log, turns: s })
    const ctx = { chat: 4242, signal: AbortSignal.timeout(5000) }
    expect(await run(heldPayload(a.held ?? [], a.turn), 'run', ctx)).toContain('✅')
    // The kinds' Cancel, as core's questions call it.
    const cancels = new Map<string, (p: unknown) => Promise<unknown>>()
    registerHeld(
      {
        on: (kind, _h, _b, opts) => {
          const cancelled = opts?.cancelled
          if (cancelled !== undefined) cancels.set(kind, (p) => cancelled(p, 4242, 1))
        },
      },
      { host: s.t.host, may: () => Promise.resolve('auto'), log, turns: s },
    )
    await cancels.get('held')?.(heldPayload(b.held ?? [], b.turn))
    const answers = async () =>
      new Map((await s.turns.list()).map((r) => [r.id, r.heldAnswer] as const))
    expect(await answers()).toEqual(
      new Map([
        [c.turn, null],
        [b.turn, 'cancel'],
        [a.turn, 'run'],
      ]),
    )
    // A question asked before turns were kept: it runs as ever, and no row changes.
    expect(await run(heldPayload(c.held ?? []), 'run', ctx)).toContain('✅')
    expect((await s.turns.list()).find((r) => r.id === c.turn)?.heldAnswer).toBeNull()
    expect((await s.turns.list({ held: 'cancel' })).map((r) => r.id)).toEqual([b.turn])
    expect(parseTurnsArgs(['--held', 'cancel'])).toMatchObject({ held: 'cancel' })
    expect(() => parseTurnsArgs(['--held', 'maybe'])).toThrow(/Usage/)
  })

  it("saves both turns joined in one plan, and /reset's end marks plan-cancelled", async () => {
    const s = await silas(
      script(off('den'), { text: 'On the list.' }, off('hall'), { text: 'Added.' }),
    )
    const chat = { channel: 'desktop', chat: 'desk' }
    const a = await s.ask('desktop', 'desk', 'lights off in the den', { plan: true })
    const b = await s.ask('desktop', 'desk', 'and the hall lights', { plan: true })
    const plan = b.plan
    expect(plan?.items).toHaveLength(2)
    expect(plan?.id).not.toBe(a.plan?.id)
    await s.plans.run(plan?.id ?? 0, [1, 2], AbortSignal.timeout(5000), chat)
    const saved = await s.turns.list()
    expect(saved.map((r) => [r.id, r.heldAnswer])).toEqual([
      [b.turn, 'saved'],
      [a.turn, 'saved'],
    ])

    const s2 = await silas(
      script(off('den'), { text: 'On the list.' }, off('den'), { text: 'On the list.' }),
    )
    const c = await s2.ask('desktop', 'desk', 'lights off in the den', { plan: true })
    // Telegram's Save and Cancel reach the plan by the question's row id (core's buttons).
    const tg = { channel: 'telegram', chat: '4242' }
    const d = await s2.ask('telegram', '4242', 'lights off in the den', { plan: true })
    const signal = AbortSignal.timeout(5000)
    const row = s2.t.db.sqlite
      .prepare('SELECT payload FROM confirms WHERE id = ?')
      .get(d.plan?.id ?? 0) as { payload: string }
    await s2.plans.pressed(JSON.parse(row.payload) as unknown, tg, signal, d.plan?.id)
    expect((await s2.turns.list({ chat: '4242' }))[0]?.heldAnswer).toBe('saved')
    expect(await s2.plans.end(chat)).toBe(true)
    const ended = (await s2.turns.list({ channel: 'desktop' }))[0]
    expect(ended).toMatchObject({ id: c.turn, heldAnswer: 'plan-cancelled' })
  })
})

describe('marks on turns that look wrong (#1201)', () => {
  const facts = (over: Partial<TurnFacts>): TurnFacts => ({
    stop: 'answered',
    answer: 'Added Zorbulon to the den.',
    ran: [],
    held: 0,
    confirms: 0,
    inTurn: false,
    notAttached: [],
    ...over,
  })

  it('marks an answer that claims a change with no write, and not ten look-alikes', () => {
    expect(claimsChange('Added Zorbulon to the den.')).toBe('added')
    expect(claimsChange("Sure. I've turned off the hall lights.")).toBe('turned-off')
    expect(claimsChange('The den lamp is now on.')).toBe('now-on')
    expect(claimsChange('Done!')).toBe('done')
    expect(claimsChange('Okay, added milk to the list.')).toBe('added')
    expect(claimsChange('Got it, logged two eggs.')).toBe('logged')
    // Counts and labels that read like reports.
    for (const read of [
      'Set 1: 8 reps at 60 kg.',
      'Logged today: oats and Zorbulon.',
      'Done for today: 3 of 4 habits.',
      'Saved $40 on groceries this week.',
    ]) {
      expect(claimsChange(read), read).toBeNull()
    }
    expect(turnMarks(facts({}))).toEqual([{ kind: 'claim', detail: 'added' }])
    const alike = [
      'I can add Zorbulon to the den for you.',
      'Want me to turn off the hall lights?',
      "I didn't add anything to the den.",
      'I have not changed the den.',
      'I already added Zorbulon earlier.',
      'Added it yesterday, as you asked.',
      "If you like, I'll set the den to 40.",
    ]
    for (const answer of alike) expect(turnMarks(facts({ answer })), answer).toEqual([])
    // A held change, a plan edit, and a write that ran.
    expect(turnMarks(facts({ held: 1 }))).toEqual([])
    expect(turnMarks(facts({ inTurn: true }))).toEqual([])
    const ran = [{ tool: 'lights_set', writes: true, outcome: 'done' as const }]
    expect(turnMarks(facts({ ran }))).toEqual([])
  })

  it('marks a failed write the answer does not mention, and not one it does', () => {
    const ran = [{ tool: 'lights_set', writes: true, outcome: 'failed' as const }]
    expect(turnMarks(facts({ answer: 'All set for tonight.', ran }))).toEqual([
      { kind: 'failure', detail: 'lights_set' },
    ])
    expect(turnMarks(facts({ answer: 'That failed: the attic has none.', ran }))).toEqual([])
    const again = [...ran, { tool: 'lights_set', writes: true, outcome: 'done' as const }]
    expect(turnMarks(facts({ answer: 'All set for tonight.', ran: again }))).toEqual([])
  })

  it('reads a correction or a near repeat, and not "no thanks" or a bare no to a question', () => {
    expect(correctionOf('No, the hall', 'lights off in the den', 'Done.')).toBe('no')
    expect(correctionOf("That's not it", 'x', 'Done.')).toBe('thats-not')
    expect(correctionOf('Lights off in the den!', 'lights off in the den', 'ok')).toBe('repeat')
    expect(correctionOf('turn off the den lights please', 'turn off the den lights', 'ok')).toBe(
      'repeat',
    )
    expect(correctionOf('no thanks', 'x', 'Done.')).toBeNull()
    expect(correctionOf('no worries', 'x', 'Done.')).toBeNull()
    expect(correctionOf('no', 'x', 'Shall I dim it?\n\nNot on this message: the tools of A.')).toBe(
      null,
    )
    expect(correctionOf('yes', 'yes', 'Shall I?')).toBeNull()
    expect(correctionOf('no', 'x', 'Shall I dim it?')).toBeNull()
    expect(correctionOf('what about the hall', 'lights off in the den', 'ok')).toBeNull()
  })

  it('marks turns as they end and on a correction in two minutes, with no AI call of its own', async () => {
    const s = await silas(
      script(
        { text: 'Added Zorbulon to the den lights.' },
        { content: [use('lights_set', { room: 'attic', on: true })] },
        { text: 'All set for tonight.' },
        { text: 'The hall lights it is.' },
        { text: 'Den lights are off.' },
        { text: 'Den lights are still off.' },
        { text: 'Lights fine.' },
        { text: 'Lights fine.' },
      ),
    )
    const claim = await s.ask('telegram', '4242', 'add zorbulon to the den lights')
    s.clock.ms += 60_000
    const failure = await s.ask('telegram', '4242', 'attic lights on')
    s.clock.ms += 60_000
    const no = await s.ask('telegram', '4242', 'no, the hall lights')
    s.clock.ms += 5 * 60_000
    const den = await s.ask('telegram', '4242', 'turn off the den lights')
    s.clock.ms += 60_000
    await s.ask('telegram', '4242', 'turn off the den lights please')
    // Three minutes on, or in another chat: nothing is marked.
    s.clock.ms += 3 * 60_000
    await s.ask('telegram', '4242', 'no, lights in the den')
    await s.ask('telegram', '777', 'no, lights in the den')
    const marks = (await s.marks.list()).map((m) => [m.mark.turn, m.mark.kind, m.mark.detail])
    expect(marks).toEqual([
      [den.turn, 'correction', 'repeat'],
      [failure.turn, 'correction', 'no'],
      [failure.turn, 'failure', 'lights_set'],
      [claim.turn, 'claim', 'added'],
    ])
    expect(no.turn).toBeDefined()
    // Every request the fake got is a round of a kept turn: none came from a mark.
    const rounds = (await s.turns.list()).reduce((n, r) => n + r.rounds, 0)
    expect(s.t.fakeAi.requests).toHaveLength(rounds)
    expect((await s.turns.list({ marked: true })).map((r) => r.id)).toEqual([
      den.turn,
      failure.turn,
      claim.turn,
    ])
  })

  it("links a Telegram finding to its chat's newest turn, and a late hotkey one to none", async () => {
    const s = await silas(
      script({ text: 'Lights are on.' }, { text: 'Lights are on.' }, { text: 'Lights are on.' }),
    )
    const clock = s.clock
    const store = new FindingsStore({
      db: s.t.db,
      blobs: {} as never,
      log: silentLogger(),
      now: () => new Date(clock.ms),
      saved: (finding, chat) => s.marks.linkFinding(finding, chat),
    })
    const tg = await s.ask('telegram', '4242', 'lights?')
    await s.ask('desktop', 'desk', 'lights?')
    // A newer turn in another Telegram chat: the finding still links to its own chat's.
    await s.ask('telegram', '777', 'lights?')
    clock.ms += 60_000
    const clunky = await store.add({ text: 'Clunky: Zorbulon', source: 'telegram', chat: '4242' })
    clock.ms += 10 * 60_000
    await store.add({ text: 'Example Portal looks off', source: 'hotkey' })
    const marks = await s.marks.list()
    expect(marks.map((m) => [m.mark.turn, m.mark.kind, m.mark.detail, m.mark.finding])).toEqual([
      [tg.turn, 'finding', 'telegram', clunky.id],
    ])
  })
})

describe('cli assistant turns (#1199)', () => {
  let root = ''
  afterEach(async () => {
    if (root !== '') await rm(root, { recursive: true, force: true })
    root = ''
  })

  const row = (over: Partial<NewTurn>): NewTurn => ({
    channel: 'telegram',
    chat: '4242',
    startedAt: '2030-01-01T09:00:00.000Z',
    at: '2030-01-01T09:00:01.000Z',
    day: '2030-01-01',
    asked: 'Zorbulon?',
    answer: 'Example answer.',
    stop: 'answered',
    started: false,
    late: false,
    outside: false,
    afterOutside: false,
    models: ['claude-sonnet-5-5'],
    rounds: 1,
    usd: 0.01,
    ms: 900,
    ...over,
  })

  it('lists by --since, --chat and --json, and forget --before keeps newer turns and memory', async () => {
    root = await mkdtemp(join(tmpdir(), 'silas-turns-'))
    const config = testConfig(join(root, 'home'))
    const paths = resolvePaths(config.home)
    await mkdir(dirname(paths.db), { recursive: true })
    const db = openDatabase(paths.db)
    try {
      await migrate(db.sqlite, [CORE_MIGRATIONS])
      const turns = new TurnHistory(db)
      await turns.keep(row({ day: '2030-01-01', asked: 'old one' }))
      const marked = await turns.keep(row({ day: '2030-01-05', asked: 'new one' }))
      await new TurnMarks(db).add(marked, [{ kind: 'claim', detail: 'added' }], new Date())
      await turns.keep(row({ day: '2030-01-05', chat: '9', asked: 'other chat' }))
      await new ChatMemory(db).remember('telegram', '4242', 'Zorbulon?', 'Example.', 6, new Date())
    } finally {
      db.close()
    }
    const args = parseTurnsArgs(['--since', '2030-01-02', '--chat', '4242', '--json'])
    expect(args).toMatchObject({ since: '2030-01-02', chat: '4242', json: true, limit: 50 })
    const { turns } = await listTurns(config, args)
    expect(turns.map((t) => t.asked)).toEqual(['new one'])
    const week = await listTurns(
      config,
      parseTurnsArgs(['--since', '7d']),
      new Date('2030-01-10T12:00:00Z'),
    )
    expect(week.turns.map((t) => t.asked)).toEqual(['other chat', 'new one'])
    expect(() => parseTurnsArgs(['--since', 'soon'])).toThrow(/Usage/)
    expect(() => parseForgetArgs([])).toThrow(/Usage/)

    expect(await forgetTurns(config, parseForgetArgs(['--before', '2030-01-05']))).toBe(1)
    const left = await listTurns(config, parseTurnsArgs([]))
    expect(left.turns.map((t) => t.asked)).toEqual(['other chat', 'new one'])
    const again = openDatabase(paths.db)
    try {
      expect(await again.orm.select().from(assistantMessages)).toHaveLength(2)
    } finally {
      again.close()
    }
    // #1201: the open marks with their turns, and the owner's done.
    const open = await listMarks(config, parseMarksArgs(['--open', '--days', '7']))
    expect(open.marks.flatMap((m) => formatMark(m, open.timeZone))).toEqual([
      expect.stringMatching(/^!1 {2}claim added {2}open {2}on #2 /),
      '  you: new one',
      '  silas: Example answer.',
    ])
    expect(await closeMark(config, ['1', 'filed', '#9999'])).toBe(1)
    expect((await listMarks(config, parseMarksArgs(['--open']))).marks).toEqual([])
    await expect(closeMark(config, ['1', 'fine'])).rejects.toThrow('No open mark #1.')
    expect(() => parseMarksArgs(['--days', 'many'])).toThrow(/Usage/)
    expect(await forgetTurns(config, parseForgetArgs(['--all']))).toBe(2)
    expect((await listMarks(config, { open: false })).marks).toEqual([])
  })
})
