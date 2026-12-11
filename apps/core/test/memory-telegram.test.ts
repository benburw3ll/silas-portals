// Silas's memory in Telegram (#152, ADR-0076), through the fake AI and Telegram clients on a fake
// clock: "remember …" keeps a fact through Silas's memory tool and "from now on …" still keeps a
// rule; "forget …" finds facts by keyword with no AI and forgets only on a press, as Silas's own
// forget does; /memory pages the facts and counts, never shows, a class the policy keeps from
// Telegram. Synthetic facts only; the log never holds a fact's text.
import type Anthropic from '@anthropic-ai/sdk'
import { pino } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FakeReply, FakeResponder } from '../src/ai/fake-client.ts'
import type { MemoryPolicy } from '../src/memory/fact.ts'
import { MemoryStore } from '../src/memory/store.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const CHAT = 1001
const T0 = new Date('2026-03-20T12:00:00.000Z')
let clock = T0
const now = () => clock
/** A minute on, so each fact is newer than the last. */
const tick = () => {
  clock = new Date(clock.getTime() + 60_000)
}

const FACTS = {
  dusk: 'Zorbulon tea is best at dusk.',
  honey: 'Zorbulon tea needs honey.',
  lamp: 'The blue lamp hums at night.',
  race: 'The owner trains for a zorbulon race in spring.',
  office: 'Zorbulon office lights glow green.',
  steak: 'Zorbulon steak night is on Friday.',
}

let ids = 0
const use = (name: string, input: unknown = {}): Anthropic.ToolUseBlock => ({
  type: 'tool_use',
  id: `toolu_${String(++ids)}`,
  name,
  input,
  caller: { type: 'direct' },
})
/** Silas's replies in turn; a router's request (JSON out) gets none it can read. */
const script =
  (...replies: (FakeReply | (() => FakeReply))[]): FakeResponder =>
  (req) => {
    if (req.output_config?.format !== undefined) return { text: 'not json' }
    const next = replies.shift() ?? { text: 'Done.' }
    return typeof next === 'function' ? next() : next
  }

let running: TestApp[] = []
let lines: string[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
  // Ids, portals and counts only: no fact's text reaches the log.
  const all = lines.join('\n')
  for (const text of Object.values(FACTS)) expect(all).not.toContain(text)
  lines = []
})

async function door(respond?: FakeResponder): Promise<TestApp> {
  clock = T0
  const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
  const t = await testApp({ now, log, ...(respond === undefined ? {} : { respond }) })
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  await t.telegram.start()
  running.push(t)
  await vi.waitFor(() => {
    expect(t.telegram.caughtUp()).toBe(true)
  })
  return t
}

let next = 9000
async function send(t: TestApp, u: Omit<TgUpdate, 'update_id'>): Promise<void> {
  const polls = () => t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  const before = polls()
  t.fakeTelegram.push({ update_id: next++, ...u })
  await vi.waitFor(() => {
    expect(polls()).toBeGreaterThan(before)
  })
  await t.telegram.idle()
}
const text = (t: TestApp, words: string) =>
  send(t, {
    message: {
      message_id: next,
      chat: { id: CHAT, type: 'private' },
      text: words,
      // Sent now: the door times a message by the real clock (an old one holds its changes).
      date: Math.floor(Date.now() / 1000),
    },
  })
const press = (t: TestApp, data: string) =>
  send(t, {
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: 900, chat: { id: CHAT, type: 'private' } },
    },
  })
const last = (t: TestApp): SendMessage | undefined => t.fakeTelegram.delivered.at(-1)
const lastEdit = (t: TestApp) =>
  t.fakeTelegram.calls.flatMap((c) => (c.method === 'editMessage' ? [c.body.text] : [])).at(-1)
