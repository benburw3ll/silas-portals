import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  add,
  addMany,
  AREA_COLORS,
  Board,
  board,
  closeDay,
  done,
  History,
  history,
  forget,
  MAX_AREAS,
  next,
  pause,
  remember,
  remove,
  removeArea,
  renameRoom,
  reopen,
  resume,
  Session,
  setArea,
  setRooms,
  settle as settleCarried,
  shopAdd,
  shopBought,
  shopRemove,
  shrink,
  shrinkDraft,
  start,
  stop,
  Task,
  update,
} from '../contract.ts'
import { NOW_VIEW } from '../glance.ts'
import { shrinkSteps } from '../server/insights.ts'
import plugin from '../server/index.ts'

// Builder 2's AI modules are mocked: these tests are the engine's.
vi.mock('../server/insights.ts', () => ({
  latestInsights: vi.fn(() => Promise.resolve(null)),
  askForInsights: vi.fn(),
  shrinkSteps: vi.fn(() =>
    Promise.resolve([
      { title: 'clear one corner', minutes: 5 },
      { title: 'sort the papers there', minutes: 10 },
    ]),
  ),
}))
vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

const T0 = Date.parse('2026-03-02T09:00:00.000Z')
let db: PluginDb
/** A context `min` minutes after T0, on the same database: a later moment, or a restarted core. */
const at = (min: number) => fakeContext({ now: new Date(T0 + min * 60_000), db })

