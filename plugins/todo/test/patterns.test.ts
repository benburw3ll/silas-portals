import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { Patterns, type Settings } from '../contract.ts'
import { addNote, listNotes, MAX_NOTES, removeNote } from '../server/notes.ts'
import { findPatterns, topFinding } from '../server/patterns.ts'
import { areas, sessions, tasks } from '../server/schema.ts'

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
    task('t-shelf', 'Fix the shelf', null, '2026-03-02', { stuck: 1, skipDays: 3 }),
    task('t-weed', 'Weed the beds', 'a-garden', '2026-03-01'),
  ])
  return fakeContext({ now: NOW, db })
}

describe('todo patterns', () => {
  it('finds stuck, drift, repeats and quiet in a synthetic month, with their values', async () => {
    const { ctx } = await month()
    const p = Patterns.parse(await findPatterns(ctx, 28))
    expect(p).toMatchObject({ days: 28, from: '2026-03-04', to: TODAY })
    expect(p.findings).toEqual([
      {
        kind: 'stuck',
        text: 'Fix the shelf has come up a few times. Shrink it, park it a week, or let it go?',
        areaId: null,
        taskId: 't-shelf',
        value: null,
      },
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
        text: "Garden hasn't had a block in 26 days. Queue a 10-minute one?",
        areaId: 'a-garden',
        taskId: null,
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

  it('shows the first finding whose kind is not muted', async () => {
    const { ctx } = await month()
    expect((await topFinding(ctx, settings()))?.kind).toBe('stuck')
    // A mute that ran out yesterday no longer counts.
    expect((await topFinding(ctx, settings([{ kind: 'stuck', until: '2026-03-30' }])))?.kind).toBe(
      'stuck',
    )
    expect((await topFinding(ctx, settings([{ kind: 'stuck', until: '2026-04-30' }])))?.kind).toBe(
      'drift',
    )
    const quiet = await topFinding(
      ctx,
      settings(['stuck', 'drift', 'repeats'].map((kind) => ({ kind, until: '2026-04-30' }))),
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
