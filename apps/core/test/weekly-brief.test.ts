// The weekly brief (#147): the one turn Silas starts himself, on a fake clock in UTC (the test
// profile's zone), with the fake AI and Telegram clients and the example portal's synthetic notes.
// 2030-01-06 is a Sunday.
import { ActionError } from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Budget } from '../src/ai/budget.ts'
import { FakeAiClient } from '../src/ai/fake-client.ts'
import { AiService } from '../src/ai/service.ts'
import { DESKTOP_CHAT } from '../src/assistant/actions.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { BRIEF_ASK, BRIEF_MAX_TOKENS, BriefMark, WeeklyBrief } from '../src/coach/brief.ts'
import { aiUsage, nudgeOutcomes } from '../src/db/schema/core.ts'
import {
  examplePlugin,
  fakeAi,
  MemoryLedger,
  silentLogger,
  testApp,
  type TestApp,
} from './helpers.ts'

const SUNDAY_1800 = new Date('2030-01-06T18:00:00Z')
const at = (iso: string) => new Date(iso)
const BRIEF_TEXT = 'Zorbulon week: notes on two days. Next week, one note a day.'
const CHAT = 4242

/** The fake Claude: the brief's own call answers with BRIEF_TEXT, any other with the plain fake. */
const respond = (params: { system?: unknown }) => ({
  text: JSON.stringify(params.system ?? '').includes('weekly brief')
    ? BRIEF_TEXT
    : 'This is a fake reply.',
})

/** The brief as core wires it, over the test app's parts; a second one is core after a restart. */
function briefOf(t: TestApp, ai: Pick<AiService, 'ask'> | null = t.ai) {
  const mark = new BriefMark(t.db)
  const brief = new WeeklyBrief({
    db: t.db,
    mark,
    ai,
    settings: () => t.assistant.store.get(),
    ownerName: () => t.profile.get().name,
    timeZone: () => t.profile.timeZone(),
    daily: t.daily,
    plugins: () => t.host.registry.plugins,
    host: t.host,
    masters: t.masters,
    proposals: t.proposals,
    memory: new ChatMemory(t.db),
    telegram: { client: t.fakeTelegram, state: () => t.telegramStore.get() },
    desktopChat: DESKTOP_CHAT,
    log: silentLogger(),
  })
  return { brief, mark }
}

/** A home with the brief on (Sundays at 18:00), Telegram paired and a week of synthetic notes. */
async function home(): Promise<TestApp> {
  vi.useFakeTimers({ toFake: ['Date'] })
  const t = await testApp({ respond })
  const on = await t.call('PATCH', '/v1/assistant', {
    token: t.admin,
    body: { brief: { on: true, day: 'sun', at: '18:00' } },
  })
  expect(on.status).toBe(200)
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  await t.masters.update(examplePlugin, { wants: { notesPerDay: 1 } })
  // Notes on two days of the week before.
  for (const day of ['2030-01-01T09:00:00Z', '2030-01-03T09:00:00Z']) {
    vi.setSystemTime(at(day))
    await t.host.call('example.addNote', { text: 'A synthetic note' })
  }
  vi.setSystemTime(SUNDAY_1800)
  await t.daily.backfill(7)
  return t
}

const briefsSent = (t: TestApp) =>
  t.fakeTelegram.delivered.filter((m) => m.text.includes('Weekly brief') || m.text === BRIEF_TEXT)

afterEach(() => {
  vi.useRealTimers()
})

