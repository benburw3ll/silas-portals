// The pairing code (#297): only a private /start with the live code captures the chat.
import { pino } from 'pino'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { TgUpdate } from '../src/telegram/client.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import {
  PAIR_ALPHABET,
  PAIR_TRIES,
  PairingRefused,
  PRIVATE_LINE,
  TelegramService,
} from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { pluginScope } from '../src/auth/scopes.ts'
import { silentLogger, testApp, type TestApp } from './helpers.ts'

const OWNER = 1001
const STRANGER = 99
/** Never a real code: 0 and O are not in the alphabet. */
const WRONG = 'ZORB00'
const ONLINE = /This chat is now the only one I answer/

let next = 500
const text = (t: string, chat = OWNER, type = 'private'): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: chat, type }, text: t },
})

let running: TelegramService[] = []
afterEach(async () => {
  for (const s of running) await s.stop()
  running = []
})

/** A service on a clock the test moves, logging at debug into `lines`, switched on and started. */
async function paired(t: TestApp, chatId: number | null = null) {
  let ms = Date.UTC(2030, 0, 1)
  const lines: string[] = []
  const store = new TelegramStore(t.db)
  await store.update({ mode: 'on', chatId })
  const client = t.fakeTelegram
  const service = new TelegramService({
    bot: { key: 'dev', client: 'fake' },
    client,
    store,
    dispatch: new TelegramDispatch({ client, assistant: t.assistant, log: silentLogger() }),
    journal: new TelegramJournal(t.db),
    // No time, pid or host: any number left in a line is the service's own.
    log: pino(
      { level: 'debug', base: null, timestamp: false },
      { write: (s: string) => lines.push(s) },
    ),
    sleep: () => Promise.resolve(),
    now: () => new Date(ms),
  })
  running.push(service)
  await service.start()
  await vi.waitFor(() => {
    expect(service.caughtUp()).toBe(true)
  })
  /** Pushes an update and waits until `sent` messages have gone out in all. */
  const send = async (u: TgUpdate, sent: number) => {
    client.push(u)
    await vi.waitFor(() => {
      expect(client.sent).toHaveLength(sent)
    })
  }
  const advance = (by: number) => {
    ms += by
  }
  return { service, store, client, lines, send, advance }
}

/** No line holds a chat's id or a code. */
function clean(lines: readonly string[], codes: readonly string[]) {
  expect(lines.length).toBeGreaterThan(0)
  for (const line of lines) {
    for (const bad of [String(OWNER), String(STRANGER), ...codes]) expect(line).not.toContain(bad)
  }
}

