// The owner's own location over Telegram (#509, ADR-0036 decisions 6 and 7): handed to the
// presence portal's internal presence.fix by core's own caller, one line back, and
// core.locationShared with a time only. No coordinate in a log line, an event, the journal or a
// reply; another chat, a venue and a forwarded location reach nothing; with the portal off or
// paused, today's line and nothing published. Made-up coordinates near latitude 0, longitude 0.
import { type PluginDef } from '@silas/sdk'
import { pino } from 'pino'
import { describe, expect, it, vi } from 'vitest'
import examplePlugin from '../../../plugins/example/server/index.ts'
import { presencePlugin } from '../../../plugins/presence/server/index.ts'
import { telegramUpdates } from '../src/db/schema/core.ts'
import type { BusEvent } from '../src/events/bus.ts'
import type { PluginHost } from '../src/plugins/host.ts'
import type { TgMessage, TgUpdate } from '../src/telegram/client.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { FakeTelegramClient } from '../src/telegram/fake-client.ts'
import { journalCopy, TelegramJournal } from '../src/telegram/journal.ts'
import {
  AT_PLACE_LINE,
  FOLLOWING_LINE,
  NOT_AT_PLACE_LINE,
  TelegramLocations,
} from '../src/telegram/location.ts'
import { TelegramService } from '../src/telegram/service.ts'
import { TelegramStore } from '../src/telegram/store.ts'
import { testApp } from './helpers.ts'

const CHAT = 4242
const STRANGER = 77
/** About 50 m from Place A's centre; odd digits, so a leak is easy to find. */
const IN_A = { latitude: 0.000123, longitude: 0.000456 }
const OUTSIDE = { latitude: 0.0731, longitude: 0.0642 }
const LEAKS = ['0.000123', '0.000456', '0.0731', '0.0642']

let next = 1000
const seconds = () => Math.floor(Date.now() / 1000)
const message = (fields: Partial<TgMessage>, chat = CHAT): TgUpdate => ({
  update_id: next++,
  message: { message_id: next, chat: { id: chat, type: 'private' }, date: seconds(), ...fields },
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

async function owned(opts: { plugins?: PluginDef[]; off?: PluginDef[] } = {}) {
  const presence = presencePlugin({ probe: quietProbe })
  const t = await testApp({
    plugins: opts.plugins ?? [presence],
    ...(opts.off === undefined ? {} : { off: opts.off }),
  })
  const lines: string[] = []
  const log = pino({ level: 'debug' }, { write: (s: string) => lines.push(s) })
  const calls: { name: string; input: unknown }[] = []
  const host: Pick<PluginHost, 'call'> = {
    call: (name, input, o) => {
      calls.push({ name, input })
      return t.host.call(name, input, o)
    },
  }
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
    locations: new TelegramLocations({ host, bus: t.bus, log }),
    log,
    sleep: () => Promise.resolve(),
  })
  await service.start()
  await vi.waitFor(() => {
    expect(service.caughtUp()).toBe(true)
  })
  const replies = async (n: number) => {
    await vi.waitFor(() => {
      expect(client.sent.length).toBeGreaterThanOrEqual(n)
    })
    await service.idle()
    return client.sent.map((m) => m.text)
  }
  const fixes = () => calls.filter((c) => c.name === 'presence.fix')
  return { t, client, service, lines, published, replies, fixes }
}

/** Place A at latitude 0, longitude 0, 150 m, made as the owner's widget does. */
async function placeA(t: Awaited<ReturnType<typeof owned>>['t']) {
  const saved = await t.host.call('presence.savePlace', { label: 'Place A', lat: 0, lon: 0 })
  expect(saved.ok).toBe(true)
}