describe('the weekly brief (#147)', () => {
  it('is off by default, and a time is HH:MM', async () => {
    const t = await testApp()
    expect(t.assistant.store.get().brief).toEqual({ on: false, day: 'sun', at: '18:00' })
    const bad = await t.call('PATCH', '/v1/assistant', {
      token: t.admin,
      body: { brief: { at: '25:00' } },
    })
    expect(bad.status).toBe(400)
    expect(await briefOf(t).brief.tick(SUNDAY_1800)).toBe('off')
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('goes once a week at its day and time, is skipped 2 h late, and never repeats after a restart', async () => {
    const t = await home()
    const { brief } = briefOf(t)
    // Before its time this Sunday, last Sunday's slot is days late: taken, never sent.
    expect(await brief.tick(at('2030-01-06T17:59:00Z'))).toBe('late')
    expect(briefsSent(t)).toHaveLength(0)
    expect(await brief.tick(SUNDAY_1800)).toBe('sent')
    expect(await brief.tick(at('2030-01-06T18:05:00Z'))).toBe('done')
    // A restart: a new brief and mark over the same database send nothing more this week.
    const again = briefOf(t).brief
    for (const iso of ['2030-01-06T19:00:00Z', '2030-01-08T12:00:00Z', '2030-01-12T23:59:00Z']) {
      expect(await again.tick(at(iso))).toBe('done')
    }
    expect(briefsSent(t)).toHaveLength(1)
    // The next Sunday found 2 h 1 min late (the PC slept): skipped, and that week stays done.
    expect(await again.tick(at('2030-01-13T20:01:00Z'))).toBe('late')
    expect(await again.tick(at('2030-01-13T20:02:00Z'))).toBe('done')
    // The Sunday after, just under 2 h late: sent.
    vi.setSystemTime(at('2030-01-20T19:59:00Z'))
    expect(await again.tick(at('2030-01-20T19:59:00Z'))).toBe('sent')
    expect(briefsSent(t)).toHaveLength(2)
  })

  it('makes exactly one AI call, no tools, on the chat model, charged as core:coach', async () => {
    const t = await home()
    await t.proposals.propose(
      { kind: 'rule', from: 'silas', title: 'A rule', why: 'Asked.', payload: { text: 'Zorb.' } },
      'silas',
    )
    await t.db.orm.insert(nudgeOutcomes).values({
      name: 'example.evening',
      portal: 'example',
      day: '2030-01-03',
      weekday: 4,
      steps: 1,
      outcome: 'acted',
    })
    const calls = t.fakeAi.requests.length
    expect(await briefOf(t).brief.tick(SUNDAY_1800)).toBe('sent')
    const made = t.fakeAi.requests.slice(calls)
    expect(made).toHaveLength(1)
    const [req] = made
    expect(req?.model).toBe(t.assistant.store.get().model.chat)
    expect(req?.max_tokens).toBe(BRIEF_MAX_TOKENS)
    expect(req?.tools ?? []).toEqual([])
    // It reads the week: the goal met on 2 of 7 days, the nudge, the proposal, the week ahead.
    const asked = JSON.stringify(req?.messages)
    for (const part of [
      'Example, Notes a day: met on 2 of 7 days',
      '1 note written.',
      '[Nudges this week:] 1 sent, 1 acted',
      "[Proposals waiting for the owner's OK:] 1",
      'Example: Notes a day: 1',
    ]) {
      expect(asked).toContain(part)
    }
    const charged = await t.db.orm.select().from(aiUsage).where(eq(aiUsage.source, 'core:coach'))
    expect(charged).toHaveLength(1)
    // On Telegram: its words, and one button that runs /proposals with no AI.
    const [sent] = briefsSent(t)
    expect(sent?.chat_id).toBe(CHAT)
    expect(sent?.text).toBe(BRIEF_TEXT)
    expect(sent?.reply_markup).toEqual({
      inline_keyboard: [[{ text: 'Proposals (1)', callback_data: 'wb:/proposals' }]],
    })
  })

  it('sends the free template with no AI call when a cap refuses or the AI is not set up', async () => {
    const t = await home()
    // The day's $1 is spent: the cap refuses before anything is sent to Claude.
    const ledger = new MemoryLedger()
    ledger.entries.push({
      at: new Date(),
      source: 'core:other',
      model: 'claude-haiku-5-5',
      usage: { inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0 },
      usd: 1,
      stop: 'end_turn',
      estimated: false,
    })
    const capped = fakeAi({ ledger, now: () => new Date() })
    const refused = await briefOf(t, capped.ai).brief.send(SUNDAY_1800)
    expect(refused).toMatchObject({ via: 'template', reason: 'ai_cap_reached', telegram: true })
    expect(capped.fake.requests).toHaveLength(0)
    // No Claude key: the client says so before any call.
    class NoKey extends FakeAiClient {
      override countTokens(): Promise<number> {
        return Promise.reject(new ActionError('ai_not_configured', 'No key yet.', 503))
      }
    }
    const noKey = new NoKey()
    const log = silentLogger()
    const budget = new Budget({ ledger: new MemoryLedger(), log, timeZone: () => 'UTC' })
    const unsetAi = new AiService({ client: noKey, budget, log })
    const unset = await briefOf(t, unsetAi).brief.send(SUNDAY_1800)
    expect(unset).toMatchObject({ via: 'template', reason: 'ai_not_configured' })
    expect(noKey.requests).toHaveLength(0)
    expect(t.fakeAi.requests).toHaveLength(0)
    for (const m of briefsSent(t)) {
      expect(m.text).toContain(
        '<b>Weekly brief</b>\nThis week: Notes a day on 2 of 7 days (Example).',
      )
      expect(m.text).toContain('Next week: Notes a day: 1 (Example).')
    }
    expect(briefsSent(t)).toHaveLength(2)
  })

  it("is in the desktop chat's thread after a restart, and an answer there has it as context", async () => {
    const t = await home()
    expect(await briefOf(t).brief.tick(SUNDAY_1800)).toBe('sent')
    // Read back from the database, as after a restart: Silas's words only, never the marker.
    const chat = await t.call('GET', '/v1/commands/chat', { token: t.admin })
    const { turns } = (await chat.json()) as { turns: { who: string; text: string }[] }
    expect(turns.map((e) => [e.who, e.text])).toEqual([['silas', BRIEF_TEXT]])
    const read = async () =>
      (await (await t.call('GET', '/v1/commands/brief', { token: t.admin })).json()) as {
        unread: boolean
        text: string | null
      }
    expect(await read()).toMatchObject({ unread: true, text: BRIEF_TEXT })
    const scene = async () =>
      (
        (await (await t.call('GET', '/v1/layout/scene', { token: t.admin })).json()) as {
          brief: { unread: boolean }
        }
      ).brief
    expect(await scene()).toEqual({ unread: true })
    // The owner answers in the desktop chat: the turn carries the brief before the new words.
    const before = t.fakeAi.requests.length
    await t.assistant.ask(
      'desktop',
      DESKTOP_CHAT,
      'Make it two a day',
      new AbortController().signal,
      {
        plan: true,
      },
    )
    const turn = t.fakeAi.requests.slice(before).map((r) => JSON.stringify(r.messages))
    expect(turn.some((m) => m.includes(BRIEF_TEXT) && m.includes(BRIEF_ASK))).toBe(true)
    // Opening the chat marks it read, for the row and the strip.
    expect((await t.call('POST', '/v1/commands/brief/read', { token: t.admin })).status).toBe(200)
    expect(await read()).toMatchObject({ unread: false })
    expect(await scene()).toEqual({ unread: false })
  })
})
