import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { Patterns, Review, type Settings } from '../contract.ts'
import { addNote, listNotes, MAX_NOTES, removeNote } from '../server/notes.ts'
import { findPatterns, topFinding } from '../server/patterns.ts'
import { reviewList, weeklyReview } from '../server/review.ts'
import { areas, sessions, tasks } from '../server/schema.ts'
import { muteKind } from '../server/settings.ts'
import { deleteArea } from '../server/store.ts'

const MIGRATIONS = new URL('../migrations/', import.meta.url)
const NOW = new Date('2026-03-31T18:00:00.000Z')
const TODAY = '2026-03-31'

const iso = (day: string, hour: number, minutes = 0) =>
  new Date(Date.parse(`${day}T00:00:00.000Z`) + (hour * 60 + minutes) * 60_000).toISOString()

let seq = 0
/** One ended work block of `actual` minutes on a plan of `planned`. */
function block(
  day: string,
  hour: number,
  planned: number,
  actual: number,
  areaId: string,
  outcome = 'done',
) {
  seq += 1
  return {
    id: `s-${String(seq).padStart(3, '0')}`,
    kind: 'work',
    taskId: null,
    areaId,
    title: 'Block',
    day,
    startedAt: iso(day, hour),
    plannedMinutes: planned,
    endsAt: iso(day, hour, planned),
    endedAt: iso(day, hour, actual),
    outcome,
    createdAt: iso(day, hour),
    updatedAt: iso(day, hour, actual),
  }
}

function task(
  id: string,
  title: string,
  areaId: string | null,
  created: string,
  extra: Partial<typeof tasks.$inferInsert> = {},
) {
  const at = iso(created, 8)
  return {
    id,
    title,
    areaId,
    status: 'open',
    source: 'widget',
    createdAt: at,
    updatedAt: at,
    ...extra,
  }
}

const settings = (muted: Settings['muted'] = []): Settings => ({
  blockMinutes: 15,
  breakMinutes: 5,
  chime: true,
  dayCap: 8,
  roomQuietDays: 14,
  muted,
})

/** A synthetic month: Home runs over plan, a chore comes back weekly, Garden is quiet. */
async function month() {
  const db = testDb(MIGRATIONS)
  const at = iso('2026-03-01', 8)
  await db.insert(areas).values(
    [
      ['a-home', 'Home'],
      ['a-work', 'Work'],
      ['a-garden', 'Garden'],
    ].map(([id = '', name = ''], sort) => ({
      id,
      name,
      color: 'sage',
      sort,
      createdAt: at,
      updatedAt: at,
    })),
  )
  await db.insert(sessions).values([
    // Work: on plan, weekly.
    ...['2026-03-01', '2026-03-08', '2026-03-15', '2026-03-22', '2026-03-29'].map((d) =>
      block(d, 9, 25, 25, 'a-work'),
    ),
    // Home: six blocks planned at 20 that ran 30.
    ...['2026-03-20', '2026-03-21', '2026-03-22', '2026-03-23', '2026-03-24', '2026-03-25'].map(
      (d) => block(d, 10, 20, 30, 'a-home'),
    ),
    // Garden: one block early in the month.
    block('2026-03-05', 14, 15, 15, 'a-garden', 'stopped'),
    // A break never counts.
    { ...block('2026-03-25', 11, 5, 5, 'a-home'), kind: 'break' },
  ])
  await db.insert(tasks).values([
    // Done every 7 days as a one-off, and on the list again.
    ...['2026-03-03', '2026-03-10', '2026-03-17', '2026-03-24'].map((d, i) =>
      task(
        `t-water-${String(i)}`,
        i === 1 ? 'water  the Plants' : 'Water the plants',
        'a-home',
        d,
        {
          status: 'done',
          doneAt: iso(d, 12),
        },
      ),
    ),
    task('t-water-open', 'Water the plants', 'a-home', '2026-03-25'),
    // In the Backlog (a row with no day), as a task once stuck now is.
    task('t-shelf', 'Fix the shelf', null, '2026-03-02'),
    task('t-weed', 'Weed the beds', 'a-garden', '2026-03-01'),
  ])
  return fakeContext({ now: NOW, db })
}

