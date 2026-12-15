// The weekly report (#147, #110): the one turn Silas starts himself, and it says only what he
// noticed (ADR-0095). On a fake clock in UTC (the test profile's zone), with the fake AI and
// Telegram clients and invented portals. 2030-01-06 is a Sunday.
import {
  ActionError,
  defineEvent,
  defineManifest,
  defineMaster,
  definePlugin,
  SDK_API_VERSION,
} from '@silas/sdk'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { Budget } from '../src/ai/budget.ts'
import { FakeAiClient } from '../src/ai/fake-client.ts'
import { AiService } from '../src/ai/service.ts'
import { DESKTOP_CHAT } from '../src/assistant/actions.ts'
import { ChatMemory } from '../src/assistant/memory.ts'
import { AssistantStore } from '../src/assistant/store.ts'
import { BRIEF_ASK, BRIEF_MAX_TOKENS, BriefMark, WeeklyBrief } from '../src/coach/brief.ts'
import { faithful, NOTHING_LINE } from '../src/coach/report.ts'
import { aiUsage, nudgeOutcomes } from '../src/db/schema/core.ts'
import type { NoticeView } from '../src/notices/service.ts'
import { addDays } from '../src/time.ts'
import { fakeAi, MemoryLedger, silentLogger, testApp, type TestApp } from './helpers.ts'

const SUNDAY_1800 = new Date('2030-01-06T18:00:00Z')
const at = (iso: string) => new Date(iso)
const CHAT = 4242
const press = () => new AbortController().signal

const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable()
  .default(null)
/** An invented portal with four reminders: what a report is made of here. */
const zorb = definePlugin({
  manifest: defineManifest({
    id: 'zorb',
    name: 'Zorb Lab',
    version: '0.1.0',
    description: 'An invented portal.',
    apiVersion: SDK_API_VERSION,
    master: defineMaster({
      wants: z.object({ polishBy: clock.describe('Polish the orb by') }),
      nudges: [
        {
          name: 'zorb.polish',
          title: 'Polish the orb',
          description: 'Asks once.',
          text: 'Time to polish.',
          startAt: { want: 'polishBy' },
          resolveOn: { topic: 'zorb.polished' },
          ladder: [{ kind: 'message', afterMinutes: 0 }],
        },
        ...['feed', 'dust', 'spin'].map((id) => ({
          name: `zorb.${id}`,
          title: `${id} the orb`,
          description: 'Asks once.',
          text: 'Time for it.',
          resolveOn: { topic: 'zorb.polished' },
          ladder: [{ kind: 'message' as const, afterMinutes: 0 }],
        })),
      ],
    }),
  }),
  events: [
    defineEvent({
      topic: 'zorb.polished',
      description: 'The orb was polished.',
      payload: z.object({}),
    }),
  ],
})

/** `n` days of a reminder that went out at 10:00, the last yesterday; `acted` ones after `late` min. */
async function reminder(t: TestApp, name: string, n: number, acted: number, late = 270) {
  for (let i = 0; i < n; i++) {
    const day = addDays('2030-01-05', -i)
    await t.db.orm.insert(nudgeOutcomes).values({
      name,
      portal: 'zorb',
      day,
      weekday: 1,
      steps: 1,
      firstSentAt: `${day}T10:00:00.000Z`,
      ...(i < acted
        ? { outcome: 'acted' as const, seconds: late * 60 }
        : { outcome: 'ignored' as const }),
    })
  }
}