const action = (contract: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error('no such action')
  return found
}
const alert = (name: string) => {
  const found = plugin.alerts.find((a) => a.name === name)
  if (found === undefined) throw new Error('no such alert')
  return found
}
const tick = plugin.jobs.find((j) => j.name === 'todo.tick')
/** Lets the alert calls a button press deferred run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('To-do on the server', () => {
  it('is ready on an empty home, with an empty board and no daily line (#206)', async () => {
    const { ctx } = at(0)
    expect(await plugin.status?.(ctx)).toEqual({ state: 'ready' })
    const b = Board.parse(await action(board).run({}, ctx))
    expect(b).toMatchObject({ tasks: [], next: [], running: null })
    expect(await plugin.knows?.dailyLine(ctx.dayOf(), ctx)).toBeNull()
  })

  it('says a held line, note, area, room or carried task by its name, never its id (#1117)', async () => {
    const { ctx } = at(0)
    const run = async (contract: unknown, input: object) =>
      (await action(contract).run(input, ctx)) as Record<string, unknown>
    const line = async (contract: unknown, input: object) =>
      await action(contract).describe?.(input, ctx)
    const task = (await run(add, { title: 'Task A' })) as { id: string }
    const [milk] = (await run(shopAdd, { items: [{ name: 'Item A' }] })).added as { id: string }[]
    const note = (await run(remember, { text: 'Works best before noon' })) as { id: string }
    await run(setArea, { area: 'Area A' })
    await run(setRooms, { rooms: ['Room A'] })

    expect(await line(settleCarried, { choice: 'keep' })).toBe('Keep every carried task on today')
    expect(await line(settleCarried, { choice: 'backlog', ids: [task.id] })).toBe(
      'Put Task A in the Backlog',
    )
    expect(await line(shopBought, { id: milk?.id, bought: true })).toBe('Tick Item A bought')
    expect(await line(shopBought, { name: 'Item A', bought: false })).toBe(
      'Put Item A back on the shopping list',
    )
    expect(await line(shopRemove, { id: milk?.id })).toBe('Take Item A off the shopping list')
    expect(await line(forget, { id: note.id })).toBe('Delete the note "Works best before noon"')
    expect(await line(removeArea, { area: 'area a' })).toBe('Delete the Area A area')
    expect(await line(renameRoom, { room: 'room a', name: 'Room B' })).toBe(
      'Rename Room A to Room B',
    )
    expect(await line(setArea, { area: 'Area A', color: 'sage', minutes: 25 })).toBe(
      'Change the Area A area: colour sage; 25 minute blocks',
    )
    expect(await line(setArea, { area: 'Area B' })).toBe('New area Area B')
    // A gone id has no line: the id is all there is to show.
    expect(await line(forget, { id: 'gone' })).toBeNull()
  })

  it('refuses a title of only spaces or invisible characters, and keeps a joiner in an emoji (#1207)', async () => {
    const { ctx } = at(0)
    for (const title of ['   ', '\u200B', '\u200C\u200D', ' \u2060 ', '\uFEFF\u200B']) {
      await expect(action(add).run({ title }, ctx)).rejects.toMatchObject({
        code: 'blank_title',
        message: 'A task needs a few words.',
      })
    }
    // A family emoji is three faces held together by zero-width joiners: the title keeps them.
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}'
    const task = Task.parse(await action(add).run({ title: `call ${family}` }, ctx))
    expect(task.title).toBe(`call ${family}`)
    expect(Board.parse(await action(board).run({}, ctx)).tasks).toHaveLength(1)
  })

  it('makes an area for a new name with the first free colour, and emits ids only', async () => {
    const { ctx, emitted } = at(0)
    const one = Task.parse(await action(add).run({ title: 'sort the mail', area: 'Home' }, ctx))
    await action(add).run({ title: 'water the plants', area: 'home' }, ctx)
    await action(add).run({ title: 'file the receipts', area: 'Admin' }, ctx)
    const b = Board.parse(await action(board).run({}, ctx))
    expect(b.areas.map((a) => [a.name, a.color, a.open])).toEqual([
      ['Home', AREA_COLORS[0], 2],
      ['Admin', AREA_COLORS[1], 1],
    ])
    expect(emitted.find((e) => e.topic === 'todo.added')?.payload).toEqual({
      taskId: one.id,
      areaId: one.areaId,
      at: new Date(T0).toISOString(),
    })
  })

  it('emits todo.updated when Silas keeps or deletes a note, so the full page reads its notes again', async () => {
    const kept = at(0)
    const note = (await action(remember).run({ text: 'Works best before noon' }, kept.ctx)) as {
      id: string
    }
    expect(kept.emitted.map((e) => e.topic)).toEqual(['todo.updated'])
    const gone = at(1)
    await action(forget).run({ id: note.id }, gone.ctx)
    expect(gone.emitted.map((e) => e.topic)).toEqual(['todo.updated'])
  })

  it("adds no second row for an open task's title, and answers that it is already on the list (#1095)", async () => {
    const logged: string[] = []
    const sink = (obj: object, msg?: string) => logged.push(JSON.stringify([obj, msg]))
    const { ctx } = fakeContext({
      now: new Date(T0),
      db,
      log: { debug: sink, info: sink, warn: sink, error: sink },
    })
    const first = Task.parse(await action(add).run({ title: 'Example task', area: 'Home' }, ctx))
    // Any case or spacing: the open task comes back, marked, and nothing about it changes.
    const again = await action(add).run(
      { title: '  example   TASK ', area: 'Garden', day: null },
      ctx,
    )
    expect(again).toMatchObject({
      id: first.id,
      already: true,
      areaId: first.areaId,
      day: first.day,
    })
    const many = (await action(addMany).run(
      {
        tasks: [
          { title: 'Example Task' },
          { title: 'Example task 2' },
          { title: 'example task 2' },
        ],
      },
      ctx,
    )) as { added: Task[]; already: Task[] }
    expect(many.added.map((t) => t.title)).toEqual(['Example task 2'])
    expect(many.already.map((t) => t.id)).toEqual([first.id])
    const b = Board.parse(await action(board).run({}, ctx))
    expect(b.tasks.map((t) => t.title)).toEqual(['Example task', 'Example task 2'])
    // The copy's category was never made.
    expect(b.areas.map((a) => a.name)).toEqual(['Home', 'Other'])
    // Done, the title is free again.
    await action(done).run({ id: first.id }, ctx)
    expect(await action(add).run({ title: 'Example task' }, ctx)).toMatchObject({ already: false })
    // Logs hold ids and counts, never a title.
    expect(logged.some((l) => l.includes('already on the list'))).toBe(true)
    expect(logged.join('\n')).not.toMatch(/example/i)
  })

  it('writes nothing for a day gone by: no category, no "Other", and no "already" answer (#1094)', async () => {
    const { ctx } = at(0)
    const yesterday = '2026-03-01'
    await expect(
      action(add).run({ title: 'Example task', area: 'Example Area', day: yesterday }, ctx),
    ).rejects.toMatchObject({ code: 'bad_day' })
    await expect(
      action(add).run({ title: 'Example task', day: yesterday }, ctx),
    ).rejects.toMatchObject({ code: 'bad_day' })
    expect(Board.parse(await action(board).run({}, ctx)).areas).toEqual([])
    // A title already open is refused too, not answered as already on the list.
    const task = Task.parse(await action(add).run({ title: 'Example task', area: 'Home' }, ctx))
    await expect(
      action(add).run({ title: 'example task', day: yesterday }, ctx),
    ).rejects.toMatchObject({ code: 'bad_day' })
    // A change with a day gone by leaves no new category behind, and the task as it was.
    await expect(
      action(update).run({ id: task.id, area: 'Example Area', day: yesterday }, ctx),
    ).rejects.toMatchObject({ code: 'bad_day' })
    const b = Board.parse(await action(board).run({}, ctx))
    expect(b.areas.map((a) => a.name)).toEqual(['Home'])
    expect(b.tasks).toMatchObject([{ id: task.id, areaId: task.areaId, day: task.day }])
  })

  it('leaves no new category behind when todo.addMany is refused (#1113)', async () => {
    const { ctx } = at(0)
    const names = async () => Board.parse(await action(board).run({}, ctx)).areas.map((a) => a.name)
    // A later task names an area by an id that is gone: refused before the first one's new
    // category, or "Other", is made.
    await expect(
      action(addMany).run(
        {
          tasks: [
            { title: 'Example task' },
            { title: 'Example task 2', area: 'Example Area' },
            { title: 'Example task 3', area: '01900000-0000-7000-8000-00000000abcd' },
          ],
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'unknown_area' })
    expect(Board.parse(await action(board).run({}, ctx))).toMatchObject({ areas: [], tasks: [] })
    // More new categories than there is room for: none of them is made.
    for (let i = 1; i < MAX_AREAS; i++) {
      await action(add).run({ title: `Example task ${String(i)}`, area: `Area ${String(i)}` }, ctx)
    }
    await expect(
      action(addMany).run(
        {
          tasks: [
            { title: 'Example new 1', area: 'Example Area' },
            { title: 'Example new 2', area: 'Second Area' },
          ],
        },
        ctx,
      ),
    ).rejects.toMatchObject({ code: 'too_many_areas' })
    expect(await names()).toHaveLength(MAX_AREAS - 1)
    // One new category beside a known one fits: both added, the new category made.
    const ok = (await action(addMany).run(
      {
        tasks: [
          { title: 'Example new 1', area: 'Example Area' },
          { title: 'Example new 2', area: 'area 1' },
        ],
      },
      ctx,
    )) as { added: Task[] }
    expect(ok.added).toHaveLength(2)
    expect(await names()).toHaveLength(MAX_AREAS)
  })

  it('makes no second open copy when a task is put back or renamed (#1095)', async () => {
    const { ctx } = at(0)
    const first = Task.parse(await action(add).run({ title: 'Example task', area: 'Home' }, ctx))
    await action(remove).run({ id: first.id }, ctx)
    const later = at(1).ctx
    const again = Task.parse(await action(add).run({ title: 'Example task' }, later))
    // Putting the dropped one back would make two: refused, and it stays dropped.
    await expect(action(reopen).run({ id: first.id }, later)).rejects.toMatchObject({
      code: 'already_open',
      message: 'A task with that title is already on the list.',
    })
    const dropped = History.parse(await action(history).run({ limit: 5, status: 'dropped' }, later))
    expect(dropped.tasks).toMatchObject([{ id: first.id, status: 'dropped' }])
    // Renaming another to that title is refused; a case change of its own title is not.
    const other = Task.parse(await action(add).run({ title: 'Example task 2' }, later))
    await expect(
      action(update).run({ id: other.id, title: ' example  TASK ' }, later),
    ).rejects.toMatchObject({ code: 'already_open' })
    const renamed = Task.parse(
      await action(update).run({ id: again.id, title: 'EXAMPLE task' }, later),
    )
    expect(renamed.title).toBe('EXAMPLE task')
    const b = Board.parse(await action(board).run({}, later))
    expect(b.tasks.map((t) => t.title).sort()).toEqual(['EXAMPLE task', 'Example task 2'])
    // A repeat chore put back takes its own next copy off, and is not refused by it.
    const chore = Task.parse(
      await action(add).run({ title: 'Example chore', repeatDays: 7 }, later),
    )
    await action(done).run({ id: chore.id }, at(2).ctx)
    expect(Task.parse(await action(reopen).run({ id: chore.id }, at(3).ctx)).status).toBe('open')
    const chores = Board.parse(await action(board).run({}, at(3).ctx)).tasks
    expect(chores.filter((t) => t.title === 'Example chore')).toMatchObject([{ id: chore.id }])
  })

  it('brings a repeating chore back after its interval when done, found by its title', async () => {
    const { ctx } = at(0)
    const chore = Task.parse(
      await action(add).run({ title: 'water the plants', repeatDays: 3 }, ctx),
    )
    await expect(action(done).run({}, ctx)).rejects.toMatchObject({ code: 'bad_request' })
    await expect(action(done).run({ title: 'feed the fish' }, ctx)).rejects.toMatchObject({
      code: 'not_found',
    })
    const out = await action(done).run({ title: ' Water the  Plants' }, ctx)
    const { task, repeat } = out as { task: Task; repeat: Task | null }
    expect(task).toMatchObject({ id: chore.id, status: 'done' })
    expect(repeat).toMatchObject({
      title: 'water the plants',
      status: 'open',
      day: '2026-03-05',
      carried: false,
    })
    // Planned for that day: nothing to pick today.
    expect(Board.parse(await action(board).run({}, ctx)).next).toEqual([])
  })

  it("starts a block, says time's up once, and Done ends it and marks the task done", async () => {
    const first = at(0)
    const task = Task.parse(
      await action(add).run({ title: 'sort the mail', area: 'Home', minutes: 15 }, first.ctx),
    )
    const block = Session.parse(await action(start).run({}, first.ctx))
    expect(block).toMatchObject({ taskId: task.id, plannedMinutes: 15, endedAt: null })

    const early = at(14)
    await tick?.run(early.job)
    expect(early.raised).toEqual([])

    const late = at(15.5)
    await tick?.run(late.job)
    expect(late.raised.map((r) => [r.alert, r.key, r.status])).toEqual([
      ['todo.timeUp', block.id, 'sent'],
    ])
    expect(late.raised[0]?.message.text).toContain('**sort the mail** (15 min)')
    expect(late.nudgesStarted).toMatchObject([{ nudge: 'todo.timeUpCue', key: block.id }])
    expect(late.emitted.map((e) => e.topic)).toContain('todo.timeUp')

    // The row says it was sent: the next tick sends nothing more.
    const again = at(16)
    await tick?.run(again.job)
    expect(again.raised).toEqual([])

    const press = at(17)
    const answer = await alert('todo.timeUp').onButton({ key: block.id, button: 'done' }, press.ctx)
    expect(answer).toMatchObject({ resolve: true })
    expect(answer.text).toContain('Done: **sort the mail**')
    await settle()
    const ended = press.emitted.find((e) => e.topic === 'todo.timerEnded')?.payload
    expect(ended).toMatchObject({ sessionId: block.id, outcome: 'done', minutes: 17 })
    expect(press.emitted.map((e) => e.topic)).toContain('todo.taskDone')
    const b = Board.parse(await action(board).run({}, press.ctx))
    expect(b.running).toBeNull()
    expect(b.tasks.find((t) => t.id === task.id)?.status).toBe('done')
    expect(b.today).toMatchObject({ done: 1, focusMinutes: 17 })
  })

  it("sends a time's-up that failed on the next tick, and the event and the cue only once", async () => {
    const first = at(0)
    await action(add).run({ title: 'sort the mail', minutes: 15 }, first.ctx)
    const block = Session.parse(await action(start).run({}, first.ctx))
    // The first raise throws: the job still ends, with the event and the cue.
    const down = at(15.5)
    const raise = vi.fn(() => Promise.reject(new Error('down')))
    await tick?.run({ ...down.job, alerts: { ...down.job.alerts, raise } })
    expect(raise).toHaveBeenCalledTimes(1)
    expect(down.emitted.map((e) => e.topic)).toContain('todo.timeUp')
    expect(down.nudgesStarted).toMatchObject([{ nudge: 'todo.timeUpCue', key: block.id }])
    // Telegram refuses the next: it is tried again after that.
    const refused = at(16)
    const refuse = vi.fn(() => Promise.resolve('failed' as const))
    await tick?.run({ ...refused.job, alerts: { ...refused.job.alerts, raise: refuse } })
    expect(refuse).toHaveBeenCalledTimes(1)
    const back = at(16.5)
    await tick?.run(back.job)
    expect(back.raised.map((r) => [r.alert, r.key, r.status])).toEqual([
      ['todo.timeUp', block.id, 'sent'],
    ])
    expect(back.emitted.map((e) => e.topic)).not.toContain('todo.timeUp')
    expect(back.nudgesStarted).toEqual([])
    // Sent: nothing more.
    const again = at(17)
    await tick?.run(again.job)
    expect(again.raised).toEqual([])
  })

  it('offers what is next after Stop here, as a second alert', async () => {
    const { ctx } = at(0)
    await action(add).run({ title: 'sort the mail', area: 'Home' }, ctx)
    await action(add).run({ title: 'file the receipts', area: 'Admin' }, ctx)
    const block = Session.parse(await action(start).run({}, ctx))
    const late = at(16)
    await tick?.run(late.job)
    const press = at(17)
    const answer = await alert('todo.timeUp').onButton({ key: block.id, button: 'stop' }, press.ctx)
    expect(answer.text).toContain('Next up: **file the receipts**')
    await settle()
    expect(press.raised.map((r) => [r.alert, r.key])).toEqual([['todo.nextUp', block.id]])
  })

  it('keeps a timer through a restart: the rows hold it, not memory', async () => {
    const before = at(0)
    await action(add).run({ title: 'sort the mail' }, before.ctx)
    const block = Session.parse(await action(start).run({ minutes: 10 }, before.ctx))
    // A new context on the same database: what a restarted core sees.
    const after = at(5)
    const now = (await action(next).run({}, after.ctx)) as { running: Session | null }
    expect(now.running).toMatchObject({ id: block.id, endedAt: null })
    // Past twice its plan, the tick ends it by itself.
    const long = at(20.5)
    await tick?.run(long.job)
    expect(long.emitted.find((e) => e.topic === 'todo.timerEnded')?.payload).toMatchObject({
      sessionId: block.id,
      outcome: 'ranLong',
    })
    // Done pressed on the old time's-up message still marks the task done.
    const press = at(21)
    const answer = await alert('todo.timeUp').onButton({ key: block.id, button: 'done' }, press.ctx)
    expect(answer.text).toContain('Done: **sort the mail**')
    const b = Board.parse(await action(board).run({}, press.ctx))
    expect(b.tasks.find((t) => t.id === block.taskId)?.status).toBe('done')
  })

  it('ends a block left running while core was down at its cap, never counting the outage', async () => {
    const before = at(0)
    await action(add).run({ title: 'sort the mail' }, before.ctx)
    const block = Session.parse(await action(start).run({ minutes: 10 }, before.ctx))
    // Core comes back ten hours on: the block ends as it would have, twice its plan in.
    const back = at(600)
    await tick?.run(back.job)
    const capped = new Date(T0 + 20 * 60_000).toISOString()
    expect(back.emitted.find((e) => e.topic === 'todo.timerEnded')?.payload).toMatchObject({
      sessionId: block.id,
      outcome: 'ranLong',
      minutes: 20,
      at: capped,
    })
    const b = Board.parse(await action(board).run({}, back.ctx))
    expect(b.today.focusMinutes).toBe(20)

    // An untimed one ends at its cap the same way, its plan the cap.
    const loose = Session.parse(await action(start).run({ untimed: true }, back.ctx))
    const much = at(600 + 24 * 60)
    await tick?.run(much.job)
    const ended = much.emitted.find((e) => e.topic === 'todo.timerEnded')?.payload as {
      minutes: number
    }
    expect(ended).toMatchObject({ sessionId: loose.id, outcome: 'ranLong' })
    expect(ended.minutes).toBeLessThan(24 * 60)
  })

  it('closes the day, answers its line, and a new block opens it again', async () => {
    const { ctx } = at(0)
    await action(add).run({ title: 'sort the mail', area: 'Home' }, ctx)
    await action(start).run({ minutes: 20 }, ctx)
    const later = at(20)
    await action(stop).run({ outcome: 'done' }, later.ctx)
    await action(add).run({ title: 'water the plants', area: 'Home' }, later.ctx)
    const { line } = (await action(closeDay).run({}, later.ctx)) as { line: string }
    expect(line).toBe('1 done · 1 timed block, 20 min: Home')
    expect(await plugin.knows?.dailyLine('2026-03-02', later.ctx)).toBe(line)
    const closed = Board.parse(await action(board).run({}, later.ctx))
    expect(closed).toMatchObject({ next: [], today: { closed: true } })
    expect(await plugin.glance?.(NOW_VIEW, later.ctx)).toMatchObject({ state: 'done for today' })
    await action(start).run({}, later.ctx)
    const open = Board.parse(await action(board).run({}, later.ctx))
    expect(open.today.closed).toBe(false)
    expect(await plugin.glance?.(NOW_VIEW, later.ctx)).toMatchObject({
      title: 'water the plants',
      state: 'running',
    })
  })

  it('shrinks an open task into small steps in its area and on its day, in its place', async () => {
    const { ctx } = at(0)
    const big = Task.parse(
      await action(add).run({ title: 'tidy the garage', area: 'Home', day: '2026-03-04' }, ctx),
    )
    const out = (await action(shrink).run({ id: big.id }, ctx)) as {
      steps: Task[]
      removed: string
    }
    expect(out.removed).toBe(big.id)
    expect(out.steps.map((s) => [s.title, s.minutes, s.areaId, s.day])).toEqual([
      ['clear one corner', 5, big.areaId, '2026-03-04'],
      ['sort the papers there', 10, big.areaId, '2026-03-04'],
    ])
    const b = Board.parse(await action(board).run({}, ctx))
    expect(b.tasks.map((t) => t.title)).toEqual(['clear one corner', 'sort the papers there'])
  })

  it("drafts steps for the owner's review without writing, and splits by the owner's own steps with no Claude call", async () => {
    const { ctx } = at(0)
    const big = Task.parse(
      await action(add).run({ title: 'tidy the garage', area: 'Home', day: '2026-03-04' }, ctx),
    )
    const draft = (await action(shrinkDraft).run({ id: big.id }, ctx)) as { steps: unknown[] }
    expect(draft.steps).toEqual([
      { title: 'clear one corner', minutes: 5 },
      { title: 'sort the papers there', minutes: 10 },
    ])
    // The draft wrote nothing: the task is still there, alone.
    expect(Board.parse(await action(board).run({}, ctx)).tasks.map((t) => t.id)).toEqual([big.id])
    vi.mocked(shrinkSteps).mockClear()
    const steps = [
      { title: 'clear one corner', minutes: 5 },
      { title: 'sweep the floor', minutes: 15 },
      { title: 'take the boxes out', minutes: 20 },
      { title: 'hang the rake', minutes: 2 },
    ]
    const out = (await action(shrink).run({ id: big.id, steps }, ctx)) as { steps: Task[] }
    expect(shrinkSteps).not.toHaveBeenCalled()
    expect(out.steps.map((s) => [s.title, s.minutes, s.areaId, s.day])).toEqual(
      steps.map((s) => [s.title, s.minutes, big.areaId, '2026-03-04']),
    )
    expect(Board.parse(await action(board).run({}, ctx)).tasks.map((t) => t.title)).toEqual(
      steps.map((s) => s.title),
    )
  })

  it('shrinks a task once when asked twice at once, and keeps one finished while Claude was asked', async () => {
    const { ctx } = at(0)
    const big = Task.parse(await action(add).run({ title: 'tidy the garage', area: 'Home' }, ctx))
    vi.mocked(shrinkSteps).mockClear()
    const [first, second] = await Promise.allSettled([
      action(shrink).run({ id: big.id }, ctx),
      action(shrink).run({ id: big.id }, ctx),
    ])
    expect(first.status).toBe('fulfilled')
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'busy' } })
    expect(shrinkSteps).toHaveBeenCalledTimes(1)
    expect(Board.parse(await action(board).run({}, ctx)).tasks.map((t) => t.title)).toEqual([
      'clear one corner',
      'sort the papers there',
    ])

    // Done while Claude was asked: the split is refused and the done task stays.
    const mail = Task.parse(await action(add).run({ title: 'sort the mail' }, ctx))
    vi.mocked(shrinkSteps).mockImplementationOnce(async () => {
      await action(done).run({ id: mail.id }, ctx)
      return [{ title: 'open the envelopes', minutes: 5 }]
    })
    await expect(action(shrink).run({ id: mail.id }, ctx)).rejects.toMatchObject({
      code: 'task_not_open',
    })
    const after = Board.parse(await action(board).run({}, ctx))
    expect(after.tasks.find((t) => t.id === mail.id)?.status).toBe('done')
    expect(after.tasks.map((t) => t.title)).not.toContain('open the envelopes')
  })

  it('refuses to shrink a repeating chore, before Claude is asked, and keeps it', async () => {
    const { ctx } = at(0)
    const chore = Task.parse(
      await action(add).run({ title: 'water the plants', repeatDays: 7 }, ctx),
    )
    vi.mocked(shrinkSteps).mockClear()
    await expect(action(shrinkDraft).run({ id: chore.id }, ctx)).rejects.toMatchObject({
      code: 'repeats',
    })
    await expect(
      action(shrink).run({ id: chore.id, steps: [{ title: 'fill the can', minutes: 2 }] }, ctx),
    ).rejects.toMatchObject({ code: 'repeats' })
    expect(shrinkSteps).not.toHaveBeenCalled()
    expect(Board.parse(await action(board).run({}, ctx)).tasks.map((t) => t.id)).toEqual([chore.id])
  })

  it('keeps what was done and what was dropped in the history, and reopen puts one back', async () => {
    const { ctx } = at(0)
    const mail = Task.parse(await action(add).run({ title: 'sort the mail', area: 'Home' }, ctx))
    const tax = Task.parse(await action(add).run({ title: 'file the taxes', area: 'Admin' }, ctx))
    await action(add).run({ title: 'water the plants', area: 'Home' }, ctx)
    await action(done).run({ id: mail.id }, ctx)
    const later = at(5)
    expect(await action(remove).run({ id: tax.id }, later.ctx)).toEqual({ removed: true })
    // The same remove sent again at once (a retry, a second press) answers the same and keeps it.
    expect(await action(remove).run({ id: tax.id }, later.ctx)).toEqual({ removed: true })

    // Dropped is off the board, never gone.
    const b = Board.parse(await action(board).run({}, later.ctx))
    expect(b.tasks.map((t) => [t.title, t.status]).sort()).toEqual([
      ['sort the mail', 'done'],
      ['water the plants', 'open'],
    ])
    const h = History.parse(await action(history).run({ limit: 50 }, later.ctx))
    expect(h.totals).toEqual({ open: 1, doneToday: 1, doneWeek: 1, doneAll: 1, droppedAll: 1 })
    expect(h.tasks.map((t) => [t.title, t.status])).toEqual([
      ['file the taxes', 'dropped'],
      ['sort the mail', 'done'],
    ])
    expect(h.tasks[0]?.droppedAt).toBe(later.ctx.now().toISOString())
    const home = h.byArea.find((a) => a.areaId === mail.areaId)
    expect(home).toMatchObject({ open: 1, done: 1, dropped: 0 })

    // A week on, it is still in the all-time count, out of the week's.
    const nextWeek = at(8 * 24 * 60)
    const old = History.parse(await action(history).run({ limit: 50 }, nextWeek.ctx))
    expect(old.totals).toMatchObject({ doneToday: 0, doneWeek: 0, doneAll: 1 })

    // The Dropped list is read by itself, so newer done tasks never crowd it out.
    const dropped = History.parse(
      await action(history).run({ limit: 1, status: 'dropped' }, later.ctx),
    )
    expect(dropped.tasks.map((t) => t.title)).toEqual(['file the taxes'])
    // Done on a dropped task is refused, not answered as done.
    await expect(action(done).run({ id: tax.id }, later.ctx)).rejects.toMatchObject({
      code: 'task_not_open',
    })

    const back = Task.parse(await action(reopen).run({ id: tax.id }, later.ctx))
    expect(back).toMatchObject({ status: 'open', droppedAt: null })

    // Removed again a while after it was dropped, it is deleted for good.
    await action(remove).run({ id: tax.id }, later.ctx)
    const gone = at(10)
    expect(await action(remove).run({ id: tax.id }, gone.ctx)).toEqual({ removed: true })
    const all = History.parse(await action(history).run({ limit: 50 }, gone.ctx))
    expect(all.tasks.map((t) => t.title)).toEqual(['sort the mail'])
  })

  it("holds a paused timer: no time's-up, and the pause is never counted", async () => {
    const first = at(0)
    await action(add).run({ title: 'sort the mail', area: 'Home', minutes: 15 }, first.ctx)
    const block = Session.parse(await action(start).run({}, first.ctx))
    const held = Session.parse(await action(pause).run({}, at(5).ctx))
    expect(held).toMatchObject({ id: block.id, pausedAt: at(5).ctx.now().toISOString() })
    // A second press changes nothing.
    expect(await action(pause).run({}, at(6).ctx)).toEqual(held)

    // Well past its end: nothing is sent, and the minutes stand where they were.
    const later = at(40)
    await tick?.run(later.job)
    expect(later.raised).toEqual([])
    expect(Board.parse(await action(board).run({}, later.ctx)).today.focusMinutes).toBe(5)

    // Ten minutes were left: they still are.
    const back = Session.parse(await action(resume).run({}, later.ctx))
    expect(back).toMatchObject({ pausedAt: null, endsAt: at(50).ctx.now().toISOString() })
    const due = at(50.5)
    await tick?.run(due.job)
    expect(due.raised.map((r) => r.alert)).toEqual(['todo.timeUp'])
    expect(due.raised[0]?.message.text).toContain('(15 min)')

    // Paused again and left for the day: Done keeps only the minutes worked.
    await action(pause).run({}, at(51).ctx)
    const end = at(90)
    await action(stop).run({ outcome: 'done' }, end.ctx)
    const b = Board.parse(await action(board).run({}, end.ctx))
    expect(b.today.blocks.map((x) => [x.outcome, x.minutes])).toEqual([['done', 16]])

    // One left paused as long as the longest block ends by itself, with what it had worked.
    await action(start).run({ title: 'weeding', minutes: 15 }, at(100).ctx)
    await action(pause).run({}, at(103).ctx)
    const forgotten = at(103 + 240)
    await tick?.run(forgotten.job)
    const after = Board.parse(await action(board).run({}, forgotten.ctx))
    expect(after.running).toBeNull()
    expect(after.today.blocks.map((x) => [x.outcome, x.minutes])).toEqual([
      ['done', 16],
      ['stopped', 3],
    ])
    expect(forgotten.raised).toEqual([])
    await expect(action(pause).run({}, forgotten.ctx)).rejects.toMatchObject({ code: 'no_timer' })
  })

  it('does not keep a timer stopped in its first minute as a block', async () => {
    const { ctx } = at(0)
    await action(add).run({ title: 'sort the mail', area: 'Home' }, ctx)
    await action(start).run({}, ctx)
    const slip = at(0.5)
    await action(stop).run({ outcome: 'stopped' }, slip.ctx)
    // The light that the start switched on still hears the end.
    expect(slip.emitted.map((e) => e.topic)).toContain('todo.timerEnded')
    expect(Board.parse(await action(board).run({}, slip.ctx)).today.blocks).toEqual([])

    await action(start).run({}, at(1).ctx)
    const real = at(3)
    await action(stop).run({ outcome: 'stopped' }, real.ctx)
    const b = Board.parse(await action(board).run({}, real.ctx))
    expect(b.today.blocks.map((x) => [x.outcome, x.minutes])).toEqual([['stopped', 2]])
    expect(b.tasks.map((t) => t.status)).toEqual(['open'])
  })

  it('times what the owner says they are starting until they say done, and keeps the minutes', async () => {
    // "Going to start sweeping the porch": no length, no category.
    const first = at(0)
    const block = Session.parse(
      await action(start).run({ title: 'sweeping the porch', untimed: true }, first.ctx),
    )
    expect(block).toMatchObject({ title: 'sweeping the porch', untimed: true, endedAt: null })
    const running = Board.parse(await action(board).run({}, first.ctx))
    // No category named: it goes in Other, made on the spot.
    expect(running.areas.map((a) => a.name)).toEqual(['Other'])
    expect(running.tasks[0]).toMatchObject({
      title: 'sweeping the porch',
      areaId: running.areas[0]?.id,
    })

    // Well past any default block: an untimed one has no time's-up.
    const later = at(40)
    await tick?.run(later.job)
    expect(later.raised).toEqual([])
    expect(Board.parse(await action(board).run({}, later.ctx)).running?.id).toBe(block.id)

    // "I'm done": 47 minutes after the start.
    const end = at(47)
    const out = (await action(stop).run({ outcome: 'done' }, end.ctx)) as { ended: Session }
    expect(out.ended).toMatchObject({ outcome: 'done', plannedMinutes: 47 })
    const h = History.parse(await action(history).run({ limit: 5 }, end.ctx))
    expect(h.totals).toMatchObject({ open: 0, doneToday: 1 })
    expect(h.tasks.map((t) => [t.title, t.status, t.spentMinutes, t.doneAt])).toEqual([
      ['sweeping the porch', 'done', 47, end.ctx.now().toISOString()],
    ])
    expect(await plugin.knows?.dailyLine('2026-03-02', end.ctx)).toBe(
      '1 done · 1 timed block, 47 min: Other',
    )

    // A category the owner names is used, and a forgotten untimed block ends at its cap.
    await action(start).run({ title: 'weeding', area: 'Garden', untimed: true }, end.ctx)
    const forgotten = at(47 + 241)
    await tick?.run(forgotten.job)
    const after = Board.parse(await action(board).run({}, forgotten.ctx))
    expect(after.running).toBeNull()
    expect(after.areas.map((a) => a.name)).toEqual(['Other', 'Garden'])
    expect(forgotten.raised).toEqual([])
  })
})