const buttons = (m: SendMessage | undefined): { text: string; callback_data: string }[] =>
  (
    (
      m?.reply_markup as
        { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
    )?.inline_keyboard ?? []
  ).flat()
const button = (m: SendMessage | undefined, label: RegExp): string => {
  const b = buttons(m).find((x) => label.test(x.text))
  if (b === undefined) throw new Error(`no ${String(label)} button`)
  return b.callback_data
}
const texts = async (t: TestApp) => (await t.memory.list()).map((f) => f.text).sort()

describe('remember and from now on (#152)', () => {
  it('keeps "remember …" as a fact and "from now on …" as a rule; Silas forgets only on Confirm', async () => {
    let forgetId = ''
    const t = await door(
      script(
        {
          content: [
            use('assistant_memory', { action: 'add', text: FACTS.race, portal: 'general' }),
          ],
        },
        { text: 'Kept.' },
        {
          content: [
            use('assistant_rules', { action: 'add', text: 'Zorbulon replies stay short.' }),
          ],
        },
        { text: 'Saved as a rule.' },
        () => ({ content: [use('assistant_memory', { action: 'forget', id: forgetId })] }),
        { text: 'Press Confirm to forget it.' },
      ),
    )
    await text(t, 'Remember that I train for a zorbulon race in spring.')
    const [fact] = await t.memory.list()
    expect(fact).toMatchObject({ text: FACTS.race, portal: 'general', source: 'chat' })
    // Silas had the tool and the line that sends "remember …" to it.
    const first = t.fakeAi.requests.find((r) => r.output_config?.format === undefined)
    expect(first?.tools?.map((x) => (x as Anthropic.Tool).name)).toContain('assistant_memory')
    expect(JSON.stringify(first?.system)).toContain('\\"Remember …\\" asks you to keep a fact')

    await text(t, 'From now on, keep zorbulon replies short.')
    const rule = t.assistant.store
      .get()
      .rules.find((r) => r.text === 'Zorbulon replies stay short.')
    expect(rule?.from).toBe('chat')
    expect(await t.memory.count()).toBe(1)

    // Silas's own forget only asks: the fact stays until Confirm.
    forgetId = fact?.id ?? ''
    await text(t, 'Drop what you know about my race.')
    const asked = last(t)
    expect(asked?.text).toContain('<b>Forget a fact</b>')
    expect(buttons(asked).map((b) => b.text)).toEqual(['✅ Confirm', '✖ Cancel'])
    expect(await t.memory.count()).toBe(1)
    await press(t, button(asked, /Confirm/))
    expect(lastEdit(t)).toBe('🗑 Forgotten.')
    expect(await t.memory.count()).toBe(0)
  })

  it('takes a memory proposal from Silas, with text, portal and class only', async () => {
    const t = await testApp()
    const propose = (payload: unknown) =>
      t.host.call('assistant.propose', {
        kind: 'memory',
        title: 'Keep a fact',
        why: 'The owner said it twice.',
        payload: JSON.stringify(payload),
      })
    expect(await propose({ text: FACTS.lamp, portal: 'general' })).toMatchObject({ ok: true })
    expect(
      await propose({ text: FACTS.dusk, portal: 'general', source: 'weekly-review' }),
    ).toMatchObject({
      ok: false,
      error: 'invalid_proposal',
    })
    // Nothing is kept before the owner's Approve.
    expect(await t.memory.count()).toBe(0)
  })
})

describe('"forget …" (#152)', () => {
  it('asks with buttons and no AI, forgets only on a press, and lets a non-match go on to Silas', async () => {
    const t = await door()
    for (const words of [FACTS.dusk, FACTS.honey, FACTS.lamp]) {
      tick()
      await t.memory.add({ text: words, portal: 'general', source: 'owner' })
    }

    // One match: Forget and Cancel, and nothing goes before a press.
    await text(t, 'forget that zorbulon tea needs honey')
    const one = last(t)
    expect(one?.text).toBe(`Forget this fact?\n<i>${FACTS.honey}</i> · General`)
    expect(buttons(one).map((b) => b.text)).toEqual(['🗑 Forget', '✖ Cancel'])
    for (const b of buttons(one))
      expect(new TextEncoder().encode(b.callback_data).length).toBeLessThanOrEqual(64)
    expect(await t.memory.count()).toBe(3)
    await press(t, button(one, /Cancel/))
    expect(await t.memory.count()).toBe(3)

    // Several: numbered, newest first, a button each and Forget all.
    await text(t, 'Forget zorbulon teas')
    const two = last(t)
    expect(two?.text).toContain(
      `1. ${FACTS.honey} · <i>General</i>\n2. ${FACTS.dusk} · <i>General</i>`,
    )
    expect(buttons(two).map((b) => b.text)).toEqual(['🗑 1', '🗑 2', '🗑 Forget all', '✖ Cancel'])
    expect(await t.memory.count()).toBe(3)
    await press(t, button(two, /^🗑 2$/))
    expect(lastEdit(t)).toBe('🗑 Forgot number 2. The others stay.')
    expect(await texts(t)).toEqual([FACTS.lamp, FACTS.honey].sort())
    // No AI so far.
    expect(t.fakeAi.requests).toEqual([])

    // "forget it, …" and a message no fact matches go on to Silas.
    await text(t, 'forget it, blue lamp off')
    expect(t.fakeAi.requests.length).toBeGreaterThan(0)
    const asked = t.fakeAi.requests.length
    await text(t, 'forget the hummingbird')
    expect(t.fakeAi.requests.length).toBeGreaterThan(asked)
    expect(await t.memory.count()).toBe(2)

    // Forget all forgets every one it listed.
    tick()
    await t.memory.add({ text: FACTS.dusk, portal: 'general', source: 'owner' })
    const before = t.fakeAi.requests.length
    await text(t, 'forget zorbulon tea')
    await press(t, button(last(t), /Forget all/))
    expect(lastEdit(t)).toBe('🗑 Forgot 2.')
    expect(await texts(t)).toEqual([FACTS.lamp])
    expect(t.fakeAi.requests.length).toBe(before)
  })

  it('keeps a fact whose words changed after the question, and a pin alone changes nothing', async () => {
    const t = await door()
    tick()
    const fact = await t.memory.add({ text: FACTS.honey, portal: 'general', source: 'owner' })
    await text(t, 'forget zorbulon honey')
    const asked = last(t)
    expect(asked?.text).toBe(`Forget this fact?\n<i>${FACTS.honey}</i> · General`)
    // Rewritten in the hub before the press: the question showed other words.
    const edited = 'Zorbulon tea needs honey and lemon.'
    await t.memory.edit(fact.id, { text: edited })
    await press(t, button(asked, /Forget/))
    expect(lastEdit(t)).toBe('That fact changed since I asked, so I kept it.')
    expect(await texts(t)).toEqual([edited])
    // Pinned after the question, its words the same: the press forgets it.
    await text(t, 'forget zorbulon honey')
    const again = last(t)
    await t.memory.pin(fact.id, true)
    await press(t, button(again, /Forget/))
    expect(lastEdit(t)).toBe('🗑 Forgotten.')
    expect(await t.memory.count()).toBe(0)
  })

  it('takes "forget it …" with no comma as never mind, and matches whole words only', async () => {
    const t = await door()
    for (const words of [FACTS.office, FACTS.steak]) {
      tick()
      await t.memory.add({ text: words, portal: 'general', source: 'owner' })
    }
    const goesToSilas = async (words: string) => {
      const asked = t.fakeAi.requests.length
      await text(t, words)
      expect(t.fakeAi.requests.length).toBeGreaterThan(asked)
      expect(last(t)?.text ?? '').not.toContain('Forget')
    }
    // "it" is never mind; "off" isn't "office", nor "tea" "steak".
    await goesToSilas('forget it lights off')
    await goesToSilas('forget tea')
    expect(await t.memory.count()).toBe(2)
  })
})

describe('/memory (#152)', () => {
  it('pages pinned facts first, and counts the ones a class the policy blocks for Telegram', async () => {
    const t = await testApp({ now })
    // #112 isn't built: a policy that keeps health facts from Telegram, as consent would.
    const policy: MemoryPolicy = (cls, to) => !(cls === 'health' && to === 'telegram')
    const store = new MemoryStore({
      db: t.db,
      log: silentLogger(),
      secrets: { scrubText: (s) => s },
      portals: () => ['example'],
      policy,
      now,
    })
    const client = new FakeTelegramClient()
    const dispatch = new TelegramDispatch({
      client,
      assistant: t.assistant,
      log: silentLogger(),
      confirms: t.confirms,
      memory: { store, portals: () => [{ id: 'example', name: 'Example' }] },
    })
    const signal = new AbortController().signal
    const say = async (words: string) => {
      await dispatch.message(CHAT, words, signal)
      return client.sent.at(-1)
    }
    clock = T0
    const pinned = await store.add({
      text: 'Zorbulon pinned fact.',
      portal: 'general',
      source: 'owner',
      pinned: true,
    })
    for (let i = 1; i <= 11; i++) {
      tick()
      await store.add({
        text: `Zorbulon fact ${String(i)}.`,
        portal: i % 2 === 0 ? 'example' : 'general',
        source: 'owner',
      })
    }
    const health: string[] = []
    for (const word of ['knee', 'sleep', 'diet']) {
      tick()
      const f = await store.add({
        text: `Synthetic ${word} note.`,
        portal: 'general',
        source: 'owner',
        sensitivity: 'health',
      })
      health.push(f.id)
    }

    const page1 = await say('/memory')
    expect(page1?.text).toMatch(
      /^<b>Memory<\/b>: 1–10 of 12 facts, pinned first, then the newest\n📌 1\. Zorbulon pinned fact\./,
    )
    expect(page1?.text).toContain('2. Zorbulon fact 11. · <i>General</i>')
    expect(page1?.text).toContain('3 more in the hub.')
    expect(page1?.text).not.toContain('Synthetic')
    const data = buttons(page1).map((b) => b.callback_data)
    expect(data[0]).toBe(`wb:/memory forget ${pinned.id}`)
    expect(data.at(-1)).toBe('wb:/memory 2')
    for (const d of data) expect(new TextEncoder().encode(d).length).toBeLessThanOrEqual(64)

    const page2 = await say('/memory 2')
    expect(page2?.text).toContain('11–12 of 12 facts')
    expect(buttons(page2).map((b) => b.text)).toEqual(['🗑 11', '🗑 12'])
    // One portal by its name; the blocked class stays out of "forget …" too.
    expect((await say('/memory example'))?.text).toContain(
      '<b>Memory</b> · Example: 1–5 of 5 facts',
    )
    expect((await say('forget knee'))?.text).toBe(
      'That matches 1 fact shown only in the hub: forget it there.',
    )
    expect((await say(`/memory forget ${health[0] ?? ''}`))?.text).toBe(
      'That fact is shown only in the hub: forget it there.',
    )
    // A Forget button only asks.
    const ask = await say(`/memory forget ${pinned.id}`)
    expect(ask?.text).toBe('Forget this fact?\n<i>Zorbulon pinned fact.</i> · General')
    expect(await store.count()).toBe(15)

    const help = (await say('/help'))?.text ?? ''
    expect(help).toContain('/memory [portal]')
    expect(help).toContain('forget &lt;words&gt;')
    expect(t.fakeAi.requests).toEqual([])
  })
})
