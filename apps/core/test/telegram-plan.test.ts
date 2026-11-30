// #1002 (ADR-0050): Telegram talks a day through the same way. A message sent with /hold, or a
// plain one from its second change on, ends as one list message with Save and Cancel; the
// conversation after it changes the list where it stands, and Save runs what is left, once. The
// fake Telegram and AI clients, one synthetic portal and invented words only.
import type Anthropic from '@anthropic-ai/sdk'
import { defineAction, defineManifest, definePlugin, implement, SDK_API_VERSION } from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import { DESKTOP_PLAN_CHAT } from '../src/assistant/actions.ts'
import {
  automationPlanHooks,
  registerAutomationChange,
} from '../src/assistant/automation-change.ts'
import { PLAN_EDIT_ACTION } from '../src/assistant/prompt.ts'
import { HELD_KIND, heldHandler } from '../src/confirm/held.ts'
import { ConfirmService, REPLACED_LINE } from '../src/confirm/service.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import { PluginCommands } from '../src/telegram/commands.ts'
import {
  PLAN_CANCELLED_AFTER,
  PLAN_EMPTY_LINE,
  PLAN_TOO_LONG,
  RESET_PLAN_LINE,
  planListText,
  TelegramDispatch,
} from '../src/telegram/dispatch.ts'
import type { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { TerminalTelegramClient } from '../src/telegram/terminal.ts'
import { toolName } from '../src/plugins/tools.ts'
import { silentLogger, testApp } from './helpers.ts'

const CHAT = 4242
const PHONE = { channel: 'telegram', chat: String(CHAT) }

/** What the synthetic portal was asked to do. */
let set: unknown[] = []

const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Example Portal',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [
    implement(
      defineAction({
        name: 'zorb.set',
        label: 'Set the glow',
        description: 'Sets how bright the zorbulon is.',
        input: z.object({ level: z.int().min(0).max(9) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
        // Risky (#1183): a later glow runs only when the message names its level, so the tests
        // below keep a list of held glows to edit. A tick of the same kind runs unnamed.
        risk: 'money',
      }),
      (input) => {
        set.push(input)
        return { ok: true }
      },
    ),
    // A change with a portal's own line and a result in words (#1117).
    implement(
      defineAction({
        name: 'zorb.tick',
        label: 'Tick a thing',
        description: 'Ticks one of the zorbulon’s things for today.',
        input: z.object({ item: z.string().min(1) }),
        output: z.object({ ok: z.boolean(), result: z.string() }),
        mutates: true,
      }),
      (input) => {
        set.push(input)
        return { ok: true, result: `Ticked ${input.item} for today.` }
      },
      { describe: ({ item }) => `Tick ${item}` },
    ),
    // A change that deletes (#1183): a later one runs only when the message names it.
    implement(
      defineAction({
        name: 'zorb.remove',
        label: 'Remove a thing',
        description: 'Takes one of the zorbulon’s things off its list.',
        input: z.object({ item: z.string().min(1) }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
        risk: 'delete',
      }),
      (input) => {
        set.push({ removed: input.item })
        return { ok: true }
      },
    ),
    // A change with neither a label nor a line: it is named by its description (#1117).
    implement(
      defineAction({
        name: 'zorb.hum',
        description: 'Makes the zorbulon hum a tune. It stops by itself.',
        input: z.object({ tune: z.string() }),
        output: z.object({ ok: z.boolean() }),
        mutates: true,
      }),
      (input) => {
        set.push(input)
        return { ok: true }
      },
    ),
  ],
})

let ids = 0
const use = (action: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name: toolName(action),
  input,
  caller: { type: 'direct' },
})
const glow = (level: number) => use('zorb.set', { level })
const script =
  (...replies: FakeReply[]): FakeResponder =>
  () =>
    replies.shift() ?? { text: 'Done.' }

let next = 1000
const message = (text: string, sentMs = Date.now()): TgUpdate => ({
  update_id: next++,
  message: {
    message_id: next,
    chat: { id: CHAT, type: 'private' },
    text,
    date: Math.floor(sentMs / 1000),
  },
})
const press = (data: string, messageId: number): TgUpdate => ({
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
  set = []
})

