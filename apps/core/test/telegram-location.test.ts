// A location the owner shares over Telegram (#1409, ADR-0024): no portal takes it any more, so it
// reaches no action, publishes nothing and gets today's line, and a live share's updates get
// none. It parses as there and no more (#1493), so its fields reach no log, journal or chat
// memory (ADR-0036 decision 7). Made-up coordinates near latitude 0, longitude 0.
import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { telegramUpdates } from '../src/db/schema/core.ts'
import type { BusEvent } from '../src/events/bus.ts'
import { parseUpdates, type TgUpdate } from '../src/telegram/client.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { TelegramJournal } from '../src/telegram/journal.ts'
import { unreadLine } from '../src/telegram/kinds.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { testApp } from './helpers.ts'

const CHAT = 4242
/** Odd digits, so a leak is easy to find. */
const HERE = { latitude: 0.000123, longitude: 0.000456 }
const LEAKS = ['0.000123', '0.000456']

let next = 1000
const seconds = () => Math.floor(Date.now() / 1000)
/** An update as Telegram sends it, read the way core reads getUpdates' result. */
const parsed = (raw: object): TgUpdate => {
  const [u] = parseUpdates([raw])
  if (u === undefined) throw new Error('no update')
  return u
}
const message = (fields: object): TgUpdate =>
  parsed({
    update_id: next++,
    message: { message_id: next, chat: { id: CHAT, type: 'private' }, date: seconds(), ...fields },
  })
const edit = (fields: object): TgUpdate =>
  parsed({
    update_id: next++,
    edited_message: {
      message_id: 1,
      chat: { id: CHAT, type: 'private' },
      date: seconds(),
      edit_date: seconds(),
      ...fields,
    },
  })

describe('a location shared over Telegram (#1409)', () => {
  it('parses as there and no more: no coordinates kept, a live one too (#1493)', () => {
    for (const location of [HERE, { ...HERE, horizontal_accuracy: 5, live_period: 900 }]) {
      const u = message({ location })
      expect(u.message?.location).toBe(true)
      for (const leak of LEAKS) expect(JSON.stringify(u)).not.toContain(leak)
    }
    // One that doesn't read as coordinates is still known to be there.
    expect(message({ location: 'zorbulon' }).message?.location).toBe(true)
    expect(message({ text: 'hi' }).message?.location).toBeUndefined()
  })

  it('reaches no portal: today’s line once, nothing called or published', async () => {
    const t = await testApp()
    const calls = vi.spyOn(t.host, 'call')
    const lines: string[] = []
    const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
    const published: BusEvent[] = []
    t.bus.subscribe(['*'], (e) => published.push(e))
    const client = new FakeTelegramClient()
    const store = new TelegramStore(t.db)
    await store.update({ mode: 'on', chatId: CHAT })
    const service = new TelegramService({
      bot: { key: 'dev', client: 'fake' },
      client,
      store,
      dispatch: new TelegramDispatch({ client, assistant: t.assistant, log }),
      journal: new TelegramJournal(t.db),
      host: t.host,
      log,
      sleep: () => Promise.resolve(),
    })
    await service.start()
    await vi.waitFor(() => {
      expect(service.caughtUp()).toBe(true)
    })

    client.push(message({ location: HERE }))
    client.push(message({ location: { ...HERE, live_period: 900 } }))
    client.push(edit({ location: { ...HERE, live_period: 900 } }))
    await vi.waitFor(() => {
      expect(client.sent.length).toBeGreaterThanOrEqual(2)
    })
    await service.idle()
    await service.stop()

    // One line for each share, none for the live share's update.
    expect(client.sent.map((m) => m.text)).toEqual([unreadLine('location'), unreadLine('location')])
    expect(calls).not.toHaveBeenCalled()
    expect(published).toEqual([])
    const everything = JSON.stringify([lines, client.sent])
    for (const leak of LEAKS) expect(everything).not.toContain(leak)
  })

  it('never writes a location to the journal: only that one was there', async () => {
    const t = await testApp({ plugins: [] })
    const u = message({ location: { ...HERE, live_period: 60 } })
    await new TelegramJournal(t.db).receive([u, edit({ location: HERE })], false, new Date())
    const rows = await t.db.orm.select({ payload: telegramUpdates.payload }).from(telegramUpdates)
    const kept = JSON.stringify(rows)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const leak of LEAKS) expect(kept).not.toContain(leak)
    const first = JSON.parse(rows[0]?.payload ?? '{}') as { message?: { location?: unknown } }
    expect(first.message?.location).toBe(true)
  })
})
