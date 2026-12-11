// How a habit is found from what the owner or Silas calls it (#1164): an exact name or alias
// first, then its singular or plural form, never a guess between two habits. Synthetic habits.
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { describe, expect, it } from 'vitest'
import { create, find, resolve } from '../server/habits.ts'
import { wordForms } from '../server/names.ts'
import { quitThatPlugin } from '../server/index.ts'

const T0 = new Date('2026-03-03T15:00:00.000Z')

function setup() {
  const db = testDb(quitThatPlugin().migrations)
  const { ctx } = fakeContext({ now: T0, db, owner: { timeZone: 'UTC' } })
  const named = async (ref: string) => (await find(ctx, ref))?.name
  return { ctx, named }
}

describe('finding a habit by its singular or plural name (#1164)', () => {
  it('finds "Zorbles" from "zorble" and "ZORBLE", and "Cigarette" from "cigarettes"', async () => {
    const { ctx, named } = setup()
    await create(ctx, { name: 'Zorbles' })
    await create(ctx, { name: 'Cigarette' })
    await create(ctx, { name: 'Energy drink', aliases: ['fizz'] })
    expect(await named('zorble')).toBe('Zorbles')
    expect(await named('ZORBLE')).toBe('Zorbles')
    expect(await named('cigarettes')).toBe('Cigarette')
    // The last word of a longer name, and an alias, take a form too.
    expect(await named('energy drinks')).toBe('Energy drink')
    expect(await named('fizzes')).toBe('Energy drink')
    // Only those endings: nothing fuzzier.
    expect(await named('zorb')).toBeUndefined()
    expect(wordForms('zorble')).toEqual(['zorbles', 'zorblees'])
  })

  it('lets an exact name win over a form, and refuses a form two habits share', async () => {
    const { ctx, named } = setup()
    await create(ctx, { name: 'Zorble' })
    await create(ctx, { name: 'Zorbles' })
    // Each is the other's form, so only the exact name decides.
    expect(await named('zorbles')).toBe('Zorbles')
    expect(await named('Zorble')).toBe('Zorble')
    // "glorpes" drops to "glorpe" ("s") and to "glorp" ("es"): two habits, so neither is guessed.
    await create(ctx, { name: 'Glorp' })
    await create(ctx, { name: 'Glorpe' })
    expect(await named('glorpes')).toBeUndefined()
    await expect(resolve(ctx, 'glorpes')).rejects.toThrow(
      'No habit called "glorpes". Yours: Zorble, Zorbles, Glorp, Glorpe.',
    )
  })
})
