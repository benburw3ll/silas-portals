// Rooms (ADR-0055 point 8, #1097) on a fake clock, for a made-up house: set up once and kept,
// a task given a room and moved between rooms, a name that is not a room refused, a room with
// nothing done for the set number of days quiet in the board and in Silas's tool, and the cue
// that ships off: one room a day at most, each once per quiet spell. Synthetic data only.
import type { ActionContract, NudgeStartAnswer, PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  add,
  addMany,
  board,
  done,
  renameRoom,
  rooms,
  setRooms,
  setSettings,
  shrink,
  update,
} from '../contract.ts'
import { manifest } from '../manifest.ts'
import plugin from '../server/index.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))
vi.mock('../server/insights.ts', () => ({
  latestInsights: vi.fn(() => Promise.resolve(null)),
  askForInsights: vi.fn(),
  shrinkSteps: vi.fn(() => Promise.resolve([{ title: 'Example step', minutes: 5 }])),
}))

// 2026-03-02 is a Monday; the fake owner's zone is UTC.
const MONDAY = Date.parse('2026-03-02T09:00:00.000Z')
const DAY_MS = 86_400_000
let db: PluginDb
/** Core's nudge engine as the fake answers it: off as every nudge ships, one run per key a day. */
let engine: { on: boolean; runs: { key: string; day: string }[] }
let logged: string[]

/** A context `n` days (and `min` minutes) after Monday morning, on the same database. */
function on(n: number, min = 0) {
  const now = new Date(MONDAY + n * DAY_MS + min * 60_000)
  const sink = (obj: object, msg?: string) => logged.push(JSON.stringify([obj, msg]))
  return fakeContext({
    now,
    db,
    log: { debug: sink, info: sink, warn: sink, error: sink },
    nudges: (_nudge, key): NudgeStartAnswer => {
      if (!engine.on) return { started: false, reason: 'off' }
      const day = now.toISOString().slice(0, 10)
      if (engine.runs.some((r) => r.key === key && r.day === day)) {
        return { started: false, reason: 'ended' }
      }
      engine.runs.push({ key, day })
      return { started: true }
    },
  })
}

