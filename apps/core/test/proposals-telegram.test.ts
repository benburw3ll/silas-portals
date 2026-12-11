// The proposals inbox in Telegram (#148): the message, Approve, Edit and Decline, /proposals,
// expiry and a hub decision, through the fake Telegram and AI clients. Synthetic data only.
import {
  defineAction,
  defineManifest,
  definePlugin,
  implement,
  SDK_API_VERSION,
  type PluginDef,
} from '@silas/sdk'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import type { FakeResponder } from '../src/ai/fake-client.ts'
import { ConfirmService } from '../src/confirm/service.ts'
import { confirms as confirmsTable } from '../src/db/schema/core.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import type { SendMessage, TgUpdate } from '../src/telegram/client.ts'
import { EDIT_QUESTION, EMPTY_LINE } from '../src/telegram/proposals.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const CHAT = 1001

const glow = defineAction({
  name: 'zorbulon.glow',
  description: 'Reads a synthetic lamp.',
  input: z.object({ lamp: z.string() }),
  output: z.object({ ok: z.boolean() }),
  mutates: false,
})
const zorbulon: PluginDef = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Example Portal',
    version: '0.0.0',
    description: 'A synthetic portal.',
    apiVersion: SDK_API_VERSION,
  }),
  actions: [implement(glow, () => ({ ok: true }))],
})

const T0 = new Date('2026-03-20T12:00:00.000Z')
let clock = T0
const now = () => clock
const at = (ms: number) => {
  clock = new Date(T0.getTime() + ms)
}
const MIN = 60_000
const DAY = 24 * 60 * MIN

let running: TestApp[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
})

async function door(respond?: FakeResponder): Promise<TestApp> {
  clock = T0
  const t = await testApp({
    plugins: [zorbulon],
    now,
    automations: true,
    ...(respond === undefined ? {} : { respond }),
  })
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  await t.telegram.start()
  running.push(t)
  await vi.waitFor(() => {
    expect(t.telegram.caughtUp()).toBe(true)
  })
  return t
}

let next = 5000
/** Sends an update in and waits until it is answered. */
async function send(t: TestApp, u: Omit<TgUpdate, 'update_id'>): Promise<void> {
  const before = t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  t.fakeTelegram.push({ update_id: next++, ...u })
  await vi.waitFor(() => {
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length).toBeGreaterThan(
      before,
    )
  })
  await t.telegram.idle()
}
const text = (t: TestApp, words: string) =>
  send(t, {
    message: {
      message_id: next,
      chat: { id: CHAT, type: 'private' },
      text: words,
      date: Math.floor(Date.now() / 1000),
    },
  })
const press = (t: TestApp, data: string, messageId: number) =>
  send(t, {
    callback_query: {
      id: `cb${String(next)}`,
      data,
      message: { message_id: messageId, chat: { id: CHAT, type: 'private' } },
    },
  })

const delivered = (t: TestApp): SendMessage[] => t.fakeTelegram.delivered
const edits = (t: TestApp) =>
  t.fakeTelegram.calls.flatMap((c) =>
    c.method === 'editMessage' ? [{ id: c.body.message_id, text: c.body.text }] : [],
  )
/** The button data on a sent message, by its label. */
const button = (m: SendMessage | undefined, label: string): string => {
  const rows = (
    m?.reply_markup as { inline_keyboard?: { text: string; callback_data: string }[][] } | undefined
  )?.inline_keyboard
  const b = rows?.flat().find((x) => x.text === label)
  if (b === undefined) throw new Error(`no ${label} button`)
  return b.callback_data
}

const rule = (text = 'Greet Zorbulon first.') => ({
  kind: 'rule',
  from: 'silas',
  title: 'Greet <Zorbulon>',
  why: 'Asked twice & more.',
  payload: { text },
})