/** Core's Telegram door as core wires it: the assistant with the plans, and their buttons. */
async function door(
  respond: FakeResponder,
  terminal?: (line: string) => void,
  app: { automations?: boolean } = {},
) {
  const t = await testApp({ plugins: [zorb], respond, ...app })
  const log = silentLogger()
  // The terminal chat's client (pnpm dev:chat) prints what the phone would show.
  const client: FakeTelegramClient =
    terminal === undefined ? t.fakeTelegram : new TerminalTelegramClient(terminal)
  const confirms = new ConfirmService({ db: t.db, client, log })
  confirms.on(HELD_KIND, heldHandler({ host: t.host, may: () => Promise.resolve('ask'), log }))
  // An automation's own question (#293) is pressed in this chat, so this door knows its kind.
  registerAutomationChange(confirms, {
    engine: () => t.automations,
    mayFor: (name) => t.host.mayFor(name),
    clock: (at) => at.toISOString(),
    log,
  })
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on', chatId: CHAT })
  const service = new TelegramService({
    bot: { key: 'dev', client: 'fake' },
    client,
    store,
    dispatch: new TelegramDispatch({
      client,
      assistant: t.assistant,
      log,
      commands: new PluginCommands(t.host, log),
      confirms,
      plans: t.plans,
    }),
    journal: new TelegramJournal(t.db),
    log,
    sleep: () => Promise.resolve(),
  })
  running.push(service)
  await service.start()
  const polls = () => client.calls.filter((c) => c.method === 'getUpdates').length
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
  const edits = () => client.calls.flatMap((c) => (c.method === 'editMessage' ? [c.body] : []))
  const texts = () => client.delivered.map((m) => m.text)
  /** The chat's waiting plan, with the message that shows it. */
  const plan = async () => {
    const open = await t.plans.open(PHONE)
    if (open === null) throw new Error('no plan waits')
    return { ...open, msg: open.msg ?? 0 }
  }
  return { t, client, send, edits, texts, plan }
}

const line = (n: number, level: number, done = false) =>
  `${String(n)}. ${done ? '✅ ' : ''}Example Portal · Set the glow <code>level: ${String(level)}</code>${done ? ' (already done)' : ''}`

describe('a waiting list in words (#1117)', () => {
  it('shows each change in words, and the Save in the words of what it did', async () => {
    const tick = (item: string) => use('zorb.tick', { item })
    const d = await door(
      script(
        { content: [tick('Food A'), tick('Food B'), use('zorb.hum', { tune: 'Lullaby' })] },
        { text: 'Three are on the list.' },
        { text: 'All saved.' },
      ),
    )
    await d.send(message('/hold Tick Food A and Food B, and hum.'))
    const plan = await d.plan()
    // The portal's line stands alone when it says all the input holds; with no line, the
    // description's words and the input as words, never the action's name or JSON.
    expect(d.texts()[1]).toBe(
      [
        '<b>To save</b> (3 waiting, nothing of it is saved yet):',
        '1. Example Portal · Tick Food A',
        '2. Example Portal · Tick Food B',
        '3. Example Portal · Makes the zorbulon hum a tune <code>tune: Lullaby</code>',
        'Save runs what waits. Or tell me what to change: "leave out 2", "add …".',
      ].join('\n'),
    )
    expect(plan.items.map((i) => i.covers)).toEqual([true, true, undefined])
    await d.send(press(`wc:${String(plan.id)}:save`, plan.msg))
    expect(set).toEqual([{ item: 'Food A' }, { item: 'Food B' }, { tune: 'Lullaby' }])
    expect(d.edits().at(-1)?.text).toBe(
      [
        '💾 Saved:',
        '1. ✅ Example Portal · Ticked Food A for today.',
        '2. ✅ Example Portal · Ticked Food B for today.',
        '3. ✅ Example Portal · Makes the zorbulon hum a tune',
      ].join('\n'),
    )
    // The next turn reads what the Save did in the same words, with no action's name.
    await d.send(message('Anything left?'))
    const sent = JSON.stringify(d.t.fakeAi.requests.at(-1)?.messages)
    expect(sent).toContain(
      'the owner pressed Save on your plan: Ticked Food A for today; Ticked Food B for today; Makes the zorbulon hum a tune: saved',
    )
    expect(sent).not.toMatch(/zorb\.(tick|hum)/)
  })
})

