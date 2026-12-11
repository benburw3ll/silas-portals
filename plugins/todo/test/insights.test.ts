import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { Insights, type Task } from '../contract.ts'
import { askForInsights, latestInsights, shrinkSteps } from '../server/insights.ts'
import { addNote } from '../server/notes.ts'
import { areas, insights, tasks } from '../server/schema.ts'

const MIGRATIONS = new URL('../migrations/', import.meta.url)
const NOW = new Date('2026-03-31T18:00:00.000Z')

const SHELF: Task = {
  id: 't-shelf',
  title: 'Fix the shelf',
  areaId: 'a-home',
  roomId: null,
  minutes: null,
  note: 'Needs the small screwdriver.',
  repeatDays: null,
  repeatOn: null,
  choreId: 't-shelf',
  day: null,
  carried: false,
  blockMinutes: 15,
  status: 'open',
  notNowToday: false,
  source: 'widget',
  createdAt: NOW.toISOString(),
  doneAt: null,
  droppedAt: null,
}

describe('todo insights', () => {
  it('asks once with the patterns, names, notes and titles, keeps the answer and reads it back', async () => {
    const db = testDb(MIGRATIONS)
    const at = '2026-03-20T08:00:00.000Z'
    await db
      .insert(areas)
      .values({ id: 'a-home', name: 'Home', color: 'teal', sort: 0, createdAt: at, updatedAt: at })
    await db.insert(tasks).values([
      {
        id: 't-1',
        title: 'Sweep the hall',
        areaId: 'a-home',
        status: 'done',
        source: 'widget',
        createdAt: at,
        updatedAt: at,
        doneAt: '2026-03-21T10:00:00.000Z',
      },
      {
        id: 't-2',
        title: 'Clean the oven',
        areaId: 'a-home',
        status: 'open',
        source: 'silas',
        createdAt: at,
        updatedAt: at,
      },
    ])
    const { ctx, asked } = fakeContext({
      now: NOW,
      db,
      json: () => ({
        missing: ['Nothing queued for the windows lately.', '  '],
        timeSavers: ['Start the laundry first.', 'Batch the errands.', 'Three.', 'Four.'],
        tryNext: ['A 10-minute Home block after lunch.', 'Two.', 'Three.'],
      }),
    })
    await addNote(ctx, 'Chores go better with music on.', 'widget')
    expect(await latestInsights(ctx)).toBeNull()

    const got = Insights.parse(await askForInsights(ctx))
    expect(got).toEqual({
      at: NOW.toISOString(),
      missing: ['Nothing queued for the windows lately.'],
      timeSavers: ['Start the laundry first.', 'Batch the errands.', 'Three.'],
      tryNext: ['A 10-minute Home block after lunch.', 'Two.'],
    })
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      maxTokens: 1000,
      aboutOwner: false,
    })
    const content = asked[0]?.messages[0]?.content
    const text = typeof content === 'string' ? content : ''
    for (const want of ['"Home"', '"Sweep the hall"', '"Clean the oven"', 'music on']) {
      expect(text).toContain(want)
    }
    expect(await latestInsights(ctx)).toEqual(got)
  })

  it('keeps only the newest read-out: a second ask replaces the first', async () => {
    const db = testDb(MIGRATIONS)
    let n = 0
    const { ctx } = fakeContext({
      now: NOW,
      db,
      json: () => {
        n += 1
        return { missing: [`Ask ${String(n)}.`], timeSavers: [], tryNext: [] }
      },
    })
    await askForInsights(ctx)
    const second = await askForInsights(ctx)
    const rows = await db.select().from(insights)
    expect(rows).toHaveLength(1)
    expect(second.missing).toEqual(['Ask 2.'])
    expect(await latestInsights(ctx)).toEqual(second)
  })

  it('shrinks an open task into three short steps, and refuses when there are none', async () => {
    const steps = [
      { title: 'Find the small screwdriver', minutes: 25 },
      { title: 'Tighten the left bracket', minutes: 4.4 },
      { title: '', minutes: 3 },
      { title: 'Put the books back', minutes: 6 },
      { title: 'One more', minutes: 2 },
    ]
    const { ctx, asked } = fakeContext({ now: NOW, json: () => ({ steps }) })
    expect(await shrinkSteps(ctx, SHELF, 'Home')).toEqual([
      { title: 'Find the small screwdriver', minutes: 10 },
      { title: 'Tighten the left bracket', minutes: 4 },
      { title: 'Put the books back', minutes: 6 },
    ])
    expect(asked[0]).toMatchObject({ model: 'claude-haiku-5-5', maxTokens: 500 })

    const none = fakeContext({ now: NOW, json: () => ({ steps: [] }) })
    await expect(shrinkSteps(none.ctx, SHELF, null)).rejects.toMatchObject({ code: 'no_steps' })
  })
})