describe('todo patterns', () => {
  it('finds drift, repeats and quiet in a synthetic month, with their values', async () => {
    const { ctx } = await month()
    const p = Patterns.parse(await findPatterns(ctx, 28))
    expect(p).toMatchObject({ days: 28, from: '2026-03-04', to: TODAY })
    expect(p.findings).toEqual([
      {
        kind: 'drift',
        text: 'Home blocks run about 1.5× the plan. Plan 30 instead of 20?',
        areaId: 'a-home',
        taskId: null,
        value: 30,
      },
      {
        kind: 'repeats',
        text: 'Water the plants looks like every ~7 days. Make it repeat?',
        areaId: 'a-home',
        taskId: 't-water-open',
        value: 7,
      },
      {
        kind: 'quiet',
        text: "Garden hasn't had a block in 26 days. Start a 10-minute one?",
        areaId: 'a-garden',
        taskId: 't-weed',
        value: 26,
      },
    ])
    expect(p.totals).toEqual({ blocks: 11, minutes: 295, done: 3 })
    expect(p.byArea).toEqual([
      {
        areaId: 'a-home',
        blocks: 6,
        minutes: 180,
        done: 3,
        plannedMinutes: 120,
        lastWorked: '2026-03-25',
      },
      {
        areaId: 'a-work',
        blocks: 4,
        minutes: 100,
        done: 0,
        plannedMinutes: 100,
        lastWorked: '2026-03-29',
      },
      {
        areaId: 'a-garden',
        blocks: 1,
        minutes: 15,
        done: 0,
        plannedMinutes: 15,
        lastWorked: '2026-03-05',
      },
    ])
    expect([p.byHour[9], p.byHour[10], p.byHour[14], p.byHour[11]]).toEqual([4, 6, 1, 0])
  })

  it('counts a deleted category’s blocks with the ones in none, so the rows add up', async () => {
    const { ctx } = await month()
    expect(await deleteArea(ctx, 'a-garden')).toBe(true)
    const p = Patterns.parse(await findPatterns(ctx, 28))
    expect(p.totals.blocks).toBe(11)
    expect(p.byArea.map((a) => [a.areaId, a.blocks, a.minutes, a.lastWorked])).toEqual([
      ['a-home', 6, 180, '2026-03-25'],
      ['a-work', 4, 100, '2026-03-29'],
      [null, 1, 15, '2026-03-05'],
    ])
  })

  it('shows the first finding whose kind is not muted', async () => {
    const { ctx } = await month()
    expect((await topFinding(ctx, settings()))?.kind).toBe('drift')
    // A mute that ran out yesterday no longer counts.
    expect((await topFinding(ctx, settings([{ kind: 'drift', until: '2026-03-30' }])))?.kind).toBe(
      'drift',
    )
    expect((await topFinding(ctx, settings([{ kind: 'drift', until: '2026-04-30' }])))?.kind).toBe(
      'repeats',
    )
    const quiet = await topFinding(
      ctx,
      settings(['drift', 'repeats'].map((kind) => ({ kind, until: '2026-04-30' }))),
    )
    expect(quiet).toMatchObject({ kind: 'quiet', areaId: 'a-garden', value: 26 })
  })

  it('has no findings on an empty home', async () => {
    const { ctx } = fakeContext({ now: NOW, db: testDb(MIGRATIONS) })
    const p = await findPatterns(ctx, 7)
    expect(p).toMatchObject({ findings: [], byArea: [], notes: [] })
    expect(p.totals).toEqual({ blocks: 0, minutes: 0, done: 0 })
    expect(await topFinding(ctx, settings())).toBeNull()
  })

  it('keeps notes oldest first, and refuses one past the most', async () => {
    const db = testDb(MIGRATIONS)
    const { ctx } = fakeContext({ now: new Date('2026-03-31T08:00:00.000Z'), db })
    const first = await addNote(ctx, '  Admin goes better\nbefore noon. ', 'silas')
    expect(first).toMatchObject({ text: 'Admin goes better before noon.', source: 'silas' })
    const later = fakeContext({ now: NOW, db }).ctx
    for (let i = 1; i < MAX_NOTES; i++)
      await addNote(later, `Synthetic note ${String(i)}`, 'widget')
    await expect(addNote(ctx, 'One too many', 'widget')).rejects.toMatchObject({
      code: 'too_many_notes',
    })
    const notes = await listNotes(ctx)
    expect(notes).toHaveLength(MAX_NOTES)
    expect(notes[0]?.id).toBe(first.id)
    expect(await removeNote(ctx, first.id)).toBe(true)
    expect(await removeNote(ctx, first.id)).toBe(false)
    expect((await findPatterns(ctx, 7)).notes).toHaveLength(MAX_NOTES - 1)
  })
})