describe('a message runs every change it names (ADR-0056, #1118)', () => {
  const tick = (item: string) => use('zorb.tick', { item })

  it('runs three ticks the message names, with no list', async () => {
    const d = await door(
      script({ content: [tick('Food A'), tick('Food B'), tick('Food C')] }, { text: 'All three.' }),
    )
    await d.send(message('Tick Food A, Food B and Food C.'))
    expect(set).toEqual([{ item: 'Food A' }, { item: 'Food B' }, { item: 'Food C' }])
    expect(d.texts()).toEqual(['All three.'])
    expect(await d.t.plans.open(PHONE)).toBeNull()
  })

  it('runs "tick the oats, all the fruit and the chicken" as four ticks with no list (#1183)', async () => {
    const d = await door(
      script(
        {
          content: [tick('Oats'), tick('Fruit 1'), tick('Fruit 2'), tick('Chicken breast')],
        },
        { text: 'Ticked:\n- Oats\n- Fruit 1\n- Fruit 2\n- Chicken breast' },
      ),
    )
    await d.send(message('tick the oats, all the fruit and the chicken'))
    expect(set).toEqual([
      { item: 'Oats' },
      { item: 'Fruit 1' },
      { item: 'Fruit 2' },
      { item: 'Chicken breast' },
    ])
    expect(d.texts()).toHaveLength(1)
    expect(await d.t.plans.open(PHONE)).toBeNull()
  })

  it('holds a later change of a different action, and lists it beside what ran', async () => {
    const d = await door(
      script(
        { content: [tick('Food A'), tick('Food B'), use('zorb.hum', { tune: 'Food B' })] },
        { text: 'Two ran.' },
      ),
    )
    await d.send(message('Tick Food A and Food B.'))
    expect(set).toEqual([{ item: 'Food A' }, { item: 'Food B' }])
    const plan = await d.plan()
    expect(plan.items.map((i) => [i.input, i.done])).toEqual([
      [{ item: 'Food A' }, true],
      [{ item: 'Food B' }, true],
      [{ tune: 'Food B' }, undefined],
    ])
    // Silas is told why, in core's rule, so it can say it.
    const told = d.t.fakeAi.requests[1]?.messages.at(-1)
      ?.content as Anthropic.ToolResultBlockParam[]
    expect(JSON.parse(told[2]?.content as string)).toMatchObject({
      held: true,
      reason: expect.stringContaining('this one is another kind') as unknown,
    })
  })

  it('holds a later change that deletes unless the message names it (#1183)', async () => {
    const remove = (item: string) => use('zorb.remove', { item })
    const d = await door(
      script(
        { content: [remove('Food A'), remove('Food B'), remove('Food C')] },
        { text: 'Two are off.' },
      ),
    )
    await d.send(message('Remove Food A and Food B.'))
    expect(set).toEqual([{ removed: 'Food A' }, { removed: 'Food B' }])
    expect((await d.plan()).items.map((i) => [i.input, i.done])).toEqual([
      [{ item: 'Food A' }, true],
      [{ item: 'Food B' }, true],
      [{ item: 'Food C' }, undefined],
    ])
  })

  it('runs at most 20 changes of one kind, and lists the 21st (#1183)', async () => {
    const items = Array.from({ length: 21 }, (_, n) => `Food ${String(n + 1)}`)
    const d = await door(script({ content: items.map(tick) }, { text: 'Twenty ran.' }))
    await d.send(message('Tick every food on the list.'))
    expect(set).toEqual(items.slice(0, 20).map((item) => ({ item })))
    const waiting = (await d.plan()).items.filter((i) => i.done !== true)
    expect(waiting.map((i) => i.input)).toEqual([{ item: 'Food 21' }])
  })

  it('still holds every change of a /hold message and of a late one, named or not', async () => {
    const d = await door(
      script(
        { content: [tick('Food A'), tick('Food B')] },
        { text: 'Both wait.' },
        { content: [tick('Food C'), tick('Food D')] },
        { text: 'They wait for your OK.' },
      ),
    )
    await d.send(message('/hold Tick Food A and Food B.'))
    expect(set).toEqual([])
    expect((await d.plan()).items).toHaveLength(2)
    const plan = await d.plan()
    await d.send(press(`wc:${String(plan.id)}:cancel`, plan.msg))
    await d.send(message('Tick Food C and Food D.', Date.now() - 3 * 60 * 60_000))
    expect(set).toEqual([])
    expect(await d.t.plans.open(PHONE)).toBeNull()
  })
})

