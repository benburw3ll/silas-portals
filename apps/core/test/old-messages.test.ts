// #86: core asks before it acts on old messages. A fake clock, the fake AI and Telegram clients,
// and a synthetic lights portal only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineCommand, defineManifest, definePlugin, implement } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { Assistant } from '../src/assistant/assistant.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { HELD_KIND, heldHandler, heldPayload } from '../src/confirm/held.ts'
import { EventBus } from '../src/events/bus.ts'
import { PluginHost } from '../src/plugins/host.ts'
import { PluginRegistry } from '../src/plugins/registry.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { DailySummary } from '../src/daily/summary.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const MINUTE = 60_000

/** What the synthetic portal was asked to do. */
let switched: unknown[] = []
let lamps: string[] = []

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
        input: z.object({}),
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
        switched.push(input)
        return { ok: true }
      },
    ),
  ],
  commands: [
    defineCommand({
      command: 'lamp',
      description: 'Switches the lamp.',
      // A quick log's claim (#1439): these exact words, typed, switch it on.
      claim: (text) => (text === 'lamp please' ? 'on' : null),
      run: (arg) => {
        lamps.push(arg)
        return { text: 'Lamp switched.' }
      },
    }),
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
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

let next = 1000
const message = (text: string, sentMs: number): TgUpdate => ({
  update_id: next++,
  message: {
    message_id: next,
    chat: { id: CHAT, type: 'private' },
    text,
    date: Math.floor(sentMs / 1000),
  },
})
const press = (data: string, messageId = 77): TgUpdate => ({
  update_id: next++,
  callback_query: {
    id: `cb${String(next)}`,
    data,
    message: { message_id: messageId, chat: { id: CHAT, type: 'private' } },
  },
})

let running: TelegramService[] = []
afterEach(async () => {
  for (const s of running) await s.stop()
  running = []
  switched = []
  lamps = []
})

/** Core's Telegram door on a fake clock, in an owner's time zone 9 hours ahead of UTC. */
async function door(
  respond?: FakeResponder,
  opts: {
    /** Waiting before core starts: the first poll takes them as its backlog. */
    before?: TgUpdate[]
    /** Runs before core starts, such as to ask a question that waits. */
    setup?: (confirms: ConfirmService) => Promise<void>
  } = {},
) {
  const clock = { ms: Date.UTC(2030, 0, 1, 9, 40) }
  const now = () => new Date(clock.ms)
  const t = await testApp({ plugins: [lights], ...(respond === undefined ? {} : { respond }) })
  await t.profile.update({ timeZone: 'Asia/Tokyo' })
  const log = silentLogger()
  const client = t.fakeTelegram
  const assistant = new Assistant({
    store: t.assistant.store,
    memory: new ChatMemory(t.db),
    host: t.host,
    ai: t.ai,
    log,
    profile: () => t.profile.get(),
    now,
  })
  const confirms = new ConfirmService({ db: t.db, client, log, now })
  // The host Run goes through: a test swaps in one where the portal is off (#201).
  const held = { host: t.host }
  const viaHeld = { call: (...a: Parameters<PluginHost['call']>) => held.host.call(...a) }
  confirms.on(HELD_KIND, heldHandler({ host: viaHeld, may: () => Promise.resolve('ask'), log }))
  await opts.setup?.(confirms)
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on', chatId: CHAT })
  const service = new TelegramService({
    bot: { key: 'dev', client: 'fake' },
    client,
    store,
    dispatch: new TelegramDispatch({
      client,
      assistant,
      log,
      commands: new PluginCommands(t.host, log),
      confirms,
      // The owner's day, on the door's clock: a quick log from today runs late (#1439).
      daily: new DailySummary({ db: t.db, host: t.host, log, timeZone: () => 'Asia/Tokyo', now }),
    }),
    journal: new TelegramJournal(t.db),
    log,
    now,
    sleep: () => Promise.resolve(),
  })
  for (const u of opts.before ?? []) client.push(u)
  running.push(service)
  await service.start()
  const polls = () => client.calls.filter((c) => c.method === 'getUpdates').length
  // Caught up, and the next poll begun: whatever the first one took is queued.
  await vi.waitFor(() => {
    expect(service.caughtUp()).toBe(true)
    expect(polls()).toBeGreaterThan(1)
  })
  await service.idle()
  /** Sends updates in and waits until each is answered. */
  const send = async (...updates: TgUpdate[]) => {
    const before = polls()
    for (const u of updates) client.push(u)
    await vi.waitFor(() => {
      expect(polls()).toBeGreaterThan(before)
    })
    await service.idle()
  }
  const edits = () => client.calls.flatMap((c) => (c.method === 'editMessage' ? [c.body.text] : []))
  /** A host as core has it after a restart with the lights portal switched off. */
  const lightsOff = () =>
    new PluginHost(new PluginRegistry([], [lights]), {
      bus: new EventBus(log),
      log,
      ai: t.ai,
      profile: () => t.profile.get(),
      db: t.db.plugins,
      secrets: t.secrets,
      alerts: t.alerts,
    })
  return { t, client, clock, send, edits, held, lightsOff }
}

/** Claude reads the lights, asks to switch the den off, then answers. */
const switchesTheDen = () =>
  script(
    { content: [use('lights_status'), use('lights_set', { room: 'den', on: false })] },
    // Asked for again after the held result: still held once.
    { content: [use('lights_set', { room: 'den', on: false })] },
    { text: 'The den waits for your OK.' },
  )

describe('old messages (#86)', () => {
  it('runs a fresh message as it always did', async () => {
    const d = await door(switchesTheDen())
    await d.send(message('den off', d.clock.ms - 2 * MINUTE))
    expect(switched).toEqual([
      { room: 'den', on: false },
      { room: 'den', on: false },
    ])
    expect(d.client.delivered.map((m) => m.text)).toEqual(['The den waits for your OK.'])
    expect(d.client.delivered[0]?.reply_markup).toBeUndefined()
  })

  it('holds an old message’s changes for Run, which runs them once', async () => {
    const d = await door(switchesTheDen())
    await d.send(message('den off', d.clock.ms - 3 * 60 * MINUTE))
    // The read ran; the write didn't, and Claude was told why.
    expect(switched).toEqual([])
    const results = d.t.fakeAi.requests[1]?.messages.at(-1)
      ?.content as Anthropic.ToolResultBlockParam[]
    expect(JSON.parse(results[0]?.content as string)).toEqual({ on: ['den'] })
    expect(JSON.parse(results[1]?.content as string)).toMatchObject({
      held: true,
      reason: expect.stringMatching(
        /^the message is 3 h old; the owner gets a Run button/,
      ) as unknown,
    })
    const [answer, question] = d.client.delivered
    expect(answer?.text).toBe(
      '(Your message from 15:40, answered at 18:40.)\n\nThe den waits for your OK.',
    )
    expect(question?.text).toBe(
      'This came in 3 h ago, so I held what would change something:\n' +
        '• Switch a room <code>{"room":"den","on":false}</code>\nRun it now?',
    )
    expect(question?.reply_markup?.inline_keyboard).toEqual([
      [
        { text: '▶ Run', callback_data: 'wc:1:run' },
        { text: '✖ Cancel', callback_data: 'wc:1:cancel' },
      ],
    ])

    // Run, then a second press: the stored call runs exactly once, with no AI.
    const asked = d.t.fakeAi.requests.length
    await d.send(press('wc:1:run'))
    await d.send(press('wc:1:run'))
    expect(switched).toEqual([{ room: 'den', on: false }])
    expect(d.edits()).toEqual(['▶ Ran what was held:\n✅ Switch a room'])
    expect(d.client.delivered.at(-1)?.text).toBe('That already ran.')
    expect(d.t.fakeAi.requests).toHaveLength(asked)
  })

  it('runs the list of a tool that also writes, and holds its change (#989)', async () => {
    const d = await door(
      script(
        {
          content: [
            use('assistant_rules', { action: 'list' }),
            use('assistant_rules', { action: 'add', text: 'Keep the den dim.' }),
          ],
        },
        { text: 'One rule waits for your OK.' },
      ),
    )
    await d.send(message('what are my rules? and keep the den dim', d.clock.ms - 3 * 60 * MINUTE))
    const results = d.t.fakeAi.requests[1]?.messages.at(-1)
      ?.content as Anthropic.ToolResultBlockParam[]
    // The list ran in the turn; the new rule is held and nothing was saved.
    const before = d.t.assistant.store.get().rules.length
    expect((JSON.parse(results[0]?.content as string) as { rules: unknown[] }).rules).toHaveLength(
      before,
    )
    expect(JSON.parse(results[1]?.content as string)).toMatchObject({ held: true })
    expect(JSON.stringify(d.t.assistant.store.get().rules)).not.toContain('Keep the den dim.')
    expect(d.client.delivered[1]?.text).toContain('• Learn rules in a chat <code>{"action":"add"')
    expect(d.client.delivered[1]?.text).not.toContain('"list"')
  })

  it('shows Silas both times for an old question', async () => {
    const d = await door(() => ({ text: 'The den is on.' }))
    await d.send(message('is the den on?', d.clock.ms - 3 * 60 * MINUTE))
    const turn = d.t.fakeAi.requests[0]?.messages.at(-1)?.content as string
    expect(turn).toContain('[Now: Tuesday, January 1, 2030 at 6:40 PM, via Telegram]')
    expect(turn).toContain('[Sent Tuesday, January 1, 2030 at 3:40 PM, 3 h ago:')
    expect(d.client.delivered.map((m) => m.text)).toEqual([
      '(Your message from 15:40, answered at 18:40.)\n\nThe den is on.',
    ])
  })

  it('asks before an old command, and Run after 30 minutes does nothing', async () => {
    const d = await door()
    await d.send(message('/lamp off', d.clock.ms - 3 * 60 * MINUTE))
    expect(lamps).toEqual([])
    expect(d.client.delivered.at(-1)?.text).toBe(
      'This came in 3 h ago: <code>/lamp off</code>. Run it now?',
    )
    d.clock.ms += 31 * MINUTE
    await d.send(press('wc:1:run'))
    expect(lamps).toEqual([])
    expect(d.edits()).toEqual(['That has expired.'])
  })

  it('runs an old command on Run, and nothing after Cancel', async () => {
    const d = await door()
    await d.send(message('/lamp off', d.clock.ms - 3 * 60 * MINUTE))
    await d.send(message('/lamp on', d.clock.ms - 3 * 60 * MINUTE))
    // Two presses at once: the first claim wins, the second finds it done.
    await d.send(press('wc:1:run'), press('wc:1:run'))
    await d.send(press('wc:2:cancel'), press('wc:2:run'))
    expect(lamps).toEqual(['off'])
    expect(d.edits()).toEqual([
      '▶ Ran <code>/lamp off</code>. The answer is below.',
      '✖ Cancelled. Nothing ran.',
    ])
    expect(d.client.delivered.map((m) => m.text).slice(-3)).toEqual([
      'Lamp switched.',
      'That already ran.',
      'That was cancelled.',
    ])
  })

  it('runs a quick log sent earlier today, and asks about one from an earlier day (#1439)', async () => {
    const d = await door()
    // 18:40 in the owner's zone: three hours ago was today.
    await d.send(message('lamp please', d.clock.ms - 3 * 60 * MINUTE))
    expect(lamps).toEqual(['on'])
    expect(d.client.delivered.at(-1)?.text).toBe('Lamp switched.')
    // Twenty hours ago was the day before: that one still asks.
    await d.send(message('lamp please', d.clock.ms - 20 * 60 * MINUTE))
    expect(lamps).toEqual(['on'])
    expect(d.client.delivered.at(-1)?.text).toMatch(/<code>lamp please<\/code>\. Run it now\?$/)
  })

  it('asks again about a press made while core was away; a later press runs', async () => {
    const d = await door(undefined, { before: [press('wb:/lamp dim')] })
    expect(lamps).toEqual([])
    expect(d.client.delivered.at(-1)?.text).toBe(
      'You pressed this while I was away: <code>/lamp dim</code>. Run it now?',
    )
    // Pressed again now that core is back: a fresh press runs at once.
    await d.send(press('wb:/lamp dim'))
    expect(lamps).toEqual(['dim'])
  })

  it('fails a held call cleanly when its portal is off by the time Run is pressed', async () => {
    const d = await door(switchesTheDen())
    await d.send(message('den off', d.clock.ms - 3 * 60 * MINUTE))
    d.held.host = d.lightsOff()
    await d.send(press('wc:1:run'))
    expect(switched).toEqual([])
    expect(d.edits()).toEqual([
      "⚠️ Nothing ran:\n⚠️ Switch a room: The Lights portal is off. Switch it on on the hub's Portals page to use it.",
    ])
  })

  it('asks again about a Run pressed while core was away', async () => {
    const den = {
      tool: 'lights_set',
      action: 'lights.set',
      label: 'Switch a room',
      input: { room: 'den', on: false },
    }
    const d = await door(undefined, {
      setup: async (confirms) => {
        await confirms.ask(HELD_KIND, heldPayload([den]))
      },
      before: [press('wc:1:run')],
    })
    expect(switched).toEqual([])
    const again = d.client.delivered.at(-1)
    expect(again?.text).toBe(
      'You pressed that while I was away, so nothing ran yet. Still want it?',
    )
    expect(again?.reply_markup?.inline_keyboard[0]?.map((b) => b.callback_data)).toEqual([
      'wc:1:run',
      'wc:1:cancel',
    ])
    await d.send(press('wc:1:run'))
    expect(switched).toEqual([{ room: 'den', on: false }])
  })

  it('runs a late /reset in the turn lane, after the turn before it', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const d = await door(async () => {
      await gate
      return { text: 'Hello.' }
    })
    await d.send(message('/reset', d.clock.ms - 3 * 60 * MINUTE))
    d.client.push(message('hello', d.clock.ms))
    d.client.push(press('wc:1:run'))
    await vi.waitFor(() => {
      expect(d.t.fakeAi.requests).toHaveLength(1)
      expect(d.client.calls.some((c) => c.method === 'answerCallbackQuery')).toBe(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    // The Run waits behind the turn, so the turn can't save its answer over the reset.
    expect(d.edits()).toEqual([])
    release()
    await vi.waitFor(() => {
      expect(d.edits()).toEqual(['▶ Ran <code>/reset</code>. The answer is below.'])
    })
    expect(await new ChatMemory(d.t.db).recent('telegram', String(CHAT), 10)).toEqual([])
  })
})