/**
 * A synthetic list with something of every kind to say: Home gets the most done and has grown
 * big, Work has a backlog, Garden's tasks get let go, one task keeps coming back, two categories
 * hold a single task, and a few tasks sit in Other or in a category that was deleted.
 */
async function list() {
  const db = testDb(MIGRATIONS)
  const at = iso('2026-01-01', 8)
  await db.insert(areas).values(
    [
      ['a-home', 'Home'],
      ['a-work', 'Work'],
      ['a-garden', 'Garden'],
      ['a-car', 'Car'],
      ['a-pets', 'Pets'],
      ['a-other', 'Other'],
    ].map(([id = '', name = ''], sort) => ({
      id,
      name,
      color: 'sage',
      sort,
      createdAt: at,
      updatedAt: at,
    })),
  )
  const done = (id: string, areaId: string, day: string) =>
    task(id, `Synthetic chore ${id}`, areaId, '2026-03-01', {
      status: 'done',
      doneAt: iso(day, 12),
    })
  const dropped = (id: string, title: string, areaId: string, day: string) =>
    task(id, title, areaId, '2026-02-01', { status: 'dropped', droppedAt: iso(day, 12) })
  await db.insert(tasks).values([
    // Home: six done in the last 30 days, and thirteen open.
    ...['20', '21', '22', '23', '24', '25'].map((d) =>
      done(`t-home-${d}`, 'a-home', `2026-03-${d}`),
    ),
    ...Array.from({ length: 12 }, (_, i) =>
      task(`t-home-open-${String(i)}`, `Synthetic task ${String(i)}`, 'a-home', '2026-03-25'),
    ),
    // Added and let go twice, and on the list again.
    dropped('t-garage-1', 'Sort the garage', 'a-home', '2026-02-10'),
    dropped('t-garage-2', 'sort  the Garage', 'a-home', '2026-03-10'),
    task('t-garage-open', 'Sort the garage', 'a-home', '2026-03-28'),
    // Work: two done over three weeks ago, four waiting since February and a new one.
    done('t-work-1', 'a-work', '2026-03-05'),
    done('t-work-2', 'a-work', '2026-03-06'),
    ...Array.from({ length: 4 }, (_, i) =>
      task(`t-work-open-${String(i)}`, `Synthetic report ${String(i)}`, 'a-work', '2026-02-01'),
    ),
    task('t-work-new', 'Synthetic report 9', 'a-work', '2026-03-30'),
    // Garden: three different tasks let go.
    ...['01', '02', '03'].map((d) =>
      dropped(`t-garden-${d}`, `Synthetic bed ${d}`, 'a-garden', `2026-03-${d}`),
    ),
    // One task each, the only one they ever held.
    task('t-car', 'Check the tyres', 'a-car', '2026-03-01'),
    task('t-pets', 'Book the vet', 'a-pets', '2026-03-01'),
    // Three in Other, and one whose category was deleted.
    ...Array.from({ length: 3 }, (_, i) =>
      task(`t-other-${String(i)}`, `Synthetic errand ${String(i)}`, 'a-other', '2026-03-20'),
    ),
    task('t-gone', 'Synthetic errand 9', 'a-gone', '2026-03-20'),
  ])
  return fakeContext({ now: NOW, db })
}