/** Runs an action as core would: its input parsed by the contract first. */
async function run<I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: ReturnType<typeof on>['ctx'],
): Promise<z.output<O>> {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const cueJob = () => {
  const job = plugin.jobs.find((j) => j.name === 'todo.quietRooms')
  if (job === undefined) throw new Error('no job')
  return job
}

beforeEach(() => {
  db = testDb(plugin.migrations)
  engine = { on: false, runs: [] }
  logged = []
})

describe('rooms', () => {
  it('keeps the rooms of a made-up house, gives a task a room, moves it, and refuses a name that is not one', async () => {
    const { ctx } = on(0)
    const set = await run(
      setRooms,
      { rooms: ['Example Room', 'Example Hall', ' example  ROOM'] },
      ctx,
    )
    expect(set.rooms.map((r) => [r.name, r.sort, r.open, r.quiet])).toEqual([
      ['Example Room', 0, 0, false],
      ['Example Hall', 1, 0, false],
    ])
    const [room, hall] = set.rooms
    if (room === undefined || hall === undefined) throw new Error('no rooms')

    // By name, case and spacing ignored, or by id; moved between rooms; out of its room.
    const task = await run(add, { title: 'Example task', room: 'example room' }, ctx)
    expect(task.roomId).toBe(room.id)
    expect((await run(update, { id: task.id, room: hall.id }, ctx)).roomId).toBe(hall.id)
    expect((await run(update, { id: task.id, room: 'Example Room' }, ctx)).roomId).toBe(room.id)
    const many = await run(
      addMany,
      { tasks: [{ title: 'Example task 2' }, { title: 'Example task 3' }], room: 'Example Hall' },
      ctx,
    )
    expect(many.added.map((t) => t.roomId)).toEqual([hall.id, hall.id])

    // A name that is not a room is refused, never made, and nothing is added.
    await expect(
      run(add, { title: 'Example task 4', room: 'Example Attic' }, ctx),
    ).rejects.toMatchObject({ code: 'unknown_room' })
    await expect(run(update, { id: task.id, room: 'Example Attic' }, ctx)).rejects.toMatchObject({
      code: 'unknown_room',
    })
    await expect(run(rooms, { room: 'Example Attic' }, ctx)).rejects.toMatchObject({
      code: 'unknown_room',
    })

    // Kept in the home: a restarted core (a new context on the same database) reads them back.
    const later = on(1).ctx
    const b = await run(board, {}, later)
    expect(b.rooms.map((r) => [r.name, r.open])).toEqual([
      ['Example Room', 1],
      ['Example Hall', 2],
    ])
    expect(b.tasks.filter((t) => t.title.startsWith('Example task 4'))).toEqual([])

    // A chore's next one and Shrink's steps keep the room.
    const chore = await run(add, { title: 'Example chore', room: room.id, repeatDays: 7 }, later)
    expect((await run(done, { id: chore.id }, later)).repeat?.roomId).toBe(room.id)
    const steps = await run(shrink, { id: task.id }, later)
    expect(steps.steps.map((s) => s.roomId)).toEqual([room.id])

    // Renamed, it keeps its id and tasks; left out of the list, it goes and its tasks stay, in
    // no room; a new name is added.
    expect(
      await run(renameRoom, { room: 'Example Hall', name: 'Example Landing' }, later),
    ).toMatchObject({
      id: hall.id,
      name: 'Example Landing',
      open: 2,
    })
    const reset = await run(setRooms, { rooms: ['Example Landing', 'Example Study'] }, later)
    expect(reset.rooms.map((r) => r.name)).toEqual(['Example Landing', 'Example Study'])
    expect(reset.rooms[0]?.id).toBe(hall.id)
    const after = await run(board, {}, later)
    expect(after.tasks.find((t) => t.title === 'Example step')?.roomId).toBeNull()
    expect(after.tasks.filter((t) => t.roomId === hall.id)).toHaveLength(2)
    // Logs hold ids and counts, never a room's name.
    expect(logged.join('\n')).not.toMatch(/example/i)
  })

  it('says a room with nothing done for the set number of days is quiet, in the board and in the tool; a busy one is not', async () => {
    const monday = on(0).ctx
    await run(setRooms, { rooms: ['Example Room', 'Example Hall'] }, monday)
    await run(add, { title: 'Example task', room: 'Example Hall' }, monday)
    const busy = await run(add, { title: 'Example task 2', room: 'Example Room' }, monday)
    // Done on day 13, in Example Room only.
    await run(done, { id: busy.id }, on(13).ctx)

    const day14 = on(14).ctx
    const b = await run(board, {}, day14)
    expect(b.rooms.map((r) => [r.name, r.quietDays, r.quiet, r.doneLately, r.lastDoneDay])).toEqual(
      [
        ['Example Room', 1, false, 1, '2026-03-15'],
        ['Example Hall', 14, true, 0, null],
      ],
    )
    // Silas's tool says the same, with the open tasks, and answers one room when asked.
    const tool = await run(rooms, {}, day14)
    expect(tool).toMatchObject({ today: '2026-03-16', quietAfterDays: 14 })
    expect(tool.rooms.map((r) => [r.name, r.quiet, r.tasks.map((t) => t.title)])).toEqual([
      ['Example Room', false, []],
      ['Example Hall', true, ['Example task']],
    ])
    const one = await run(rooms, { room: 'example hall' }, day14)
    expect(one.rooms.map((r) => r.name)).toEqual(['Example Hall'])

    // The owner's number: quiet after 20 days, so not yet.
    await run(setSettings, { roomQuietDays: 20 }, day14)
    expect((await run(rooms, {}, day14)).rooms.map((r) => r.quiet)).toEqual([false, false])
  })

  it('cues a quiet room only once the owner turns the nudge on: one room a day, each once per quiet spell', async () => {
    const monday = on(0).ctx
    await run(setRooms, { rooms: ['Example Room', 'Example Hall'] }, monday)
    const job = cueJob()

    // The nudge ships off (as every nudge): core answers off, nothing is marked, so the room is
    // still named once the owner turns it on.
    const nudge = manifest.master?.nudges?.find((n) => n.name === 'todo.quietRoom')
    expect(nudge).toMatchObject({
      ladder: [{ kind: 'message', afterMinutes: 0 }],
      resolveOn: { topic: 'todo.taskDone', key: 'roomId' },
    })
    expect(manifest.master?.learns?.outcomes).toContain('todo.quietRoom')
    const off = on(14)
    await job.run(off.job)
    expect(off.nudgesStarted.map((n) => n.answer)).toEqual([{ started: false, reason: 'off' }])
    expect(engine.runs).toEqual([])

    // On: the quietest room first (both 15 days; the owner's order breaks the tie), one a day.
    engine.on = true
    const first = on(15)
    await job.run(first.job)
    await job.run(on(15, 60).job)
    expect(engine.runs.map((r) => r.day)).toEqual(['2026-03-17'])
    const [room, hall] = (await run(board, {}, first.ctx)).rooms
    if (room === undefined || hall === undefined) throw new Error('no rooms')
    expect(engine.runs[0]?.key).toBe(room.id)
    const text = await plugin.knows?.nudgeText?.(
      { nudge: 'todo.quietRoom', key: room.id, day: '2026-03-17' },
      first.ctx,
    )
    expect(text).toBe('**Example Room** has had nothing done in 15 days.')

    // The next day the other room; the day after, nothing: each once per quiet spell.
    await job.run(on(16).job)
    await job.run(on(17).job)
    expect(engine.runs.map((r) => r.key)).toEqual([room.id, hall.id])

    // A task done in the room ends its cue (the event carries the room) and frees it: quiet
    // again 14 days later, it is named again.
    const task = await run(add, { title: 'Example task', room: room.id }, on(18).ctx)
    const doneIt = on(18, 5)
    await run(done, { id: task.id }, doneIt.ctx)
    expect(doneIt.emitted.find((e) => e.topic === 'todo.taskDone')?.payload).toMatchObject({
      taskId: task.id,
      roomId: room.id,
    })
    expect(
      await plugin.knows?.nudgeText?.(
        { nudge: 'todo.quietRoom', key: room.id, day: '2026-03-20' },
        on(18, 10).ctx,
      ),
    ).toBe('')
    await job.run(on(31).job)
    expect(engine.runs).toHaveLength(2)
    await job.run(on(32).job)
    expect(engine.runs.map((r) => [r.key, r.day])).toEqual([
      [room.id, '2026-03-17'],
      [hall.id, '2026-03-18'],
      [room.id, '2026-04-03'],
    ])
    expect(logged.join('\n')).not.toMatch(/example/i)
  })
})
