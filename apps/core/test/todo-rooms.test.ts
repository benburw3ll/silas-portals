// To-do's cue for a room left alone (#1097, ADR-0055 point 8) on core's nudge engine with a fake
// clock: it ships off, so the daily job starts nothing until the owner turns it on; then it sends
// one message naming the room, from To-do's own table. A made-up house only.
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import todoPlugin from '../../../plugins/todo/server/index.ts'
import { nudges } from '../src/db/schema/core.ts'
import { testApp } from './helpers.ts'

const SET_UP = '2030-01-02'
let clock = new Date(`${SET_UP}T09:00:00.000Z`)

describe("To-do's quiet-room cue", () => {
  it('ships off, and once the owner turns it on names the quiet room in one message', async () => {
    const t = await testApp({ plugins: [todoPlugin], nudges: true, now: () => clock })
    await t.telegramStore.update({ mode: 'on', chatId: 7 })
    const set = await t.host.call('todo.setRooms', { rooms: ['Example Room'] })
    expect(set.ok).toBe(true)
    const cue = async (day: string) => {
      clock = new Date(`${day}T10:00:00.000Z`)
      expect(t.scheduler.runNow('todo.quietRooms')).toBe('started')
      await t.scheduler.idle()
      await t.nudges?.tick()
    }
    const runs = async () =>
      await t.db.orm.select().from(nudges).where(eq(nudges.name, 'todo.quietRoom'))

    // Fifteen days with nothing done: quiet, but the nudge is off as it ships.
    await cue('2030-01-17')
    expect(await runs()).toEqual([])
    expect(t.fakeTelegram.delivered).toEqual([])

    await t.masters.update(todoPlugin, { nudges: { 'todo.quietRoom': { on: true } } })
    await cue('2030-01-18')
    expect(await runs()).toHaveLength(1)
    expect(t.fakeTelegram.delivered.map((m) => m.text)).toEqual([
      '<b>Example Room</b> has had nothing done in 16 days.',
    ])
  })
})
