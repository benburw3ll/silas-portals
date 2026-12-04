// The days migration (ADR-0055, point 6) on a synthetic home from before it: its open, stuck,
// resting and done tasks and its blocks keep their meaning, from the rows' own values.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { Board, board, Days, days, History, history } from '../contract.ts'
import plugin from '../server/index.ts'
import { sessions } from '../server/schema.ts'

vi.mock('../server/patterns.ts', () => ({
  findPatterns: vi.fn(),
  topFinding: vi.fn(() => Promise.resolve(null)),
}))

/** Sorts after the last migration before the days one, so it seeds the old columns. */
const SEED = '20261122093320_seed'
const AT = '2026-02-20T10:00:00.000Z'
/** Monday 2026-03-02, in the fake owner's zone (UTC). */
const NOW = new Date('2026-03-02T09:00:00.000Z')

const row = (
  id: string,
  title: string,
  status: string,
  over: { notBefore?: string; stuck?: number; repeat?: number; doneAt?: string; dropped?: string },
) =>
  `INSERT INTO todo_tasks (id, title, area_id, minutes, note, repeat_days, not_before, status, not_now_on, not_now_count, skip_days, stuck, source, created_at, updated_at, done_at, dropped_at) VALUES ('${id}', '${title}', 'a-home', NULL, '', ${over.repeat === undefined ? 'NULL' : String(over.repeat)}, ${over.notBefore === undefined ? 'NULL' : `'${over.notBefore}'`}, '${status}', NULL, 0, ${over.stuck === undefined ? '0' : '3'}, ${String(over.stuck ?? 0)}, 'widget', '${AT}', '${AT}', ${over.doneAt === undefined ? 'NULL' : `'${over.doneAt}'`}, ${over.dropped === undefined ? 'NULL' : `'${over.dropped}'`});`

const SEED_SQL = [
  `INSERT INTO todo_areas (id, name, color, sort, minutes, created_at, updated_at) VALUES ('a-home', 'Home', 'sage', 0, 25, '${AT}', '${AT}');`,
  row('t-open', 'Example open task', 'open', {}),
  row('t-stuck', 'Example stuck task', 'open', { stuck: 1 }),
  row('t-rest', 'Example resting task', 'open', { notBefore: '2026-03-09' }),
  row('t-chore', 'Example chore', 'open', { notBefore: '2026-03-04', repeat: 7 }),
  row('t-done', 'Example done task', 'done', { doneAt: '2026-03-01T12:00:00.000Z' }),
  row('t-dropped', 'Example dropped task', 'dropped', { dropped: '2026-02-25T12:00:00.000Z' }),
  `INSERT INTO todo_sessions (id, kind, task_id, area_id, title, day, started_at, planned_minutes, ends_at, ended_at, outcome, created_at, updated_at) VALUES ('s-1', 'work', 't-done', 'a-home', 'Example done task', '2026-03-01', '2026-03-01T11:40:00.000Z', 25, '2026-03-01T12:05:00.000Z', '2026-03-01T12:00:00.000Z', 'done', '2026-03-01T11:40:00.000Z', '2026-03-01T12:00:00.000Z');`,
  `INSERT INTO todo_days (day, lanes, closed_at, created_at, updated_at) VALUES ('2026-03-01', '["a-home"]', '2026-03-01T20:00:00.000Z', '${AT}', '${AT}');`,
].join('\n')

describe('the days migration', () => {
  it("keeps an existing home's open, stuck, resting and done tasks and its blocks meaning the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'todo-days-'))
    cpSync(fileURLToPath(new URL('../migrations/', import.meta.url)), dir, { recursive: true })
    mkdirSync(join(dir, SEED))
    writeFileSync(join(dir, SEED, 'migration.sql'), SEED_SQL)
    try {
      const { ctx } = fakeContext({ now: NOW, db: testDb(pathToFileURL(`${dir}/`)) })
      const run = async (contract: { name: string }, input: unknown) =>
        await plugin.actions.find((a) => a.contract === contract)?.run(input, ctx)

      const b = Board.parse(await run(board, {}))
      const byId = new Map(b.tasks.map((t) => [t.id, t]))
      // On the list now: the day before it was added, so it shows on today as carried once.
      expect(byId.get('t-open')).toMatchObject({ day: '2026-02-19', carried: true, status: 'open' })
      // Stuck: in the Backlog, with its category's timer length.
      expect(byId.get('t-stuck')).toMatchObject({ day: null, carried: false, blockMinutes: 25 })
      // Resting until a day: planned for that day, and so is a chore's next time.
      expect(byId.get('t-rest')).toMatchObject({ day: '2026-03-09', carried: false })
      // A row from before chore ids (#1415) reads its own id as its chore id, with no backfill.
      expect(byId.get('t-chore')).toMatchObject({
        day: '2026-03-04',
        repeatDays: 7,
        repeatOn: null,
        choreId: 't-chore',
      })
      // Only today's list is picked from: the carried task.
      expect(b.next).toEqual(['t-open'])

      // Done and dropped keep their day (none) and their history; the block keeps its task.
      const week = Days.parse(await run(days, { from: '2026-03-01', days: 2 }))
      expect(week.days.map((d) => d.tasks.map((t) => t.id))).toEqual([['t-done'], ['t-open']])
      expect(week.days[0]?.tasks[0]).toMatchObject({ status: 'done', day: null })
      expect(week.backlog.map((t) => t.id)).toEqual(['t-stuck'])
      const h = History.parse(await run(history, { limit: 10 }))
      expect(h.tasks.map((t) => [t.id, t.status, t.spentMinutes])).toEqual([
        ['t-done', 'done', 20],
        ['t-dropped', 'dropped', 0],
      ])
      expect((await ctx.db.select().from(sessions)).map((s) => [s.id, s.taskId])).toEqual([
        ['s-1', 't-done'],
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
