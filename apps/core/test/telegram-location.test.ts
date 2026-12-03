// A location the owner shares over Telegram (#1409, ADR-0024): no portal takes it any more, so it
// reaches no action, publishes nothing and gets today's line, and a live share's updates get
// none. The journal still keeps only that a location was there, never its fields (ADR-0036
// decision 7). Made-up coordinates near latitude 0, longitude 0.
import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import { presencePlugin } from '../../../plugins/presence/server/index.ts'
import { telegramUpdates } from '../src/db/schema/core.ts'
import type { BusEvent } from '../src/events/bus.ts'
import type { TgMessage, TgUpdate } from '../src/telegram/client.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { journalCopy, TelegramJournal } from '../src/telegram/journal.ts'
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
const message = (fields: Partial<TgMessage>): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: CHAT, type: 'private' }, date: seconds(), ...fields },
})
const edit = (fields: Partial<TgMessage>): TgUpdate => ({
  update_id: next++,
  edited_message: {
    message_id: 1,
    chat: { id: CHAT, type: 'private' },
    date: seconds(),
    edit_date: seconds(),
    ...fields,
  },
})

const quietProbe = { look: () => Promise.resolve([]) }

describe('a location shared over Telegram (#1409)', () => {
  it('reaches no portal, with Presence on: today’s line once, nothing called or published', async () => {
    const t = await testApp({ plugins: [presencePlugin({ probe: quietProbe })] })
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
    expect(journalCopy(u).message?.location).toBeNull()
    await new TelegramJournal(t.db).receive([u, edit({ location: HERE })], false, new Date())
    const rows = await t.db.orm.select({ payload: telegramUpdates.payload }).from(telegramUpdates)
    const kept = JSON.stringify(rows)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const leak of LEAKS) expect(kept).not.toContain(leak)
    const first = JSON.parse(rows[0]?.payload ?? '{}') as { message?: { location?: unknown } }
    expect(first.message?.location).toBeNull()
  })
})
