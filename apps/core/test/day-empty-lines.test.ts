// /day on an empty home (#1452): every shipped portal with a master, nothing in it. A portal whose
// daily line only says it had nothing ("No camera events.", "Nothing logged yet.") is counted in
// the last line, never listed; one with something to say still is. Synthetic data only.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { events, state } from '../../../plugins/ring/server/schema.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { TelegramDispatch } from '../src/telegram/dispatch.ts'
import { silentLogger, testApp } from './helpers.ts'

// A Wednesday, in the test's UTC.
const NOW = new Date('2030-03-06T10:00:00Z')

afterEach(() => {
  vi.useRealTimers()
})

describe('/day on an empty home (#1452)', () => {
  it('counts the portals that had nothing and lists only the ones with something to say', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const app = await testApp({ plugins: PLUGINS.filter((p) => p.manifest.master !== undefined) })
    // Ring was read this morning and found nothing: its line for today and yesterday says
    // "No camera events.".
    await app.db.plugins.insert(state).values({
      id: 1,
      connection: 'ok',
      since: null,
      message: null,
      readAt: '2030-03-06T09:30:00.000Z',
    })
    const dispatch = new TelegramDispatch({
      client: app.fakeTelegram,
      assistant: app.assistant,
      log: silentLogger(),
      daily: app.daily,
    })
    const day = async (words: string) => {
      await dispatch.message(4242, `/day ${words}`.trim(), AbortSignal.timeout(10_000))
      return app.fakeTelegram.sent.at(-1)?.text
    }
    const owners = app.daily.lineOwners().length
    expect(app.daily.lineOwners()).toEqual(expect.arrayContaining(['ring', 'quit-that']))
    const nothing = (n: number) => `${String(n)} portals had nothing.`

    expect(await day('')).toBe(`<b>Today, Wed 2030-03-06</b>, so far\n${nothing(owners)}`)
    expect(await day('yesterday')).toBe(`<b>Tue 2030-03-05</b>\n${nothing(owners)}`)

    // A camera event and a habit: both are listed, and the count drops by two.
    await app.db.plugins.insert(events).values({
      id: 'ding-1',
      cameraId: 'camera-a',
      kind: 'motion',
      detection: null,
      at: '2030-03-06T09:00:00.000Z',
      recording: null,
      source: 'core',
    })
    const added = await app.host.call('quit-that.addHabit', { name: 'Habit A' })
    expect(added.ok).toBe(true)
    // Today's lines are kept for five minutes.
    vi.setSystemTime(new Date(NOW.getTime() + 6 * 60_000))
    const text = await day('')
    expect(text).toContain('• <b>Ring</b>: 1 camera event.')
    expect(text).toMatch(/• <b>Quit That<\/b>: Habit A: /)
    expect(text).toContain(nothing(owners - 2))
  })
})