describe('Telegram plans first (#1002)', () => {
  it('holds every change of a /hold message and sends one list with Save and Cancel', async () => {
    const d = await door(
      script({ content: [glow(1), glow(2), glow(3)] }, { text: 'Three are on the list.' }),
    )
    await d.send(message('/hold Glow at one, two and three.'))
    // No portal has a new row, and the list is one message after the answer.
    expect(set).toEqual([])
    const plan = await d.plan()
    expect(d.texts()).toEqual([
      'Three are on the list.',
      [
        '<b>To save</b> (3 waiting, nothing of it is saved yet):',
        line(1, 1),
        line(2, 2),
        line(3, 3),
        'Save runs what waits. Or tell me what to change: "leave out 2", "add …".',
      ].join('\n'),
    ])
    expect(d.client.delivered[1]?.reply_markup?.inline_keyboard).toEqual([
      [
        { text: '💾 Save', callback_data: `wc:${String(plan.id)}:save` },
        { text: '✖ Cancel', callback_data: `wc:${String(plan.id)}:cancel` },
      ],
    ])
    // The turn planned: the words of the message without the command, and the list's own tool.
    const first = d.t.fakeAi.requests[0]
    expect(JSON.stringify(first?.messages)).toContain('Glow at one, two and three.')
    expect((first?.tools ?? []).map((x) => ('name' in x ? x.name : ''))).toContain(
      toolName(PLAN_EDIT_ACTION),
    )
    // Cancel ends it: nothing ran, and the message says so.
    await d.send(press(`wc:${String(plan.id)}:cancel`, plan.msg))
    expect(d.edits().at(-1)).toMatchObject({
      message_id: plan.msg,
      text: '✖ Cancelled. Nothing ran.',
    })
    expect(await d.t.plans.open(PHONE)).toBeNull()
    expect(set).toEqual([])
    // /hold with nothing after it says how it is used, and asks Silas nothing.
    const asked = d.t.fakeAi.requests.length
    await d.send(message('/hold'))
    expect(d.texts().at(-1)).toContain('Usage: /hold')
    expect(d.t.fakeAi.requests).toHaveLength(asked)
  })

  it('runs a plain message of one change at once, with no list', async () => {
    const d = await door(script({ content: [glow(1)] }, { text: 'Glow is at one.' }))
    await d.send(message('Glow at one.'))
    expect(set).toEqual([{ level: 1 }])
    expect(d.texts()).toEqual(['Glow is at one.'])
    expect(d.client.delivered[0]?.reply_markup).toBeUndefined()
    expect(await d.t.plans.open(PHONE)).toBeNull()
  })

  it('runs the first of three changes, holds two, and changes the list by talking', async () => {
    const d = await door(
      script(
        { content: [glow(1), glow(2), glow(3)] },
        { text: 'One is done; two wait.' },
        { content: [use(PLAN_EDIT_ACTION, { drop: [2] })] },
        { text: 'Two is off the list.' },
        { text: 'All settled.' },
      ),
    )
    await d.send(message('Glow at one, two and three.'))
    // The first ran as a quick log does; the list says so, and holds the other two.
    expect(set).toEqual([{ level: 1 }])
    const first = await d.plan()
    expect(d.texts()[1]).toBe(
      [
        '<b>To save</b> (2 waiting, nothing of it is saved yet):',
        line(1, 1, true),
        line(2, 2),
        line(3, 3),
        'Save runs what waits. Or tell me what to change: "leave out 2", "add …".',
      ].join('\n'),
    )
    // Silas was told why the second and third did not run.
    const told = d.t.fakeAi.requests[1]?.messages.at(-1)
      ?.content as Anthropic.ToolResultBlockParam[]
    expect(JSON.parse(told[0]?.content as string)).toEqual({ ok: true })
    expect(JSON.parse(told[1]?.content as string)).toMatchObject({
      held: true,
      reason: expect.stringMatching(/^this change is held: in Telegram/) as unknown,
    })

    // "Leave out 2": while a plan waits the message is a plan turn, and the list is edited in
    // place, with the new list's buttons.
    await d.send(message('Leave out 2.'))
    const second = await d.plan()
    expect(second.id).not.toBe(first.id)
    expect(second.msg).toBe(first.msg)
    expect(d.texts()).toHaveLength(3)
    expect(d.edits().at(-1)).toMatchObject({
      message_id: first.msg,
      text: [
        '<b>To save</b> (1 waiting, nothing of it is saved yet):',
        line(1, 1, true),
        line(3, 3),
        'Save runs what waits. Or tell me what to change: "leave out 2", "add …".',
      ].join('\n'),
      reply_markup: {
        inline_keyboard: [
          [
            { text: '💾 Save', callback_data: `wc:${String(second.id)}:save` },
            { text: '✖ Cancel', callback_data: `wc:${String(second.id)}:cancel` },
          ],
        ],
      },
    })
    // A press on the list as it was runs nothing: it changed.
    await d.send(press(`wc:${String(first.id)}:save`, first.msg))
    expect(d.texts().at(-1)).toBe(REPLACED_LINE)
    expect(set).toEqual([{ level: 1 }])

    // Save writes the rest, once, with no AI; the message shows each item's result.
    const asked = d.t.fakeAi.requests.length
    await d.send(press(`wc:${String(second.id)}:save`, second.msg))
    await d.send(press(`wc:${String(second.id)}:save`, second.msg))
    expect(set).toEqual([{ level: 1 }, { level: 3 }])
    expect(d.edits().at(-1)).toEqual({
      chat_id: CHAT,
      message_id: second.msg,
      text: '💾 Saved:\n1. ✅ Example Portal · Set the glow (done before)\n3. ✅ Example Portal · Set the glow',
      parse_mode: 'HTML',
    })
    expect(d.texts().at(-1)).toBe('That already ran.')
    expect(d.t.fakeAi.requests).toHaveLength(asked)
    expect(await d.t.plans.open(PHONE)).toBeNull()
    // The next turn knows what the Save ran, and plans nothing: it is a plain message again.
    await d.send(message('Anything left?'))
    expect(JSON.stringify(d.t.fakeAi.requests.at(-1)?.messages)).toContain(
      'the owner pressed Save on your plan: Set the glow: saved',
    )
  })

  it('says nothing more was saved when a list whose first change ran is cancelled or emptied', async () => {
    const d = await door(
      script(
        { content: [glow(1), glow(2)] },
        { text: 'One is done; one waits.' },
        { content: [glow(4), glow(5)] },
        { text: 'One is done; one waits.' },
        { content: [use(PLAN_EDIT_ACTION, { clear: true })] },
        { text: 'The list is empty.' },
      ),
    )
    await d.send(message('Glow at one, then two.'))
    const plan = await d.plan()
    await d.send(press(`wc:${String(plan.id)}:cancel`, plan.msg))
    expect(d.edits().at(-1)?.text).toBe(PLAN_CANCELLED_AFTER)
    expect(set).toEqual([{ level: 1 }])
    // Emptied by talking: the list message says so and loses its buttons.
    await d.send(message('Glow at four, then five.'))
    const again = await d.plan()
    await d.send(message('Drop everything.'))
    expect(d.edits().at(-1)).toMatchObject({ message_id: again.msg, text: PLAN_EMPTY_LINE })
    expect(d.edits().at(-1)?.reply_markup).toBeUndefined()
    expect(await d.t.plans.open(PHONE)).toBeNull()
    expect(set).toEqual([{ level: 1 }, { level: 4 }])
  })

  it('cancels the waiting list on /reset, takes its buttons off, and the next message is a fresh start (#1062)', async () => {
    const d = await door(
      script(
        { content: [glow(1), glow(2), glow(3)] },
        { text: 'One is done; two wait.' },
        { content: [glow(6)] },
        { text: 'Glowing at six.' },
      ),
    )
    await d.send(message('Glow at one, then two, then three.'))
    const plan = await d.plan()
    await d.send(message('/reset'))
    expect(d.texts().at(-1)).toBe(
      '🧹 Conversation memory cleared, and the waiting list of 2 changes was cancelled. Nothing in it was saved.',
    )
    expect(d.edits().at(-1)).toMatchObject({ message_id: plan.msg, text: RESET_PLAN_LINE })
    expect(d.edits().at(-1)?.reply_markup).toBeUndefined()
    expect(await d.t.plans.open(PHONE)).toBeNull()
    // Its Save no longer runs anything.
    await d.send(press(`wc:${String(plan.id)}:save`, plan.msg))
    expect(set).toEqual([{ level: 1 }])
    // A plain message again: its one change runs as the first, and the cleared memory has no note.
    await d.send(message('Glow at six.'))
    expect(set).toEqual([{ level: 1 }, { level: 6 }])
    expect(await d.t.plans.open(PHONE)).toBeNull()
    const sent = JSON.stringify(d.t.fakeAi.requests.at(-2)?.messages)
    expect(sent).not.toMatch(/cancelled|Set the glow/)
    expect(sent).not.toContain('This turn plans')
  })

  it('answers /reset exactly as before when no list waits', async () => {
    const d = await door(script())
    await d.send(message('/reset'))
    expect(d.texts().at(-1)).toBe('🧹 Conversation memory cleared.')
    expect(d.edits()).toEqual([])
  })

  it('keeps the desktop’s open plan and the Telegram chat’s apart', async () => {
    const d = await door(script({ content: [glow(1), glow(2)] }, { text: 'Two are on the list.' }))
    const { plan: desk } = await d.t.plans.add(DESKTOP_PLAN_CHAT, [
      { tool: 'zorb_set', action: 'zorb.set', label: 'Set the glow', input: { level: 9 } },
    ])
    await d.send(message('/hold Glow at one, then two.'))
    const phone = await d.plan()
    expect(phone.id).not.toBe(desk?.id)
    expect(phone.items.map((i) => i.input)).toEqual([{ level: 1 }, { level: 2 }])
    // A press from the phone that names the desktop's plan changes nothing: not Save, and not
    // Cancel either. It is checked before the row is claimed, so the desktop's plan still waits.
    for (const button of ['save', 'cancel']) {
      await d.send(press(`wc:${String(desk?.id)}:${button}`, phone.msg))
      expect(d.texts().at(-1)).toBe('That button no longer works.')
    }
    expect(set).toEqual([])
    expect(await d.t.plans.open(DESKTOP_PLAN_CHAT)).toMatchObject({ id: desk?.id })
    // The phone's Save runs its own list only; the desktop's still waits, unchanged.
    await d.send(press(`wc:${String(phone.id)}:save`, phone.msg))
    expect(set).toEqual([{ level: 1 }, { level: 2 }])
    expect(await d.t.plans.open(DESKTOP_PLAN_CHAT)).toMatchObject({
      id: desk?.id,
      items: [{ n: 1, input: { level: 9 } }],
    })
  })

  it('leaves a late message to its Run button, and never opens a plan for it', async () => {
    const d = await door(
      script({ content: [glow(1), glow(2)] }, { text: 'They wait for your OK.' }),
    )
    await d.send(message('/hold Glow at one, then two.', Date.now() - 3 * 60 * 60_000))
    expect(set).toEqual([])
    expect(await d.t.plans.open(PHONE)).toBeNull()
    expect(d.texts()[1]).toContain('so I held what would change something')
    expect(d.client.delivered[1]?.reply_markup?.inline_keyboard[0]?.[0]?.text).toBe('▶ Run')
  })

  it('shows the list and its buttons in the terminal chat (pnpm dev:chat)', async () => {
    const lines: string[] = []
    const d = await door(
      script(
        { content: [glow(1), glow(2)] },
        { text: 'Two are on the list.' },
        { content: [use(PLAN_EDIT_ACTION, { drop: [1] })] },
        { text: 'One is off the list.' },
      ),
      (l) => lines.push(l),
    )
    await d.send(message('/hold Glow at one, then two.'))
    const plan = await d.plan()
    const shown = lines.join('\n')
    expect(shown).toContain('To save (2 waiting, nothing of it is saved yet):')
    expect(shown).toContain('1. Example Portal · Set the glow level: 1')
    expect(shown).toMatch(new RegExp(`\\[\\d+\\] 💾 Save \\(wc:${String(plan.id)}:save\\)`))
    expect(shown).toMatch(new RegExp(`\\[\\d+\\] ✖ Cancel \\(wc:${String(plan.id)}:cancel\\)`))
    // A change shows as the edited message, with the new list's buttons.
    await d.send(message('Leave out the first.'))
    const edited = lines.join('\n')
    expect(edited).toContain('✎ (edited) To save (1 waiting, nothing of it is saved yet):')
    expect(edited).toContain(`(wc:${String((await d.plan()).id)}:save)`)
  })
})