describe('Telegram pairing', () => {
  it('answers /start with no code or a wrong one with one line, and captures with the code', async () => {
    const t = await testApp()
    const { service, store, client, lines, send } = await paired(t)
    const { code } = await service.pair()
    expect(code).toMatch(new RegExp(`^[${PAIR_ALPHABET}]{6}$`))
    expect((await service.view()).pairing).toEqual({ expires: expect.any(String) as unknown })
    expect(JSON.stringify(await service.view())).not.toContain(code)

    await send(text('/start'), 1)
    await send(text(`/start ${WRONG}`), 2)
    expect(client.sent.map((m) => m.text)).toEqual([PRIVATE_LINE, PRIVATE_LINE])
    expect((await store.get()).chatId).toBeNull()

    // A group never pairs, even with the code: it isn't answered at all.
    client.push(text(`/start ${code}`, STRANGER, 'group'))
    // The bot-mention form, lower-cased, is the same /start.
    await send(text(`/start@zorbulon_bot ${code.toLowerCase()}`), 4)
    expect(client.sent[2]?.text).toMatch(ONLINE)
    expect(client.sent.every((m) => m.chat_id === OWNER)).toBe(true)
    expect((await store.get()).chatId).toBe(OWNER)
    expect((await service.view()).pairing).toBeNull()

    // Spent: the same code from another private chat is ignored, as every stranger is.
    client.push(text(`/start ${code}`, STRANGER))
    await send(text('/reset'), 5)
    expect(client.sent.every((m) => m.chat_id === OWNER)).toBe(true)
    expect((await store.get()).chatId).toBe(OWNER)

    const all = lines.join('\n')
    expect(all.match(/refused a Telegram pairing/g)).toHaveLength(2)
    expect(all).toContain('Telegram chat captured')
    clean(lines, [code, code.toLowerCase(), WRONG])
    // Nothing of the pairing was journaled: the code never reaches the database.
    expect(
      JSON.stringify(t.db.sqlite.prepare('SELECT * FROM telegram_updates').all()),
    ).not.toContain(code)
  })

  it('captures nothing with a code older than 5 minutes, or one a new code replaced', async () => {
    const t = await testApp()
    const { service, store, client, lines, send, advance } = await paired(t)
    const old = (await service.pair()).code
    advance(6 * 60_000)
    expect((await service.view()).pairing).toBeNull()
    await send(text(`/start ${old}`), 1)
    expect(client.sent[0]?.text).toBe(PRIVATE_LINE)

    // Two codes in a row match one time in 2^30.
    const replaced = (await service.pair()).code
    const live = (await service.pair()).code
    expect(live).not.toBe(replaced)
    await send(text(`/start ${replaced}`), 2)
    expect(client.sent[1]?.text).toBe(PRIVATE_LINE)
    expect((await store.get()).chatId).toBeNull()
    clean(lines, [old, replaced, live])
  })

  it('spends the code after 5 wrong codes, so the right one fails after them', async () => {
    const t = await testApp()
    const { service, store, client, lines, send } = await paired(t)
    const { code } = await service.pair()
    // A bare /start (Telegram's Start button) is refused but uses none of the code's tries.
    await send(text('/start'), 1)
    for (let i = 1; i < PAIR_TRIES; i++) await send(text(`/start ${WRONG}`), 1 + i)
    expect((await service.view()).pairing).not.toBeNull()
    await send(text(`/start ${WRONG}`), PAIR_TRIES + 1)
    expect((await service.view()).pairing).toBeNull()
    await send(text(`/start ${code}`), PAIR_TRIES + 2)
    expect(client.sent.map((m) => m.text)).toEqual(Array(PAIR_TRIES + 2).fill(PRIVATE_LINE))
    expect((await store.get()).chatId).toBeNull()
    expect(lines.join('\n')).toContain('Telegram pairing code spent')
    clean(lines, [code, WRONG])
  })

  it('changes nothing for a home with a chat set: no code, and /start <code> from another chat is ignored', async () => {
    const t = await testApp()
    const { service, store, client, lines, send } = await paired(t, OWNER)
    await expect(service.pair()).rejects.toBeInstanceOf(PairingRefused)
    expect((await service.view()).pairing).toBeNull()
    const guess = 'ZORBUL'
    client.push(text(`/start ${guess}`, STRANGER))
    const reset = text('/reset')
    await send(reset, 1)
    expect(client.sent[0]?.chat_id).toBe(OWNER)
    expect((await store.get()).chatId).toBe(OWNER)
    // The owner's updates are journaled as before; the stranger's is not.
    const ids = t.db.sqlite.prepare('SELECT id FROM telegram_updates').all()
    expect(ids).toEqual([{ id: reset.update_id }])
    clean(lines, [guess])
  })
})

describe('POST /v1/telegram/pair', () => {
  it('gives an admin a code while no chat is set, and 409 once one is', async () => {
    const t = await testApp()
    const reader = t.tokens.createEphemeral('reader', [pluginScope('example')]).token
    expect((await t.call('POST', '/v1/telegram/pair', { token: reader })).status).toBe(403)

    const res = await t.call('POST', '/v1/telegram/pair', { token: t.admin })
    expect(res.status).toBe(201)
    const body = (await res.json()) as { code: string; expires: string }
    expect(body.code).toHaveLength(6)
    const view = await t.call('GET', '/v1/telegram', { token: t.admin })
    expect(await view.text()).not.toContain(body.code)

    await t.telegramStore.update({ chatId: OWNER })
    const set = await t.call('POST', '/v1/telegram/pair', { token: t.admin })
    expect(set.status).toBe(409)
    expect(await set.json()).toEqual({ error: 'chat_set' })
  })
})
