// The web lookup of a new product's dose (#1363, ADR-0083), with the fake AI client: a figure
// found with a checked source waits for the OK and is saved as sourced; a potency and its effects;
// a link the search didn't return dropped and a reply out of range refused; no room under the caps
// and a blocked call make no call; one lookup a tick; a run left behind fails, never twice.
// Synthetic products and sources, a fake clock.
import { ActionError, type ActionContract, type PluginContext } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import type { z } from 'zod'
import {
  addHabit,
  addProduct,
  catalog,
  dashboard,
  habits,
  history,
  logDose,
  products,
  settleDose,
} from '../contract.ts'
import { confirmDose } from '../server/dose.ts'
import { quitThatPlugin } from '../server/index.ts'
import { checkedSource, runNextLookup } from '../server/lookup.ts'
import { lookups } from '../server/schema.ts'

const T0 = new Date('2026-03-04T12:00:00.000Z')
const HAD_AT = '2026-03-04T10:30:00.000Z'
const PAGE = { url: 'https://example.com/b', title: 'Example page' }

function setup() {
  const instance = quitThatPlugin()
  const db = testDb(instance.migrations)
  const make = (more: FakeContextOptions = {}) =>
    fakeContext({ now: T0, db, owner: { timeZone: 'UTC' }, ...more })
  const base = make()
  const call = async <C extends ActionContract>(
    contract: C,
    input: z.input<C['input']>,
    ctx: PluginContext = base.ctx,
  ): Promise<z.output<C['output']>> => {
    const found = instance.actions.find((a) => a.contract.name === contract.name)
    if (found === undefined) throw new Error(contract.name)
    const out = await found.run(contract.input.parse(input), ctx)
    return contract.output.parse(out) as z.output<C['output']>
  }
  /** A new product had at HAD_AT, queued for its lookup; its id. */
  const queue = async (product: string, habit: string, size: number, sizeUnit: string) => {
    const out = await call(logDose, { product, habit, size, sizeUnit, at: HAD_AT })
    return out.status === 'looking' ? out.lookupId : 0
  }
  /** The fake AI: one search returning `sources`, and the fields the structuring call writes. */
  const ai = (fields: Record<string, unknown>, sources = [PAGE]): FakeContextOptions => ({
    reply: () => ({
      text: 'A note on the figure.',
      usd: 0.011,
      web: { searches: 1, fetches: 0, sources },
    }),
    json: () => ({
      found: true,
      dose: null,
      potencyPercent: null,
      effects: null,
      sourceUrl: null,
      sourceYear: null,
      ...fields,
    }),
  })
  const waiting = async () => (await call(habits, {})).habits.flatMap((h) => h.lookups)
  return { make, call, queue, ai, waiting }
}