describe('a list too long for one message', () => {
  it('has no Save, only Cancel, so nothing unseen runs', async () => {
    const d = await door(script({ content: [glow(1)] }, { text: 'One more is on the list.' }))
    const held = Array.from({ length: 80 }, (_, i) => ({
      tool: 'zorb_set',
      action: 'zorb.set',
      label: `Set the glow, a long label to fill the line, number ${String(i)}`,
      // Each its own call: the same call twice would be on the list once.
      input: { level: i % 10, slot: i },
    }))
    const { plan } = await d.t.plans.add(PHONE, held)
    // A turn that changes the list shows it as it stands.
    await d.send(message('/hold And glow at one.'))
    const shown = d.client.delivered.at(-1)
    expect(shown?.text).toContain(PLAN_TOO_LONG)
    const now = await d.plan()
    expect(now.id).not.toBe(plan?.id)
    expect(shown?.reply_markup?.inline_keyboard).toEqual([
      [{ text: '✖ Cancel', callback_data: `wc:${String(now.id)}:cancel` }],
    ])
    // Nothing ran, and nothing can from this message.
    expect(set).toEqual([])
  })
})

describe('an automation asked for in Telegram (#293)', () => {
  const spec = JSON.stringify({
    trigger: { at: '07:30' },
    conditions: [],
    actions: [{ call: 'zorb.set', input: { level: 3 } }],
    params: {},
  })
  const saving = { action: 'save', title: 'Glow at dawn', spec }
  const saveIt = () => use('assistant.automations', saving)

  it('asks with Confirm and Cancel for a one-change message, and saves only on Confirm', async () => {
    const d = await door(
      script(
        { content: [saveIt()] },
        { text: 'Press Confirm to save it.' },
        { content: [saveIt()] },
        { text: 'Press Confirm to save it.' },
      ),
      undefined,
      { automations: true },
    )
    // Cancel saves nothing.
    await d.send(message('Every day at 07:30 set the glow to three.'))
    const first = d.client.delivered.at(-1)?.reply_markup?.inline_keyboard[0] ?? []
    await d.send(press(first[1]?.callback_data ?? '', 4999))
    expect(await d.t.automations?.get('core.chat1')).toBeUndefined()
    await d.send(message('Every day at 07:30 set the glow to three.'))
    // Nothing is saved, and one change opens no list: the question is its own message.
    expect(await d.t.automations?.get('core.chat1')).toBeUndefined()
    expect(await d.t.plans.open(PHONE)).toBeNull()
    const asked = d.client.delivered.at(-1)
    // The same heading and lines as the list's item would show (#1351): the parts in words with
    // every value, its next run, and what it needs in the owner's words.
    const item = await automationPlanHooks('assistant.automations', d.t.automationChanges).show(
      'assistant.automations',
      saving,
      undefined,
    )
    expect(item?.title).toBe('New automation: Glow at dawn')
    expect(asked?.text).toContain(`<b>${item?.title ?? ''}</b>`)
    expect(item?.lines).toContain('When: at 07:30')
    expect(item?.lines).toContain('Then: set the glow: level 3')
    expect(item?.lines.some((l) => l.startsWith('Next run: '))).toBe(true)
    for (const l of item?.lines ?? []) expect(asked?.text).toContain(l)
    expect(asked?.text).not.toContain('masters set')
    const [confirm, cancel] = asked?.reply_markup?.inline_keyboard[0] ?? []
    expect(confirm?.callback_data).toMatch(/^wc:\d+:confirm$/)
    expect(cancel?.callback_data).toMatch(/^wc:\d+:cancel$/)
    await d.send(press(confirm?.callback_data ?? '', 5000))
    expect(d.edits().at(-1)).toMatchObject({ message_id: 5000 })
    expect((d.edits().at(-1) as { text: string }).text).toContain('Saved')
    expect(await d.t.automations?.get('core.chat1')).toMatchObject({
      title: 'Glow at dawn',
      source: 'owner',
    })
    expect(set).toEqual([])
  })

  it('joins the list while a plan waits, and the list’s Save makes it', async () => {
    const d = await door(
      script(
        { content: [glow(1)] },
        { text: 'One is on the list.' },
        { content: [saveIt()] },
        { text: 'Two are on the list.' },
      ),
      undefined,
      { automations: true },
    )
    await d.send(message('/hold Glow at one.'))
    // A plain message while the list waits: its one change joins the list, with no question.
    await d.send(message('And every day at 07:30 set the glow to three.'))
    expect(await d.t.confirms.pendingForHub()).toEqual([])
    const plan = await d.plan()
    // The automation's line is core's heading and its parts in words (#1351), not the spec's JSON.
    const shown = planListText(plan).text
    expect((d.edits().at(-1) as { text: string }).text).toBe(shown)
    expect(shown).toContain(line(1, 1))
    expect(shown).toMatch(
      /\n2\. \S+ · New automation: Glow at dawn: When: at 07:30 · Then: set the glow: level 3 · Next run: /,
    )
    expect(shown).not.toContain('{"at"')
    expect(await d.t.automations?.get('core.chat1')).toBeUndefined()
    await d.send(press(`wc:${String(plan.id)}:save`, plan.msg))
    expect(set).toEqual([{ level: 1 }])
    expect(await d.t.automations?.get('core.chat1')).toMatchObject({ title: 'Glow at dawn' })
    expect((d.edits().at(-1) as { text: string }).text).toContain('Saved')
  })
})