describe("the owner's location over Telegram (#509)", () => {
  it('hands a single share to presence.fix once, answers the place, and leaks no coordinate', async () => {
    const o = await owned()
    await placeA(o.t)
    o.client.push(message({ location: IN_A }))
    expect(await o.replies(1)).toEqual([AT_PLACE_LINE])
    expect(o.fixes()).toHaveLength(1)
    expect(o.fixes()[0]?.input).toMatchObject({
      lat: IN_A.latitude,
      lon: IN_A.longitude,
      live: false,
    })
    const shared = o.published.filter((e) => e.topic === 'core.locationShared')
    expect(shared).toHaveLength(1)
    expect(Object.keys(shared[0]?.payload as object)).toEqual(['at'])
    expect(o.published.map((e) => e.topic)).toContain('presence.atPlace')
    o.client.push(message({ location: OUTSIDE }))
    expect(await o.replies(2)).toEqual([AT_PLACE_LINE, NOT_AT_PLACE_LINE])
    const everything = JSON.stringify([o.lines, o.published.map((e) => e.payload), o.client.sent])
    for (const leak of LEAKS) expect(everything).not.toContain(leak)
    expect(everything).not.toContain('Place A')
  })

  it('answers a live share once, and hands its updates on with no reply', async () => {
    const o = await owned()
    await placeA(o.t)
    o.client.push(message({ location: { ...IN_A, live_period: 900 } }))
    o.client.push(edit({ location: { ...IN_A, live_period: 900 } }))
    o.client.push(edit({ location: { ...IN_A, live_period: 900 } }))
    o.client.push(message({ location: OUTSIDE }))
    expect(await o.replies(2)).toEqual([FOLLOWING_LINE, NOT_AT_PLACE_LINE])
    expect(o.fixes().map((c) => (c.input as { live: boolean }).live)).toEqual([
      true,
      true,
      true,
      false,
    ])
    // Two agreeing live fixes moved the owner into Place A once.
    expect(o.published.filter((e) => e.topic === 'presence.atPlace')).toHaveLength(1)
  })

  it("calls nothing for another chat's location, a venue or a forwarded one", async () => {
    const o = await owned()
    await placeA(o.t)
    o.client.push(message({ location: IN_A }, STRANGER))
    o.client.push(message({ location: IN_A, venue: true }))
    o.client.push(message({ location: IN_A, forward_origin: true }))
    expect(await o.replies(2)).toEqual([
      "I can't read places yet. Type it out as text and I'll answer that.",
      "I can't read locations yet. Type it out as text and I'll answer that.",
    ])
    expect(o.fixes()).toEqual([])
    expect(o.client.sent.every((m) => m.chat_id === CHAT)).toBe(true)
  })

  it('gives today’s line and publishes nothing when the portal is off, missing or paused', async () => {
    for (const setup of [
      { plugins: [examplePlugin], off: [presencePlugin({ probe: quietProbe })] },
      { plugins: [examplePlugin] },
    ]) {
      const o = await owned(setup)
      o.client.push(message({ location: IN_A }))
      expect(await o.replies(1)).toEqual([
        "I can't read locations yet. Type it out as text and I'll answer that.",
      ])
      expect(o.published.map((e) => e.topic)).not.toContain('core.locationShared')
    }
    const o = await owned()
    await placeA(o.t)
    expect((await o.t.host.call('presence.setPaused', { paused: true })).ok).toBe(true)
    o.client.push(message({ location: IN_A }))
    expect(await o.replies(1)).toEqual([
      "I can't read locations yet. Type it out as text and I'll answer that.",
    ])
    expect(o.published.map((e) => e.topic)).not.toContain('core.locationShared')
    expect(await o.t.host.call('presence.kept', {})).toMatchObject({
      ok: true,
      output: { fix: { count: 0 }, changes: { count: 0 } },
    })
  })

  it('never writes a location to the journal: only that one was there', async () => {
    const o = await owned()
    const u = message({ location: { ...IN_A, live_period: 60 } })
    expect(journalCopy(u).message?.location).toBeNull()
    await new TelegramJournal(o.t.db).receive([u, edit({ location: IN_A })], false, new Date())
    const rows = await o.t.db.orm.select({ payload: telegramUpdates.payload }).from(telegramUpdates)
    const kept = JSON.stringify(rows)
    expect(rows.length).toBeGreaterThanOrEqual(2)
    for (const leak of LEAKS) expect(kept).not.toContain(leak)
    const first = JSON.parse(rows[0]?.payload ?? '{}') as { message?: { location?: unknown } }
    expect(first.message?.location).toBeNull()
  })
})
