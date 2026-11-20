// Weight's weigh-in by message (#680) through core's Telegram door and nudge engine, on a fake
// clock: "weight 123.4" from the owner's chat ends an open weigh-in nudge with no AI; the same
// text from another chat saves nothing. Synthetic chats, weights and an invented day only.
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { weightPlugin } from '../../../plugins/weight/server/index.ts'
import { nudges } from '../src/db/schema/core.ts'
import type { TgUpdate } from '../src/telegram/client.ts'
import { examplePlugin, testApp, type TestApp } from './helpers.ts'

const CHAT = 1001
const OTHER = 2002
const DAY = '2030-01-02'
let clock = new Date(`${DAY}T07:00:00.000Z`)

let running: TestApp[] = []
afterEach(async () => {
  for (const t of running) await t.telegram.stop()
  running = []
  clock = new Date(`${DAY}T07:00:00.000Z`)
})

let next = 8000
async function send(t: TestApp, chat: number, words: string): Promise<void> {
  const before = t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length
  const u: TgUpdate = {
    update_id: next++,
    message: {
      message_id: next,
      chat: { id: chat, type: 'private' },
      text: words,
      date: Math.floor(clock.getTime() / 1000),
    },
  }
  t.fakeTelegram.push(u)
  await vi.waitFor(() => {
    expect(t.fakeTelegram.calls.filter((c) => c.method === 'getUpdates').length).toBeGreaterThan(
      before,
    )
  })
  await t.telegram.idle()
}

describe('a weigh-in by message', () => {
  it('ends the open weigh-in nudge with acted, and another chat saves nothing', async () => {
    const weight = weightPlugin()
    const t = await testApp({ plugins: [examplePlugin, weight], nudges: true, now: () => clock })
    await t.masters.update(weight, {
      wants: { weighInBy: '07:30' },
      nudges: { 'weight.weighIn': { on: true } },
    })
    await t.telegramStore.update({ mode: 'on', chatId: CHAT })
    await t.telegram.start()
    running.push(t)
    await vi.waitFor(() => {
      expect(t.telegram.caughtUp()).toBe(true)
    })
    const row = async () =>
      (await t.db.orm.select().from(nudges).where(eq(nudges.name, 'weight.weighIn')))[0]
    const today = async () =>
      ((await t.host.call('weight.dashboard', {})) as { ok: true; output: { todayEntry: unknown } })
        .output.todayEntry

    clock = new Date(`${DAY}T07:30:00.000Z`)
    await t.nudges?.tick()
    expect(await row()).toMatchObject({ day: DAY, state: 'open' })

    clock = new Date(`${DAY}T07:41:00.000Z`)
    await send(t, OTHER, 'weight 123.4')
    expect(await today()).toBeNull()
    expect(await row()).toMatchObject({ state: 'open' })

    await send(t, CHAT, 'weight 123.4')
    expect(t.fakeTelegram.delivered.at(-1)?.text).toContain('Saved 123.4')
    expect(await today()).toMatchObject({ weight: 123.4 })
    await vi.waitFor(async () => {
      expect(await row()).toMatchObject({ state: 'ended', outcome: 'acted', endedBy: 'event' })
    })
    expect(t.fakeAi.requests).toEqual([])
  })
})