describe('a proposal in Telegram (#148)', () => {
  it('is one message with the four lines and Approve · Edit · Decline; Approve applies it', async () => {
    const t = await door()
    const p = await t.proposals.propose(rule(), 'silas')
    const [m] = delivered(t)
    expect(m?.chat_id).toBe(CHAT)
    expect(m?.parse_mode).toBe('HTML')
    expect(m?.text).toBe(
      [
        '<b>Greet &lt;Zorbulon&gt;</b>',
        'Why: Asked twice &amp; more.',
        'Change: Greet Zorbulon first.',
        '<i>Expires in 7 days</i>',
      ].join('\n'),
    )
    const labels = (m?.reply_markup as { inline_keyboard: { text: string }[][] }).inline_keyboard
    expect(labels.map((r) => r.map((b) => b.text))).toEqual([['Approve', 'Edit', 'Decline']])
    const row = await t.proposals.get(p.id)
    expect(row?.chat).toBe(CHAT)
    expect(row?.message).toEqual(expect.any(Number))

    // The inbox edits the message first; the press's own edit then finds it done already
    // ("not modified"), and sends nothing new.
    t.fakeTelegram.fail('editMessage', 400, 'Bad Request: message is not modified', 2)
    const sentBefore = delivered(t).length
    await press(t, button(m, 'Approve'), row?.message ?? 0)
    expect(delivered(t).length).toBe(sentBefore)
    expect(edits(t).map((e) => e.text)).toEqual([
      '<b>Greet &lt;Zorbulon&gt;</b>\n✅ Approved',
      '<b>Greet &lt;Zorbulon&gt;</b>\n✅ Approved',
    ])
    expect(await t.proposals.get(p.id)).toMatchObject({
      state: 'approved',
      decidedWhere: 'telegram',
    })
    expect(t.assistant.store.get().rules.filter((r) => r.from === 'silas')).toHaveLength(1)
    // A second press of the same button runs nothing.
    await press(t, button(m, 'Approve'), row?.message ?? 0)
    expect(t.assistant.store.get().rules.filter((r) => r.from === 'silas')).toHaveLength(1)
  })

  it('Decline edits it to "Declined"', async () => {
    const t = await door()
    const p = await t.proposals.propose(rule(), 'silas')
    await press(t, button(delivered(t)[0], 'Decline'), (await t.proposals.get(p.id))?.message ?? 0)
    expect(edits(t).at(-1)?.text).toContain('Declined')
    expect((await t.proposals.get(p.id))?.state).toBe('rejected')
  })

  it('Edit asks what should change; the next message within 10 minutes reaches Silas with it', async () => {
    const t = await door()
    const p = await t.proposals.propose(rule(), 'silas')
    const id = (await t.proposals.get(p.id))?.message ?? 0
    await press(t, button(delivered(t)[0], 'Edit'), id)
    expect(edits(t).at(-1)?.text).toContain(EDIT_QUESTION)
    expect((await t.proposals.get(p.id))?.state).toBe('pending')
    at(9 * MIN)
    await text(t, 'Make it shorter.')
    const prompt = JSON.stringify(t.fakeAi.requests.at(-1)?.messages)
    expect(prompt).toContain(`Proposal #${String(p.id)} (rule): Greet <Zorbulon>`)
    expect(prompt).toContain(`replaces ${String(p.id)}`)
    expect(prompt).toContain('Make it shorter.')
    // The window is spent: the next message is an ordinary one.
    const asked = t.fakeAi.requests.length
    await text(t, 'Zorbulon, hello.')
    expect(t.fakeAi.requests.length).toBeGreaterThan(asked)
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain('Zorbulon, hello.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).not.toContain('Proposal #')

    // Past the 10 minutes, a message is an ordinary one too.
    await text(t, '/proposals')
    const relisted = delivered(t).at(-1)
    await press(t, button(relisted, 'Edit'), 900)
    at(20 * MIN)
    const askedLater = t.fakeAi.requests.length
    await text(t, 'Make it longer.')
    expect(t.fakeAi.requests.length).toBeGreaterThan(askedLater)
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain('Make it longer.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).not.toContain('Proposal #')
  })

  it('a voice note after Edit carries the proposal, and ends the window as a typed message does', async () => {
    const t = await door()
    await t.voice.update({ transcriber: 'groq' })
    const p = await t.proposals.propose(rule(), 'silas')
    await press(t, button(delivered(t)[0], 'Edit'), (await t.proposals.get(p.id))?.message ?? 0)
    // The fake transcriber answers a note's bytes as its text.
    t.fakeTelegram.files.set('v1', { data: new TextEncoder().encode('Make it shorter.') })
    await send(t, {
      message: {
        message_id: next,
        chat: { id: CHAT, type: 'private' },
        voice: { file_id: 'v1', duration: 4, mime_type: 'audio/ogg' },
        date: Math.floor(Date.now() / 1000),
      },
    })
    const spoken = JSON.stringify(t.fakeAi.requests.at(-1)?.messages)
    expect(spoken).toContain(`Proposal #${String(p.id)} (rule): Greet <Zorbulon>`)
    expect(spoken).toContain('Make it shorter.')
    // The window is spent: a typed message about something else is an ordinary one.
    await text(t, 'Zorbulon, hello.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain('Zorbulon, hello.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).not.toContain('Proposal #')

    // A photo is a next message too: it ends the window, and carries no proposal.
    await text(t, '/proposals')
    await press(t, button(delivered(t).at(-1), 'Edit'), 900)
    t.fakeTelegram.files.set('p1', { data: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) })
    await send(t, {
      message: {
        message_id: next,
        chat: { id: CHAT, type: 'private' },
        photo: [{ file_id: 'p1', width: 800, height: 600 }],
        date: Math.floor(Date.now() / 1000),
      },
    })
    await text(t, 'Zorbulon, goodbye.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).toContain('Zorbulon, goodbye.')
    expect(JSON.stringify(t.fakeAi.requests.at(-1)?.messages)).not.toContain('Proposal #')
  })

  it('Try again after a fault asks with the proposal again', async () => {
    let fail = true
    const t = await door(() => {
      if (fail) throw new Error('a synthetic fault')
      return { text: 'A shorter one is waiting.' }
    })
    const p = await t.proposals.propose(rule(), 'silas')
    await press(t, button(delivered(t)[0], 'Edit'), (await t.proposals.get(p.id))?.message ?? 0)
    await text(t, 'Make it shorter.')
    const failed = delivered(t).at(-1)
    fail = false
    await press(t, button(failed, '↻ Try again'), 901)
    expect(delivered(t).at(-1)?.text).toBe('A shorter one is waiting.')
    const again = JSON.stringify(t.fakeAi.requests.at(-1)?.messages)
    expect(again).toContain(`Proposal #${String(p.id)} (rule): Greet <Zorbulon>`)
    expect(again).toContain('Make it shorter.')
  })

  it('/proposals lists each pending one with its buttons, or says none wait', async () => {
    const t = await door()
    await text(t, '/proposals')
    expect(delivered(t).at(-1)?.text).toBe(EMPTY_LINE)
    await t.proposals.propose(rule(), 'silas')
    await t.proposals.propose(rule('Zorbulon waves.'), 'silas')
    const before = delivered(t).length
    await text(t, '/proposals')
    const listed = delivered(t).slice(before)
    expect(listed.map((m) => m.text.split('\n')[2])).toEqual([
      'Change: Greet Zorbulon first.',
      'Change: Zorbulon waves.',
    ])
    expect(listed.every((m) => button(m, 'Approve').startsWith('wc:'))).toBe(true)
  })

  it('expiry and a decision in the hub edit the message, so the doors agree', async () => {
    const t = await door()
    const a = await t.proposals.propose(rule(), 'silas')
    const b = await t.proposals.propose(rule('Zorbulon waves.'), 'silas')
    const res = await t.call('POST', `/v1/proposals/${String(b.id)}/approve`, { token: t.admin })
    expect(res.status).toBe(200)
    const bMessage = (await t.proposals.get(b.id))?.message
    expect(edits(t).find((e) => e.id === bMessage)?.text).toContain('✅ Approved')
    at(7 * DAY)
    expect((await t.proposals.expireDue()).map((r) => r.id)).toEqual([a.id])
    const aMessage = (await t.proposals.get(a.id))?.message
    expect(edits(t).find((e) => e.id === aMessage)?.text).toContain('Expired')
    // A stale Approve tells the truth and applies nothing.
    const editsBefore = edits(t).length
    await press(t, button(delivered(t)[0], 'Approve'), aMessage ?? 0)
    expect(
      edits(t)
        .slice(editsBefore)
        .map((e) => e.text),
    ).toEqual(['<b>Greet &lt;Zorbulon&gt;</b>\nExpired'])
    expect(t.assistant.store.get().rules.filter((r) => r.from === 'silas')).toHaveLength(1)
  })
})

describe('a kind with its own time (#148, #86)', () => {
  it('stays pressable past the 7-day prune until it expires; a 30-minute one goes', async () => {
    const t = await testApp({ now })
    clock = T0
    const client = new FakeTelegramClient()
    const confirms = new ConfirmService({ db: t.db, client, log: silentLogger(), now })
    const ran: string[] = []
    const buttons = [{ id: 'yes', text: 'Yes' }]
    confirms.on('zlong', (_p, b) => Promise.resolve((ran.push(b), 'Done.')), buttons, {
      ttlMs: 10 * DAY,
    })
    confirms.on('zshort', () => Promise.resolve('Done.'), buttons)
    const [long] = await confirms.ask('zlong', { n: 1 })
    await confirms.ask('zshort', { n: 2 })
    at(8 * DAY)
    await confirms.prune()
    expect(
      t.db.orm
        .select()
        .from(confirmsTable)
        .all()
        .map((r) => r.kind),
    ).toEqual(['zlong'])
    const data = long?.[0]?.callback_data ?? ''
    await confirms.press(CHAT, undefined, data, AbortSignal.timeout(1000))
    expect(ran).toEqual(['yes'])
  })
})