describe('todo list review', () => {
  it('finds one of each kind in a synthetic list, the ones to act on first', async () => {
    const { ctx } = await list()
    const r = Review.parse(await reviewList(ctx))
    expect(r).toMatchObject({ day: TODAY, doneDays: 30, droppedDays: 60 })
    expect(r.findings).toEqual([
      {
        kind: 'comesBack',
        text: 'Sort the garage is back on the list after being let go twice. A smaller first step may help it stick.',
        areaId: 'a-home',
        taskId: 't-garage-open',
        value: 2,
      },
      {
        kind: 'waiting',
        text: 'Work has 5 open tasks and none done in 3 weeks. The smallest one is an easy way back in.',
        areaId: 'a-work',
        taskId: null,
        value: 5,
      },
      {
        kind: 'split',
        text: 'Home holds 13 open tasks, a lot to scan. Two categories would read faster.',
        areaId: 'a-home',
        taskId: null,
        value: 13,
      },
      {
        kind: 'loose',
        text: '"Synthetic errand 9" has no category, and 3 more sit in Other or no category. Give it a category of its own?',
        areaId: 'a-other',
        taskId: 't-gone',
        value: 4,
      },
      {
        kind: 'merge',
        text: 'Car and Pets hold one task each, so they could fold into another category.',
        areaId: null,
        taskId: null,
        value: 2,
      },
      {
        kind: 'mostDropped',
        text: 'Garden tasks get let go most: 3 in the last 60 days. Fewer or smaller ones there may stick better.',
        areaId: 'a-garden',
        taskId: null,
        value: 3,
      },
      {
        kind: 'mostDone',
        text: 'Most of what you finished lately was Home: 6 of 8 tasks in the last 30 days.',
        areaId: 'a-home',
        taskId: null,
        value: 6,
      },
    ])
    expect(r.byArea.slice(0, 2)).toEqual([
      { areaId: 'a-home', name: 'Home', open: 13, done: 6, dropped: 2 },
      { areaId: 'a-work', name: 'Work', open: 5, done: 2, dropped: 0 },
    ])
    // A task whose category was deleted counts with the ones in none.
    expect(r.byArea.find((a) => a.areaId === null)).toEqual({
      areaId: null,
      name: 'No category',
      open: 1,
      done: 0,
      dropped: 0,
    })
  })

  it('asks only in the no-category finding, which names its task for the button (#1095)', async () => {
    const { ctx } = await list()
    const statements = Review.parse(await reviewList(ctx)).findings.filter(
      (f) => f.kind !== 'loose',
    )
    expect(statements.map((f) => f.kind)).toEqual([
      'comesBack',
      'waiting',
      'split',
      'merge',
      'mostDropped',
      'mostDone',
    ])
    for (const f of statements) expect(f.text).not.toMatch(/\?\s*$/)

    // One task in no category: named, so the body's button gives that one a category.
    const db = testDb(MIGRATIONS)
    await db.insert(tasks).values(task('t-1', 'Example task', null, '2026-03-30'))
    expect((await reviewList(fakeContext({ now: NOW, db }).ctx)).findings).toEqual([
      {
        kind: 'loose',
        text: '"Example task" has no category. Give it one so it sits with the rest?',
        areaId: null,
        taskId: 't-1',
        value: 1,
      },
    ])
  })

  it('says nothing about an empty list, or one with nothing standing out', async () => {
    const db = testDb(MIGRATIONS)
    const empty = fakeContext({ now: NOW, db })
    expect(await reviewList(empty.ctx)).toMatchObject({ findings: [], byArea: [] })
    await weeklyReview(empty.ctx)
    expect(empty.raised).toEqual([])
    // A week-old category with a few tasks, one done: nothing to tidy, nothing to count yet.
    const at = iso('2026-03-24', 8)
    await db
      .insert(areas)
      .values({ id: 'a-home', name: 'Home', color: 'sage', sort: 0, createdAt: at, updatedAt: at })
    await db.insert(tasks).values([
      task('t-1', 'Water the plants', 'a-home', '2026-03-24'),
      task('t-2', 'Wipe the shelf', 'a-home', '2026-03-25', {
        status: 'done',
        doneAt: iso('2026-03-26', 12),
      }),
      task('t-3', 'Sort the mail', 'a-home', '2026-03-25', {
        status: 'dropped',
        droppedAt: iso('2026-03-27', 12),
      }),
    ])
    expect((await reviewList(empty.ctx)).findings).toEqual([])
  })

  it('sends the weekly line as one quiet message: the first two findings not muted', async () => {
    const { ctx, raised } = await list()
    await muteKind(ctx, 'comesBack')
    await weeklyReview(ctx)
    expect(raised).toEqual([
      {
        alert: 'todo.listReview',
        key: TODAY,
        status: 'sent',
        message: {
          silent: true,
          text: [
            '**Your list this week**',
            '- Work has 5 open tasks and none done in 3 weeks. The smallest one is an easy way back in.',
            '- Home holds 13 open tasks, a lot to scan. Two categories would read faster.',
          ].join('\n'),
        },
      },
    ])
  })
})