/** The report's own call answers with `items`; any other with the plain fake. */
type Items = (ids: readonly number[]) => { id: number; text: string }[]
const answering =
  (items: Items) =>
  (params: { system?: unknown; messages: unknown }): { text: string } => {
    if (!JSON.stringify(params.system ?? '').includes('Once a week you tell')) {
      return { text: 'This is a fake reply.' }
    }
    const ids = [...JSON.stringify(params.messages).matchAll(/\[Notice (\d+),/g)].map((m) =>
      Number(m[1]),
    )
    return { text: JSON.stringify({ items: items(ids) }) }
  }
const FEED = 'You mostly skip the feed the orb reminder. One tap switches it off.'

/** A home with the report on (Sundays at 18:00) and Telegram paired; nothing to notice yet. */
async function home(items: Items = (ids) => [{ id: ids[0] ?? 0, text: FEED }]): Promise<TestApp> {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(SUNDAY_1800)
  const t = await testApp({ plugins: [zorb], respond: answering(items), now: () => new Date() })
  const on = await t.call('PATCH', '/v1/assistant', {
    token: t.admin,
    body: { brief: { on: true, day: 'sun', at: '18:00' } },
  })
  expect(on.status).toBe(200)
  await t.telegramStore.update({ mode: 'on', chatId: CHAT })
  await t.masters.update(zorb, {
    wants: { polishBy: '10:00' },
    nudges: Object.fromEntries(
      ['polish', 'feed', 'dust', 'spin'].map((id) => [`zorb.${id}`, { on: true }]),
    ),
  })
  return t
}
/** The same, with one reminder nearly always skipped. */
async function skipping(items?: Items): Promise<TestApp> {
  const t = await home(items)
  await reminder(t, 'zorb.feed', 25, 1)
  return t
}

/** The report over the same home with another AI service: none, capped or unset. */
const withAi = (t: TestApp, ai: AiService | null) =>
  new WeeklyBrief({
    db: t.db,
    mark: new BriefMark(t.db),
    ai,
    settings: t.assistant.store,
    ownerName: () => t.profile.get().name,
    timeZone: () => t.profile.timeZone(),
    notices: t.notices,
    proposals: t.proposals,
    // The app's own report answers the buttons: a kind is registered once.
    confirms: {
      on: () => undefined,
      question: t.confirms.question.bind(t.confirms),
      buttons: t.confirms.buttons.bind(t.confirms),
    },
    memory: new ChatMemory(t.db),
    telegram: { client: t.fakeTelegram, state: () => t.telegramStore.get() },
    desktopChat: DESKTOP_CHAT,
    log: silentLogger(),
  })

const reports = (t: TestApp) =>
  t.fakeTelegram.delivered.filter(
    (m) => m.text.includes('What I noticed') || m.text.startsWith(NOTHING_LINE),
  )
const on = (t: TestApp, name: string) => t.masters.values('zorb').nudges[name]?.on
interface Keyboard {
  inline_keyboard: { text: string; callback_data?: string }[][]
}
/** Presses the button `text` under the last report. */
async function pressOn(t: TestApp, text: string, late = false) {
  const last = t.fakeTelegram.calls.findLast(
    (c) => c.method === 'sendMessage' || c.method === 'editMessage',
  )
  const keys = (last as { body: { reply_markup?: Keyboard } }).body.reply_markup
  const button = keys?.inline_keyboard.flat().find((b) => b.text === text)
  if (button?.callback_data === undefined) throw new Error(`no button ${text}`)
  const message = { message_id: 1, date: 0, chat: { id: CHAT, type: 'private' as const } }
  await t.confirms.press(CHAT, message, button.callback_data, press(), late)
}
/** The same, and the message as it was edited. */
async function tap(t: TestApp, text: string, late = false) {
  await pressOn(t, text, late)
  const edited = t.fakeTelegram.calls.findLast((c) => c.method === 'editMessage')
  if (edited?.method !== 'editMessage') throw new Error('nothing was edited')
  const body = edited.body as { text: string; reply_markup?: Keyboard }
  return {
    text: body.text,
    buttons: body.reply_markup?.inline_keyboard.flat().map((b) => b.text) ?? [],
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('the weekly report (#147)', () => {
  it('is off by default, and a time is HH:MM', async () => {
    const t = await testApp()
    expect(t.assistant.store.get().brief).toEqual({ on: false, day: 'sun', at: '18:00' })
    const bad = await t.call('PATCH', '/v1/assistant', {
      token: t.admin,
      body: { brief: { at: '25:00' } },
    })
    expect(bad.status).toBe(400)
    expect(await t.brief.tick(SUNDAY_1800)).toBe('off')
    expect(t.fakeAi.requests).toHaveLength(0)
  })

  it('goes once a week at its day and time, is skipped 2 h late, and never repeats after a restart', async () => {
    const t = await home()
    // Before its time this Sunday, last Sunday's slot is days late: taken, never sent.
    expect(await t.brief.tick(at('2030-01-06T17:59:00Z'))).toBe('late')
    expect(reports(t)).toHaveLength(0)
    expect(await t.brief.tick(SUNDAY_1800)).toBe('sent')
    expect(await t.brief.tick(at('2030-01-06T18:05:00Z'))).toBe('done')
    // A restart: a new report and mark over the same database send nothing more this week.
    const again = withAi(t, t.ai)
    for (const iso of ['2030-01-06T19:00:00Z', '2030-01-08T12:00:00Z', '2030-01-12T23:59:00Z']) {
      expect(await again.tick(at(iso))).toBe('done')
    }
    expect(reports(t)).toHaveLength(1)
    // The next Sunday found 2 h 1 min late (the PC slept): skipped, and that week stays done.
    expect(await again.tick(at('2030-01-13T20:01:00Z'))).toBe('late')
    expect(await again.tick(at('2030-01-13T20:02:00Z'))).toBe('done')
    // The Sunday after, just under 2 h late: sent.
    vi.setSystemTime(at('2030-01-20T19:59:00Z'))
    expect(await again.tick(at('2030-01-20T19:59:00Z'))).toBe('sent')
    expect(reports(t)).toHaveLength(2)
  })

  it('a switch set beside a running core (`cli coach`) counts, and its next change keeps it', async () => {
    const t = await skipping()
    const beside = await AssistantStore.open(t.db, silentLogger(), () => '2030-01-06')
    await beside.update({ brief: { on: false } }, at('2030-01-06T17:59:00Z'))
    expect(await t.brief.tick(SUNDAY_1800)).toBe('off')
    await beside.update({ brief: { on: true } }, at('2030-01-06T18:01:00Z'))
    // The running core saves something else before its next look.
    const next = await t.assistant.store.update({ name: 'Zorb' })
    expect([next.name, next.brief.on]).toEqual(['Zorb', true])
    expect(await t.brief.tick(at('2030-01-06T18:02:00Z'))).toBe('sent')
  })

  it('a week with nothing to tell is one line, with no AI call and no buttons', async () => {
    const t = await home()
    expect(await t.brief.send(SUNDAY_1800)).toMatchObject({ via: 'none', told: 0, telegram: true })
    expect(t.fakeAi.requests).toHaveLength(0)
    const [sent] = reports(t)
    expect(sent?.text).toBe(NOTHING_LINE)
    expect(sent?.reply_markup).toBeUndefined()
  })

  it('makes one AI call with no tools over what he noticed alone, charged as core:coach', async () => {
    const t = await skipping()
    expect(await t.brief.tick(SUNDAY_1800)).toBe('sent')
    expect(t.fakeAi.requests).toHaveLength(1)
    const [req] = t.fakeAi.requests
    expect(req?.model).toBe(t.assistant.store.get().model.chat)
    expect(req?.max_tokens).toBe(BRIEF_MAX_TOKENS)
    expect(req?.tools ?? []).toEqual([])
    const asked = JSON.stringify(req?.messages)
    expect(asked).toContain('went out 25 times in the last 8 weeks, and you acted on it once')
    const charged = await t.db.orm.select().from(aiUsage).where(eq(aiUsage.source, 'core:coach'))
    expect(charged).toHaveLength(1)
    const [sent] = reports(t)
    expect(sent?.chat_id).toBe(CHAT)
    expect(sent?.text).toBe(`<b>What I noticed</b>\n\n${FEED}`)
    const keys = (sent?.reply_markup as Keyboard).inline_keyboard.flat().map((b) => b.text)
    expect(keys).toEqual(['Switch it off', 'Not useful'])
    // Told: not again for four weeks, then again while it still holds.
    expect((await t.brief.send(at('2030-01-13T18:00:00Z'))).via).toBe('none')
    expect(await t.notices.tellable(at('2030-02-03T18:00:00Z'), { untold: true })).toHaveLength(1)
  })

  it('tells at most three, the rest another week, and an item that says more goes as found', async () => {
    const t = await home((ids) => [
      ...ids.map((id) => ({ id, text: 'You skip this reminder half the time, 99 times.' })),
      { id: 4711, text: 'Made up.' },
    ])
    for (const id of ['feed', 'dust', 'spin']) await reminder(t, `zorb.${id}`, 25, 1)
    await reminder(t, 'zorb.polish', 20, 18)
    expect(await t.brief.send(SUNDAY_1800)).toMatchObject({ via: 'ai', told: 3 })
    const [sent] = reports(t)
    expect(sent?.text).not.toMatch(/99|half|Made up/)
    expect(sent?.text.match(/went out 25 times/g)).toHaveLength(3)
    // The late one stayed back, and is the next report's.
    const next = await t.notices.tellable(SUNDAY_1800, { untold: true })
    expect(next.map((n) => n.kind)).toEqual(['reminder-late'])
  })

  it('a cap that refuses, or no Claude key, sends the same findings in plain sentences', async () => {
    const t = await skipping()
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
    const plain =
      'The “feed the orb” reminder (Zorb Lab) went out 25 times in the last 8 weeks, and you acted on it once.'
    const refused = await withAi(t, capped.ai).preview(SUNDAY_1800)
    expect(refused).toMatchObject({ via: 'template', reason: 'ai_cap_reached' })
    expect(refused.text).toContain(plain)
    expect(capped.fake.requests).toHaveLength(0)
    // No Claude key: the client says so before any call.
    class NoKey extends FakeAiClient {
      override countTokens(): Promise<number> {
        return Promise.reject(new ActionError('ai_not_configured', 'No key yet.', 503))
      }
    }
    const log = silentLogger()
    const budget = new Budget({ ledger: new MemoryLedger(), log, timeZone: () => 'UTC' })
    const unset = withAi(t, new AiService({ client: new NoKey(), budget, log }))
    expect(await unset.send(SUNDAY_1800)).toMatchObject({
      via: 'template',
      reason: 'ai_not_configured',
      telegram: true,
    })
    expect(reports(t)[0]?.text).toBe(`<b>What I noticed</b>\n\n${plain}`)
  })

  it("is in the desktop chat's thread after a restart, and an answer there has it as context", async () => {
    const t = await skipping()
    expect(await t.brief.tick(SUNDAY_1800)).toBe('sent')
    // Read back from the database, as after a restart: Silas's words only, never the marker.
    const said = `**What I noticed**\n\n${FEED}`
    const chat = await t.call('GET', '/v1/commands/chat', { token: t.admin })
    const { turns } = (await chat.json()) as { turns: { who: string; text: string }[] }
    expect(turns.map((e) => [e.who, e.text])).toEqual([['silas', said]])
    const read = async () =>
      (await (await t.call('GET', '/v1/commands/brief', { token: t.admin })).json()) as {
        unread: boolean
        text: string | null
      }
    expect(await read()).toMatchObject({ unread: true, text: said })
    const scene = async () =>
      (
        (await (await t.call('GET', '/v1/layout/scene', { token: t.admin })).json()) as {
          brief: { unread: boolean }
        }
      ).brief
    expect(await scene()).toEqual({ unread: true })
    // The owner answers in the desktop chat: the turn carries the report before the new words.
    const before = t.fakeAi.requests.length
    await t.assistant.ask('desktop', DESKTOP_CHAT, 'Switch it off then', press(), { plan: true })
    const turn = t.fakeAi.requests.slice(before).map((r) => JSON.stringify(r.messages))
    expect(turn.some((m) => m.includes(FEED) && m.includes(BRIEF_ASK))).toBe(true)
    // Opening the chat marks it read, for the row and the strip.
    expect((await t.call('POST', '/v1/commands/brief/read', { token: t.admin })).status).toBe(200)
    expect(await read()).toMatchObject({ unread: false })
    expect(await scene()).toEqual({ unread: false })
  })
})

describe('the buttons under it (#305)', () => {
  it('a fix waits for the press, then changes that one thing and keeps the other buttons', async () => {
    const t = await home((ids) => ids.map((id) => ({ id, text: 'Worth a look.' })))
    await reminder(t, 'zorb.feed', 25, 1)
    await reminder(t, 'zorb.polish', 20, 18)
    await t.brief.send(SUNDAY_1800)
    // Nothing changed yet, both wait in the inbox, and no message of their own went out.
    expect((await t.proposals.pending()).map((p) => p.kind).sort()).toEqual(['goal', 'reminder'])
    expect(t.fakeTelegram.delivered).toHaveLength(1)
    expect([on(t, 'zorb.feed'), t.masters.values('zorb').wants.polishBy]).toEqual([true, '10:00'])
    const first = await tap(t, '1 · Switch it off')
    expect(first.text).toContain('✅ Switched off.')
    expect(first.buttons).toEqual(['2 · Move it to 14:30', '2 · Not useful'])
    expect([on(t, 'zorb.feed'), on(t, 'zorb.dust')]).toEqual([false, true])
    // Pressed while core was away: it still counts.
    const second = await tap(t, '2 · Move it to 14:30', true)
    expect(second.text).toContain('✅ Moved to 14:30.')
    expect(second.buttons).toEqual([])
    expect(t.masters.values('zorb').wants.polishBy).toBe('14:30')
    expect(await t.proposals.pending()).toEqual([])
  })

  it('makes the change its button names, even when the usual time has moved since', async () => {
    const t = await home()
    await reminder(t, 'zorb.polish', 20, 18)
    await t.brief.send(SUNDAY_1800)
    // Acted on an hour later since: the notice now says 15:30, and its first proposal has run out.
    await t.db.orm.update(nudgeOutcomes).set({ seconds: 330 * 60 })
    vi.setSystemTime(at('2030-01-15T18:00:00Z'))
    await t.notices.run(new Date())
    const [now] = await t.notices.tellable(new Date())
    expect(now?.fix).toMatchObject({ kind: 'goal', to: '15:30' })
    expect((await tap(t, 'Move it to 14:30')).text).toContain('✅ Moved to 14:30.')
    expect(t.masters.values('zorb').wants.polishBy).toBe('14:30')
  })

  it('says so when the inbox made the change first', async () => {
    const t = await skipping()
    await t.brief.send(SUNDAY_1800)
    const [waiting] = await t.proposals.pending()
    await t.proposals.approve(waiting?.id ?? 0, 'hub')
    expect((await tap(t, 'Switch it off')).text).toContain('Already done.')
    expect(on(t, 'zorb.feed')).toBe(false)
  })

  it('an expired press gets a line of its own, and the report stays', async () => {
    const t = await skipping()
    await t.brief.send(SUNDAY_1800)
    vi.setSystemTime(at('2030-02-05T18:00:00Z'))
    await pressOn(t, 'Switch it off')
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'editMessage')).toEqual([])
    expect(t.fakeTelegram.delivered.at(-1)?.text).toBe('That has expired.')
    expect(on(t, 'zorb.feed')).toBe(true)
  })

  it('a goal the owner changed meanwhile stays as they set it', async () => {
    const t = await home()
    await reminder(t, 'zorb.polish', 20, 18)
    await t.brief.send(SUNDAY_1800)
    await t.masters.update(zorb, { wants: { polishBy: '09:00' } })
    expect((await tap(t, 'Move it to 14:30')).text).toContain('Not changed: ')
    expect(t.masters.values('zorb').wants.polishBy).toBe('09:00')
  })

  it('Not useful changes nothing, declines the fix and keeps it out of every later report', async () => {
    const t = await skipping()
    await t.brief.send(SUNDAY_1800)
    expect((await tap(t, 'Not useful')).buttons).toEqual([])
    expect([on(t, 'zorb.feed'), await t.proposals.pending()]).toEqual([true, []])
    expect(await t.notices.tellable(at('2030-06-01T18:00:00Z'))).toEqual([])
  })
})

describe('what an item may say', () => {
  const notice = {
    text: 'On mornings after more glow than usual, your hum averaged 64%, against 51% on the others.',
    evidence: '119 days compared: 60 with more, 59 without.',
    fix: null,
  } as NoticeView

  it('passes the notice’s own numbers and refuses new ones, sums and causes', () => {
    expect(faithful('After more glow your hum runs 64 percent, against 51%.', notice)).toBe(true)
    const once = { ...notice, text: 'It went out 25 times, and you acted on it once.' }
    expect(faithful('You acted on 1 of 25.', once)).toBe(true)
    expect(faithful('You acted on 2 of 25.', once)).toBe(false)
    // Advice and offers are core's: refused unless the notice has one.
    const tip = { ...notice, text: `${notice.text} Worth a try: a few days with more glow.` }
    const say = 'Your hum runs 64% after more glow. Try a few days with more glow.'
    expect([faithful(say, tip), faithful(say, notice)]).toEqual([true, false])
    expect(faithful('Your hum runs 64% after more glow. Want me to log it?', tip)).toBe(false)
    for (const text of [
      'Your hum is 13 points higher after glow.',
      'Your hum is nearly twice as high after glow.',
      'More glow leads to more hum.',
      '',
      'Glow. '.repeat(100),
    ]) {
      expect(faithful(text, notice), text.slice(0, 40)).toBe(false)
    }
  })
})
