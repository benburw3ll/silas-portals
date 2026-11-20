import type { PluginLogger } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { PhotoAdvice } from '../contract.ts'
import { adviseFromPhoto, markSuggestionAdded, suggestionById } from '../server/photo.ts'
import { areas, suggestions } from '../server/schema.ts'

const MIGRATIONS = new URL('../migrations/', import.meta.url)
const NOW = new Date('2026-03-10T09:00:00.000Z')
const LATER = new Date('2026-03-10T09:30:00.000Z')
// Synthetic bytes standing in for a photo.
const IMAGE = Buffer.from('synthetic photo bytes').toString('base64')

const reply = {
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
  it('maps the reply to area ids, cuts it to the contract and keeps it, never the photo', async () => {
    const { ctx, db, asked, lines } = setup()
    const at = NOW.toISOString()
    await db.insert(areas).values([
      { id: 'a-home', name: 'Home', color: 'green', sort: 0, createdAt: at, updatedAt: at },
      { id: 'a-desk', name: 'Desk', color: 'blue', sort: 1, createdAt: at, updatedAt: at },
    ])

    const advice = PhotoAdvice.parse(
      await adviseFromPhoto(ctx, {
        image: IMAGE,
        mediaType: 'image/jpeg',
        question: 'Where do I start?',
        source: 'telegram',
      }),
    )
    expect(advice).toMatchObject({
      at,
      summary: 'A kitchen counter with dishes and a stack of mail.',
      tips: ['Start with the sink.', 'Keep a bin by the door.', 'Three.'],
      tasks: [
        { title: 'Clear the sink counter', minutes: 8, areaId: 'a-home' },
        { title: 'Sort the mail', minutes: 240, areaId: 'a-desk' },
        { title: 'Wipe the table', minutes: 10, areaId: null },
      ],
    })

    // One Haiku call: the photo first, then the area names and the question as data.
    expect(asked).toHaveLength(1)
    expect(asked[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      maxTokens: 1200,
      aboutOwner: false,
    })
    const content = asked[0]?.messages[0]?.content
    const parts = typeof content === 'string' || content === undefined ? [] : content
    expect(parts[0]).toEqual({ type: 'image', mediaType: 'image/jpeg', data: IMAGE })
    const second = parts[1]
    const text = second?.type === 'text' ? second.text : ''
    expect(text).toContain('"Home", "Desk"')
    expect(text).toContain('The owner asks: "Where do I start?"')

    // Kept for the Telegram button, without the photo; the logs carry ids and counts only.
    const rows = await db.select().from(suggestions)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ id: advice.id, source: 'telegram', addedAt: null })
    expect(JSON.stringify(rows)).not.toContain(IMAGE)
    const logged = JSON.stringify(lines)
    for (const secret of [IMAGE, 'sink', 'kitchen', 'Home']) expect(logged).not.toContain(secret)

    expect(await suggestionById(ctx, advice.id)).toEqual({ ...advice, addedAt: null })
    expect(await suggestionById(ctx, 'missing')).toBeNull()
  })

  it('stamps a suggestion added once', async () => {
    const { ctx } = setup()
    const advice = await adviseFromPhoto(ctx, {
      image: IMAGE,
      mediaType: 'image/png',
      question: '',
      source: 'widget',
    })
    await markSuggestionAdded(ctx, advice.id)
    const later = fakeContext({ now: LATER, db: ctx.db })
    await markSuggestionAdded(later.ctx, advice.id)
    expect((await suggestionById(ctx, advice.id))?.addedAt).toBe(NOW.toISOString())
  })
})