describe('a rule changed from Telegram’s list (#1054)', () => {
  it('is changed by the list’s Save, with no second Confirm', async () => {
    const replies: FakeReply[] = []
    const d = await door(() => replies.shift() ?? { text: 'Done.' })
    await d.t.host.call('assistant.rules', { action: 'add', text: 'Keep the zorbulon dim.' })
    const n = d.t.assistant.store.get().rules.findIndex((r) => r.text.includes('zorbulon')) + 1
    replies.push(
      {
        content: [
          use('assistant.rules', {
            action: 'edit',
            id: String(n),
            text: 'Keep the zorbulon bright.',
          }),
        ],
      },
      { text: 'One change is on the list.' },
    )
    await d.send(message('/hold Change the rule about the zorbulon.'))
    const plan = await d.plan()
    // The list shows the rule as it is and as it would be.
    expect(d.texts().at(-1)).toContain(
      `Change rule ${String(n)}: Keep the zorbulon dim. → Keep the zorbulon bright.`,
    )
    await d.send(press(`wc:${String(plan.id)}:save`, plan.msg))
    expect(JSON.stringify(d.t.assistant.store.get().rules)).toContain('Keep the zorbulon bright.')
    expect(await d.t.confirms.pendingForHub()).toEqual([])
  })
})