describe('looking a new product up', () => {
  it('finds a figure with a checked source, waits for the OK, then saves it as sourced', async () => {
    const { make, call, queue, ai, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const id = await queue('Product B', 'Habit A', 330, 'ml')
    const f = make(ai({ dose: 110, sourceUrl: 'https://example.com/b', sourceYear: 2025 }))
    expect(await runNextLookup(f.ctx)).toBe(id)
    // The request holds the product, the size and what is measured, and nothing else.
    expect(f.asked[0]).toMatchObject({
      model: 'claude-haiku-5-5',
      maxTokens: 4_000,
      web: { maxSearches: 1 },
      messages: [
        {
          content:
            'Product: Product B\nSize: 330 ml\nMeasured as: Habit A, in mg\nFind: the amount of Habit A in that size, in mg.',
        },
      ],
    })
    expect(f.asked[0]?.aboutOwner).toBeUndefined()
    expect(f.raised.at(-1)).toMatchObject({
      alert: 'quit-that.confirmDose',
      key: String(id),
      message: {
        text: '**Product B 330 ml**: 110 mg (source: example.com, 2025). Log it?\nhttps://example.com/b',
      },
    })
    expect(await waiting()).toMatchObject([{ id, status: 'found', dose: 110 }])
    // The tools never carry the source.
    expect(JSON.stringify(await call(habits, {}))).not.toContain('example')

    const press = await confirmDose.onButton(
      { key: String(id), button: `log-${String(id)}` },
      f.ctx,
    )
    expect(press.text).toBe('Logged Product B 330 ml: 110 mg.')
    const [b] = (await call(catalog, { habit: 'Habit A' })).products
    expect([b?.basis, b?.concentration, b?.sizes[0]?.size, b?.source]).toEqual([
      'sourced',
      110 / 330,
      330,
      { title: 'Example page', year: 2025, url: 'https://example.com/b' },
    ])
    expect(JSON.stringify(await call(products, { habit: 'Habit A' }))).not.toContain('example')
    expect(
      (await call(history, { habit: 'Habit A', from: '2026-03-04' })).habits[0]?.days[0]?.amount,
    ).toBe(110)
    // Known from now on: the next one logs at once, with no lookup.
    expect(await call(logDose, { product: 'Product B', size: 330 })).toMatchObject({
      status: 'logged',
      dose: 110,
    })
  })

  it('asks for the size instead of offering Log it for a new product with no size known', async () => {
    const { make, call, ai } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const out = await call(logDose, {
      product: 'Product D',
      habit: 'Habit A',
      size: 'session',
      at: HAD_AT,
    })
    const id = out.status === 'looking' ? out.lookupId : 0
    const f = make(ai({ dose: 80, sourceUrl: 'https://example.com/b', sourceYear: 2025 }))
    expect(await runNextLookup(f.ctx)).toBe(id)
    const message = f.raised.at(-1)?.message
    expect(message?.text).toBe(
      '**Product D session**: 80 mg (source: example.com, 2025). Reply with the size you had, to log it.\nhttps://example.com/b',
    )
    const ids = (message?.buttons ?? []).flat().map((b) => b.id)
    expect(ids).not.toContain(`log-${String(id)}`)
    // The size it asks for logs it.
    const settled = await call(settleDose, { lookup: id, answer: 'log', size: '5 g' })
    expect(settled).toMatchObject({ outcome: 'logged', dose: 80 })
  })

  it('finds a potency and its effects, and figures the dose of the size had', async () => {
    const { make, call, queue, ai } = setup()
    await call(addHabit, { name: 'Habit C', amountUnit: 'mg', byPotency: true })
    const id = await queue('Product C', 'Habit C', 0.1, 'g')
    const f = make(
      ai(
        {
          potencyPercent: 78,
          effects: 'Calm and slow. More at https://example.com/x',
          sourceUrl: 'https://example.com/c',
          sourceYear: 2024,
        },
        [{ url: 'https://example.com/c', title: 'Example page' }],
      ),
    )
    await runNextLookup(f.ctx)
    expect(f.raised.at(-1)?.message.text).toBe(
      '**Product C**: 78 % (source: example.com, 2024); 0.1 g is 78 mg. Log it?\nhttps://example.com/c',
    )
    await confirmDose.onButton({ key: String(id), button: `log-${String(id)}` }, f.ctx)
    const [c] = (await call(catalog, { habit: 'Habit C' })).products
    expect([c?.potencyPercent, c?.sizes[0]?.dose, c?.effects, c?.effectsBy]).toEqual([
      78,
      78,
      'Calm and slow. More at',
      'sourced',
    ])
    expect((await call(products, { habit: 'Habit C' })).products[0]?.effects).toBeNull()
  })

  it('drops a link whose site the search didn’t return, and refuses a figure out of range', async () => {
    const { make, call, queue, ai, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const id = await queue('Product B', 'Habit A', 330, 'ml')
    const f = make(ai({ dose: 110, sourceUrl: 'https://other.example/b', sourceYear: 2025 }))
    await runNextLookup(f.ctx)
    expect(f.raised.at(-1)?.message.text).toBe(
      '**Product B 330 ml**: 110 mg (no source could be checked). Log it?',
    )
    const [row] = await f.ctx.db.select().from(lookups).where(eq(lookups.id, id))
    expect([row?.sourceUrl, row?.sourceTitle]).toEqual([null, null])
    await queue('Product D', 'Habit A', 1, 'piece')
    await runNextLookup(make(ai({ dose: 100_001 })).ctx)
    expect((await waiting()).map((l) => l.status)).toEqual(['found', 'failed'])
  })
})

describe('a lookup’s source and a second use (the security review)', () => {
  it('keeps only a link the search itself returned, at most 300 characters', () => {
    expect(checkedSource(PAGE.url, [PAGE])).toEqual({
      url: PAGE.url,
      host: 'example.com',
      title: 'Example page',
    })
    // The search's site, but a path it never returned.
    expect(checkedSource('https://example.com/do-this-now', [PAGE])).toBeNull()
    const long = `https://example.com/${'a'.repeat(300)}`
    expect(checkedSource(long, [{ url: long, title: null }])).toBeNull()
  })

  it('copies a found figure for another use with no AI call, and logs both against one product', async () => {
    const { make, call, queue, ai } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const first = await queue('Product B', 'Habit A', 330, 'ml')
    const f = make(ai({ dose: 110, sourceUrl: PAGE.url, sourceYear: 2025 }))
    await runNextLookup(f.ctx)
    const calls = f.asked.length
    const again = { product: 'Product B', habit: 'Habit A', size: 330, sizeUnit: 'ml', at: HAD_AT }
    const second = await call(logDose, again, f.ctx)
    expect(second).toMatchObject({ status: 'confirm', dose: 110, scaledFrom: null })
    const id = second.status === 'confirm' ? second.lookupId : 0
    expect(f.asked.length).toBe(calls)
    expect(f.raised.map((r) => r.key)).toEqual([String(first), String(id)])
    expect(f.raised[1]?.message.text).toBe(f.raised[0]?.message.text)
    for (const key of [first, id]) {
      const press = await confirmDose.onButton(
        { key: String(key), button: `log-${String(key)}` },
        f.ctx,
      )
      expect(press.text).toBe('Logged Product B 330 ml: 110 mg.')
    }
    expect(
      (await call(catalog, { habit: 'Habit A' })).products.map((p) => [p.name, p.uses30]),
    ).toEqual([['Product B', 2]])
  })
})

describe('two uses of a new product before its lookup ran (#1366)', () => {
  it('looks it up once, copies the answer to the second, and logs both against one product', async () => {
    const { make, call, queue, ai } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const first = await queue('Product B', 'Habit A', 330, 'ml')
    const second = await queue('Product B', 'Habit A', 330, 'ml')
    expect(second).not.toBe(first)
    const f = make(ai({ dose: 110, sourceUrl: PAGE.url, sourceYear: 2025 }))
    expect(await runNextLookup(f.ctx)).toBe(first)
    expect(await runNextLookup(f.ctx)).toBe(second)
    expect(f.asked.filter((r) => r.web !== undefined)).toHaveLength(1)
    expect(f.raised.map((r) => r.key)).toEqual([String(first), String(second)])
    for (const key of [first, second]) {
      const press = await confirmDose.onButton(
        { key: String(key), button: `log-${String(key)}` },
        f.ctx,
      )
      expect(press.text).toBe('Logged Product B 330 ml: 110 mg.')
    }
    expect(
      (await call(catalog, { habit: 'Habit A' })).products.map((p) => [p.name, p.uses30]),
    ).toEqual([['Product B', 2]])
  })
})

describe('a lookup that makes no call', () => {
  it('fails with caps when the caps leave no room, and the owner’s figure logs it as theirs', async () => {
    const { make, call, queue, ai, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const id = await queue('Product B', 'Habit A', 330, 'ml')
    const f = make({ ...ai({ dose: 110 }), usage: { todayBySource: { 'core:quit-that': 0.5 } } })
    await runNextLookup(f.ctx)
    expect(f.asked).toEqual([])
    expect(f.raised.at(-1)?.message.text).toBe(
      "Couldn't find a figure for Product B 330 ml: the AI budget has no room for it now. Reply with the mg for one 330 ml to log it.",
    )
    expect(await waiting()).toMatchObject([{ status: 'failed' }])
    const settled = await call(settleDose, { lookup: id, answer: 'log', dose: 100 })
    expect([settled.outcome, settled.dose]).toEqual(['logged', 100])
    expect((await call(catalog, { habit: 'Habit A' })).products[0]?.basis).toBe('owner')
  })

  it('fails with blocked on a consent refusal, and asks nothing more', async () => {
    const { make, call, queue } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const id = await queue('Product B', 'Habit A', 330, 'ml')
    const f = make()
    let calls = 0
    const refuse = () => {
      calls++
      return Promise.reject(new ActionError('class_blocked', 'kept from the AI', 409))
    }
    await runNextLookup({ ...f.ctx, ai: { ...f.ctx.ai, ask: refuse, askJson: refuse } })
    const [row] = await f.ctx.db.select().from(lookups).where(eq(lookups.id, id))
    expect([calls, row?.status, row?.reason]).toEqual([1, 'failed', 'blocked'])
  })
})

describe('a lookup that failed', () => {
  it('is looked up again at the owner’s ask, with every other failed one of its product', async () => {
    const { make, call, queue, ai, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const first = await queue('Product B', 'Habit A', 330, 'ml')
    const second = await queue('Product B', 'Habit A', 330, 'ml')
    const fields: Record<string, unknown> = { found: false }
    const f = make(ai(fields))
    await runNextLookup(f.ctx)
    await runNextLookup(f.ctx)
    expect((await waiting()).map((l) => l.status)).toEqual(['failed', 'failed'])
    const ended = f.resolved.length
    const press = await confirmDose.onButton(
      { key: String(first), button: `again-${String(first)}` },
      f.ctx,
    )
    expect(press).toMatchObject({ text: 'Looking Product B up again.', resolve: true })
    // Core holds its alerts for a press: ending one inside it would wait on itself.
    expect(f.resolved).toHaveLength(ended)
    expect((await waiting()).map((l) => l.status)).toEqual(['queued', 'queued'])
    const held = await call(settleDose, { lookup: second, answer: 'again' }, f.ctx)
    expect(held.message).toBe('Already looking Product B up.')
    Object.assign(fields, { found: true, dose: 110, sourceUrl: PAGE.url })
    const asked = f.asked.length
    await runNextLookup(f.ctx)
    await runNextLookup(f.ctx)
    expect(f.asked.slice(asked).filter((r) => r.web !== undefined)).toHaveLength(1)
    // Both new answers went out, though the failures' alerts were still open.
    expect(f.raised.map((r) => r.status)).toEqual(['sent', 'sent', 'sent', 'sent'])
    expect((await waiting()).map((l) => [l.id, l.status, l.dose])).toEqual([
      [first, 'found', 110],
      [second, 'found', 110],
    ])
    // Only a failed one: a figure found waits for its OK as it was.
    const found = await call(settleDose, { lookup: first, answer: 'again' })
    expect(found.outcome).toBe('unchanged')
  })

  it('says the lookup stopped when the search was cut off, not that no figure exists', async () => {
    const { make, call, queue, ai } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await queue('Product B', 'Habit A', 330, 'ml')
    const f = make({ ...ai({}), reply: () => ({ text: '', stopReason: 'max_tokens' }) })
    await runNextLookup(f.ctx)
    expect(f.raised.at(-1)?.message.text).not.toContain('no source found')
  })

  it('never answers for the same product named again later: that one is looked up', async () => {
    const { make, call, ai, queue, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await queue('Product B', 'Habit A', 330, 'ml')
    await runNextLookup(make(ai({ found: false })).ctx)
    const later = make({ ...ai({ dose: 110 }), now: new Date(T0.getTime() + 60_000) })
    const again = { product: 'Product B', habit: 'Habit A', at: HAD_AT }
    expect(await call(logDose, again, later.ctx)).toMatchObject({ status: 'looking' })
    await runNextLookup(later.ctx)
    expect((await waiting()).map((l) => l.status)).toEqual(['failed', 'found'])
    // With no size said, it asks for one as people have it, not for "1 piece".
    expect(later.asked[0]?.messages[0]?.content).toContain(
      'Size: one, as it is usually sold or served',
    )
  })
})

describe('the lookup job', () => {
  it('runs one lookup a tick, logs only ids, statuses, searches and cost, and fails a run left behind', async () => {
    const { make, call, queue, ai, waiting } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    const first = await queue('Product B', 'Habit A', 330, 'ml')
    await queue('Product D', 'Habit A', 1, 'piece')
    const lines: string[] = []
    const sink = (obj: unknown, msg?: string) => {
      lines.push(JSON.stringify({ obj, msg }))
    }
    const f = make({
      ...ai({ dose: 110, sourceUrl: PAGE.url }),
      log: { debug: sink, info: sink, warn: sink, error: sink },
    })
    expect(await runNextLookup(f.ctx)).toBe(first)
    expect((await waiting()).map((l) => l.status)).toEqual(['found', 'queued'])
    expect(lines.join('\n')).not.toMatch(/Product|Habit|example|\b110\b/)
    expect(lines.join('\n')).toContain('"searches":1')

    // The second, taken by a run that died: past STUCK_MS it fails, and is never asked again.
    await f.ctx.db
      .update(lookups)
      .set({ status: 'running', startedAt: '2026-03-04T11:00:00.000Z' })
      .where(eq(lookups.status, 'queued'))
    const later = make(ai({ dose: 110 }))
    expect(await runNextLookup(later.ctx)).toBeNull()
    expect(later.asked).toEqual([])
    expect((await waiting()).map((l) => l.status)).toEqual(['found', 'failed'])
    expect(later.raised.at(-1)?.message.text).toMatch(/: the lookup stopped before it finished\./)
  })
})

describe('the card’s waiting doses (#1365)', () => {
  it('gives the dashboard each waiting dose with its figure, source site and link, or its scaling', async () => {
    const { make, call, queue, ai } = setup()
    await call(addHabit, { name: 'Habit A', amountUnit: 'mg' })
    await call(addProduct, {
      habit: 'Habit A',
      name: 'Product A',
      sizeUnit: 'ml',
      sizes: [{ size: 500 }],
      dose: 160,
    })
    const scaled = await call(logDose, { product: 'Product A', size: 750 })
    const looked = await queue('Product B', 'Habit A', 330, 'ml')
    await runNextLookup(make(ai({ dose: 110, sourceUrl: PAGE.url, sourceYear: 2025 })).ctx)
    const [a] = (await call(dashboard, {})).habits
    expect(a?.waiting).toEqual([
      {
        id: scaled.status === 'confirm' ? scaled.lookupId : 0,
        product: 'Product A',
        size: 750,
        sizeUnit: 'ml',
        sizeName: null,
        at: T0.toISOString(),
        uses: 1,
        dose: 240,
        potencyPercent: null,
        source: null,
        status: 'found',
        reason: null,
        scaled: true,
        scaledFrom: 500,
      },
      {
        id: looked,
        product: 'Product B',
        size: 330,
        sizeUnit: 'ml',
        sizeName: null,
        at: HAD_AT,
        uses: 1,
        dose: 110,
        potencyPercent: null,
        source: { site: 'example.com', url: PAGE.url },
        status: 'found',
        reason: null,
        scaled: false,
        scaledFrom: null,
      },
    ])
  })
})
