// /people with no AI: the birthdays coming up, a search, and a quick add. Invented people only.
import type { PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import { add, list } from '../contract.ts'
import plugin from '../server/index.ts'
import { run } from './helpers.ts'

const NOW = new Date('2026-11-22T09:00:00.000Z')
let db: PluginDb
const command = plugin.commands.find((c) => c.command === 'people')

/** Sends /people <arg>, and checks no AI was asked. */
async function send(arg: string) {
  if (command === undefined) throw new Error('no /people')
  const { ctx, asked } = fakeContext({ now: NOW, db })
  const reply = await command.run(arg, ctx)
  expect(asked).toEqual([])
  return reply.text
}

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('/people', () => {
  it('adds someone with how the owner knows them, as the owner’s own press', async () => {
    expect(await send('')).toContain('No one here yet.')
    expect(await send('add')).toContain('/people add <name>, <how you know them>')
    expect(await send('add Person A, barista at Café Example, mornings')).toBe(
      'Added Person A · barista at Café Example, mornings.',
    )
    const { ctx } = fakeContext({ now: NOW, db })
    expect((await run(list, {}, ctx)).people).toMatchObject([
      { name: 'Person A', howMet: 'barista at Café Example, mornings', source: 'telegram' },
    ])
  })

  it('lists today’s birthdays and the next three within 30 days, one line each', async () => {
    const { ctx } = fakeContext({ now: NOW, db })
    expect(await send('')).toBe(
      'No one here yet. Add someone like this: `/people add <name>, <how you know them>`',
    )
    await run(add, { name: 'Person A', birthday: { month: 11, day: 22, year: 1990 } }, ctx)
    await run(add, { name: 'Person B', birthday: { month: 11, day: 29 } }, ctx)
    await run(add, { name: 'Person C', birthday: { month: 12, day: 1 } }, ctx)
    await run(add, { name: 'Person D', birthday: { month: 12, day: 5 } }, ctx)
    await run(add, { name: 'Person E', birthday: { month: 12, day: 9 } }, ctx)
    await run(add, { name: 'Person F', birthday: { month: 1, day: 30 } }, ctx)
    expect(await send('')).toBe(
      [
        '🎂 Today, Sun 22 Nov: Person A (turns 36)',
        'Sun 29 Nov, in 7 days: Person B',
        'Tue 1 Dec, in 9 days: Person C',
        'Sat 5 Dec, in 13 days: Person D',
      ].join('\n'),
    )
  })

  it('finds people by any word, with their circle and how the owner knows them', async () => {
    const { ctx } = fakeContext({ now: NOW, db })
    expect(await send('No birthdays here')).toBe('No one matches "No birthdays here".')
    await run(add, { name: 'Person A', circle: 'Climbing', howMet: 'Belays on Tuesdays' }, ctx)
    await run(
      add,
      { name: 'Person B', nickname: 'Bee', note: 'Brought a cake from Café Example' },
      ctx,
    )
    expect(await send('tuesdays')).toBe('Person A · Climbing · Belays on Tuesdays')
    expect(await send('cafe')).toBe('Person B (Bee) · “Brought a cake from Café Example”')
    expect(await send('nobody')).toBe('No one matches "nobody".')
    expect(await send('')).toBe('No birthdays in the next 30 days.')
  })
})