describe('a late message’s held call that only asks (#293)', () => {
  it('is never reported as done, and counts nothing toward trust', async () => {
    const answered: string[][] = []
    const run = heldHandler({
      host: { call: () => Promise.resolve({ ok: true, output: { pending: true } }) },
      may: () => Promise.resolve('ask'),
      log: silentLogger(),
      answered: (actions) => {
        answered.push([...actions])
        return Promise.resolve()
      },
    })
    const payload = {
      calls: [{ tool: 'x', action: 'assistant.automations', label: 'Make one', input: {} }],
    }
    const said = await run(payload, 'run', { chat: CHAT, signal: AbortSignal.timeout(5000) })
    expect(said).toContain('⏳ Make one: not done yet.')
    expect(said).not.toContain('✅')
    expect(answered).toEqual([[]])
  })
})

describe('planListText', () => {
  it('shows a portal’s own line in place of the label, before an input it doesn’t say (#992, #1117)', () => {
    const item = {
      n: 1,
      portal: 'zorb',
      portalName: 'Example Portal',
      action: 'zorb.drop',
      label: 'Drop a glow',
      line: 'The <quiet> zorbulon',
      input: { id: 'g1' },
    }
    expect(planListText({ items: [item] }).text).toContain(
      '1. Example Portal · The &lt;quiet&gt; zorbulon <code>id: g1</code>',
    )
  })

  it('fits one message however long the list is, and says what it left out', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({
      n: i + 1,
      portal: 'zorb',
      portalName: 'Example Portal',
      action: 'zorb.note',
      label: 'Save a note',
      input: { text: 'the quiet zorbulon '.repeat(20) },
    }))
    const long = planListText({ items })
    expect(long.text.length).toBeLessThanOrEqual(3900)
    // What can't be shown whole says so, and is not `whole`: the door gives it no Save.
    expect(long.whole).toBe(false)
    expect(long.text).toMatch(/…and \d+ more\./)
    expect(long.text).toContain(PLAN_TOO_LONG)
    // A short list shows every item whole.
    const short = planListText({ items: items.slice(0, 2) })
    expect(short.whole).toBe(true)
    expect(short.text).not.toContain(PLAN_TOO_LONG)
  })
})
