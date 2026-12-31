import type { PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { MAX_PHOTO_TASKS, PhotoAdvice } from '../contract.ts'
import { photoToList } from '../server/photo.ts'
import { areas, roomPhotos, rooms, suggestions } from '../server/schema.ts'
import { markSuggestionAdded, suggestionById, toAdvice } from '../server/suggestions.ts'
import { base64, png } from './synthetic-image.ts'

const MIGRATIONS = new URL('../migrations/', import.meta.url)
const NOW = new Date('2026-03-10T09:00:00.000Z')
const LATER = new Date('2026-03-10T09:30:00.000Z')
// A synthetic picture standing in for a photo.
const PHOTO = png(4, 3)
const IMAGE = base64(PHOTO)

const reply = {
  space: 'kitchen',
  later: ' the counters and the floor, then a deep clean.  ',
  summary: '  A kitchen counter with dishes\nand a stack of mail. ',
  tips: [
    'Start with the sink.',
    'start with the sink.',
    'Keep a bin by the door.',
    'Three.',
    'Four.',
  ],
  tasks: [
    { title: 'Clear the sink counter', minutes: 7.6, area: 'home' },
    { title: 'Sort the mail', minutes: 500, area: 'Desk' },
    { title: 'Wipe the table', minutes: 10, area: 'Garage' },
    { title: '   ', minutes: 5, area: null },
    { title: 'clear the sink counter', minutes: 5, area: null },
  ],
}

function setup() {
  const db = testDb(MIGRATIONS)
  const lines: unknown[] = []
  const keep = (obj: object, msg?: string) => {
    lines.push([obj, msg])
  }
  const log: PluginLogger = { debug: keep, info: keep, warn: keep, error: keep }
  const fake = fakeContext({ now: NOW, db, log, json: () => reply })
  return { db, lines, ...fake }
}

describe('todo photo advice', () => {
  it('keeps the photo, maps the reply to area ids, cuts it to the contract and numbers it', async () => {
    const { ctx, db, asked, lines, blobs } = setup()
    const at = NOW.toISOString()
    await db.insert(areas).values([
      { id: 'a-home', name: 'Home', color: 'green', sort: 0, createdAt: at, updatedAt: at },
      { id: 'a-desk', name: 'Desk', color: 'blue', sort: 1, createdAt: at, updatedAt: at },
    ])

    const out = await photoToList(ctx, {
      data: PHOTO,
      question: 'Where do I start?',
      source: 'telegram',
      roomId: null,
    })
    const advice = PhotoAdvice.parse(out.advice)
    expect(advice).toMatchObject({
      at,
      summary: 'A kitchen counter with dishes and a stack of mail.',
      tips: ['Start with the sink.', 'Keep a bin by the door.', 'Three.'],
      tasks: [
        { n: 1, title: 'Clear the sink counter', minutes: 8, areaId: 'a-home' },
        { n: 2, title: 'Sort the mail', minutes: 240, areaId: 'a-desk' },
        { n: 3, title: 'Wipe the table', minutes: 10, areaId: null },
      ],
      photoId: out.photo.id,
      roomId: null,
      addedAt: null,
    })

    // One Sonnet call (#1509): the photo first, then the area names and the question as data.
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      // Thinking counts in the limit: low effort, and room for the list after it.
      effort: 'low',
      maxTokens: 4000,
      aboutOwner: false,
    })
    // The prompt has it name the space and cover that space's usual jobs.
    for (const words of [
      '- space:',
      'scrub the sink and tap',
      'sweep and mop the floor',
      // The deep clean is in the prompt too (#1512), after the usual jobs.
      'clean inside the microwave',
      'descale the taps and the shower head',
    ]) {
      expect(asked[0]?.system).toContain(words)
    }
    const content = asked[0]?.messages[0]?.content
    const parts = typeof content === 'string' || content === undefined ? [] : content
    expect(parts[0]).toEqual({ type: 'image', mediaType: 'image/png', data: IMAGE })
    const second = parts[1]
    const text = second?.type === 'text' ? second.text : ''
    expect(text).toContain('"Home", "Desk"')
    expect(text).toContain('The owner asks: "Where do I start?"')
    // No room was named, so none is sent.
    expect(text).not.toContain('this room is')

    // The photo is a blob with its own row; the list's row never holds it; the logs carry ids,
    // counts and sizes only.
    expect([...blobs.values()]).toEqual([PHOTO])
    expect(await db.select().from(roomPhotos)).toMatchObject([
      { id: out.photo.id, width: 4, height: 3, day: '2026-03-10', source: 'telegram' },
    ])
    const rows = await db.select().from(suggestions)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: advice.id, source: 'telegram', addedAt: null })
    expect(JSON.stringify(rows)).not.toContain(IMAGE)
    const logged = JSON.stringify(lines)
    for (const secret of [IMAGE, 'sink', 'kitchen', 'Home']) expect(logged).not.toContain(secret)

    const stored = await suggestionById(ctx, advice.id)
    expect(stored === null ? null : toAdvice(stored)).toEqual(advice)
    expect(await suggestionById(ctx, 'missing')).toBeNull()
  })

  it('sends the room the owner named, and keeps five tasks of a longer reply (#1512)', async () => {
    const db = testDb(MIGRATIONS)
    const at = NOW.toISOString()
    await db
      .insert(rooms)
      .values({ id: 'r-1', name: 'Example Room', sort: 0, createdAt: at, updatedAt: at })
    const long = {
      ...reply,
      tasks: Array.from({ length: MAX_PHOTO_TASKS + 3 }, (_, i) => ({
        title: `Example job ${String(i + 1)}`,
        minutes: 10,
        area: null,
      })),
    }
    const { ctx, asked } = fakeContext({ now: NOW, db, json: () => long })
    const out = await photoToList(ctx, {
      data: PHOTO,
      question: '',
      source: 'telegram',
      roomId: 'r-1',
    })
    expect(out.advice?.tasks.map((t) => t.n)).toEqual([1, 2, 3, 4, 5])
    expect(out.advice?.roomName).toBe('Example Room')
    // What comes after them: one line, shown once and never stored, its own full stop gone.
    expect(out.advice === null ? null : out.later).toBe(
      'the counters and the floor, then a deep clean',
    )
    const content = asked[0]?.messages[0]?.content
    const parts = typeof content === 'string' || content === undefined ? [] : content
    const words = parts[1]?.type === 'text' ? parts[1].text : ''
    // The room is the owner's word, sent as data beside the areas: never read from the picture.
    expect(words).toContain('The owner says this room is: "Example Room"')
  })

  it('answers the same photo sent again with its open list, and asks again only with a question', async () => {
    const { ctx, asked, db } = setup()
    const send = (question: string) =>
      photoToList(ctx, { data: PHOTO, question, source: 'telegram', roomId: null })
    const first = await send('')
    const again = await send('')
    expect(again).toMatchObject({ again: true, error: null })
    expect(again.advice?.id).toBe(first.advice?.id)
    expect(asked).toHaveLength(1)
    // A new question is a new look.
    const asking = await send('What first?')
    expect(asking.advice?.id).not.toBe(first.advice?.id)
    expect(asked).toHaveLength(2)
    // Once its list is added, the photo sent again gets a new one.
    await markSuggestionAdded(ctx, asking.advice?.id ?? '')
    await send('')
    expect(asked).toHaveLength(3)
    expect(await db.select().from(suggestions)).toHaveLength(3)
  })

  it('stamps a suggestion added once', async () => {
    const { ctx } = setup()
    const { advice } = await photoToList(ctx, {
      data: png(2, 2),
      question: '',
      source: 'widget',
      roomId: null,
    })
    const id = advice?.id ?? ''
    await markSuggestionAdded(ctx, id)
    const later = fakeContext({ now: LATER, db: ctx.db })
    await markSuggestionAdded(later.ctx, id)
    expect((await suggestionById(ctx, id))?.addedAt).toBe(NOW.toISOString())
  })
})
