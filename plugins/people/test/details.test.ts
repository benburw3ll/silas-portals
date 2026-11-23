// A person's contact details (#1126): people.setDetail, people.removeDetail, people.get's details
// and people.remove taking them along. Invented people, addresses and numbers only.
import { ActionError, type PluginDb } from '@silas/sdk'
import { fakeContext } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { add, get, remove, removeDetail, setDetail } from '../contract.ts'
import plugin from '../server/index.ts'
import { details, giftIdeas } from '../server/schema.ts'
import { run } from './helpers.ts'

let db: PluginDb
const at = () => fakeContext({ now: new Date('2026-03-02T09:00:00.000Z'), db })

const describeOf = async (contract: typeof setDetail | typeof removeDetail, input: unknown) => {
  const found = plugin.actions.find((a) => a.contract === contract)
  return await found?.describe?.(contract.input.parse(input), at().ctx)
}

beforeEach(() => {
  db = testDb(plugin.migrations)
})

describe('people.setDetail', () => {
  it('adds and changes details, and people.get answers them by kind and then order', async () => {
    const { ctx, emitted } = at()
    const a = await run(add, { name: 'Person A' }, ctx)
    const email = await run(
      setDetail,
      { personId: a.id, kind: 'email', value: 'a@example.invalid' },
      ctx,
    )
    const home = await run(
      setDetail,
      {
        personId: a.id,
        kind: 'address',
        label: '  Home ',
        value: ' 1 Example Street  \n\n Exampletown   00000 ',
      },
      ctx,
    )
    const day = await run(
      setDetail,
      { personId: a.id, kind: 'date', label: 'Anniversary', value: '--02-29' },
      ctx,
    )
    const work = await run(
      setDetail,
      { personId: a.id, kind: 'address', label: 'Work', value: '2 Example Road' },
      ctx,
    )
    expect(home).toMatchObject({
      label: 'Home',
      value: '1 Example Street\nExampletown 00000',
      sort: 0,
    })
    expect(work.sort).toBe(1)

    // A change keeps a label left out; null clears it.
    const changed = await run(
      setDetail,
      { personId: a.id, id: home.id, kind: 'address', value: '3 Example Lane' },
      ctx,
    )
    expect(changed).toMatchObject({ id: home.id, label: 'Home', value: '3 Example Lane' })
    await run(
      setDetail,
      { personId: a.id, id: day.id, kind: 'date', label: null, value: '2010-06-12' },
      ctx,
    )

    const card = await run(get, { id: a.id }, ctx)
    expect(card.details.map((d) => [d.kind, d.label, d.value])).toEqual([
      ['address', 'Home', '3 Example Lane'],
      ['address', 'Work', '2 Example Road'],
      ['email', null, 'a@example.invalid'],
      ['date', null, '2010-06-12'],
    ])
    expect(card.details[2]?.id).toBe(email.id)

    // Every change says people.updated, and no event carries a value or a label.
    expect(new Set(emitted.map((e) => e.topic))).toEqual(
      new Set(['people.added', 'people.updated']),
    )
    const sent = JSON.stringify(emitted)
    for (const words of ['Example Street', 'Example Lane', 'example.invalid', 'Home', '2010']) {
      expect(sent).not.toContain(words)
    }
    // The line beside a call waiting for the owner's OK names the person and the kind, never the value.
    expect(
      await describeOf(setDetail, {
        personId: a.id,
        id: home.id,
        kind: 'address',
        value: '9 Example Way',
      }),
    ).toBe('Person A: Home address')
    expect(await describeOf(removeDetail, { id: email.id })).toBe('Person A: email')
  })

  it('refuses a bad email or date, another person’s detail and an unknown person, saying why', async () => {
    const { ctx } = at()
    const a = await run(add, { name: 'Person A' }, ctx)
    const b = await run(add, { name: 'Person B' }, ctx)
    const refused = async (input: z.input<typeof setDetail.input>) =>
      await run(setDetail, input, ctx).then(
        () => null,
        (err: unknown) => (err instanceof ActionError ? [err.code, err.message] : err),
      )
    expect(await refused({ personId: a.id, kind: 'email', value: 'not an email' })).toEqual([
      'bad_detail',
      expect.stringContaining('@'),
    ])
    for (const value of ['2026-02-29', '--13-01', '--04-31', '12 June', '2010-6-12']) {
      expect(await refused({ personId: a.id, kind: 'date', value })).toEqual([
        'bad_detail',
        expect.stringContaining('YYYY-MM-DD'),
      ])
    }
    const phone = await run(setDetail, { personId: b.id, kind: 'phone', value: '555-0100' }, ctx)
    expect(
      await refused({ personId: a.id, id: phone.id, kind: 'phone', value: '555-0199' }),
    ).toEqual(['not_found', expect.any(String)])
    expect(await refused({ personId: 'nobody', kind: 'phone', value: '555-0100' })).toEqual([
      'not_found',
      expect.any(String),
    ])
    expect((await run(get, { id: a.id }, ctx)).details).toEqual([])
    expect((await run(get, { id: b.id }, ctx)).details.map((d) => d.value)).toEqual(['555-0100'])
  })
})

describe('deleting details', () => {
  it('people.removeDetail deletes one; people.remove takes every detail and gift idea along', async () => {
    const { ctx } = at()
    const a = await run(add, { name: 'Person A' }, ctx)
    const b = await run(add, { name: 'Person B' }, ctx)
    const phone = await run(setDetail, { personId: a.id, kind: 'phone', value: '555-0100' }, ctx)
    await run(setDetail, { personId: a.id, kind: 'link', value: 'https://example.invalid' }, ctx)
    await run(setDetail, { personId: b.id, kind: 'other', value: 'Example Co' }, ctx)
    const idea = (personId: string) => ({
      id: `idea-${personId}`,
      personId,
      day: '2026-03-03',
      ideas: '["A book"]',
      createdAt: '2026-03-02T09:00:00.000Z',
      updatedAt: '2026-03-02T09:00:00.000Z',
    })
    await ctx.db.insert(giftIdeas).values([idea(a.id), idea(b.id)])

    expect(await run(removeDetail, { id: phone.id }, ctx)).toEqual({ removed: true })
    expect(await run(removeDetail, { id: phone.id }, ctx)).toEqual({ removed: false })
    expect((await run(get, { id: a.id }, ctx)).details.map((d) => d.kind)).toEqual(['link'])

    expect(await run(remove, { id: a.id }, ctx)).toEqual({ removed: true, notes: 0 })
    expect(await ctx.db.select().from(details).where(eq(details.personId, a.id))).toEqual([])
    expect(await ctx.db.select().from(giftIdeas).where(eq(giftIdeas.personId, a.id))).toEqual([])
    // Another person's stay.
    expect(await ctx.db.select().from(details)).toHaveLength(1)
    expect(await ctx.db.select().from(giftIdeas)).toHaveLength(1)
  })
})
