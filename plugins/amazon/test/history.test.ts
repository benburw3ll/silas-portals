// The walk back through older orders (#1038) with the fake browser playing the owner's: a second
// list page and an older year read in order, as history; the cursor kept over a restart; the end
// at the years asked for and at the list's end; and each run's and each day's pages on a fake
// clock. Invented orders, products and prices only: the hand-written pages under fixtures/pages/
// (served by their address in pages.json) and pages made here in the same shape.
import type { ActionContract, JobContext, PluginContext, PluginDb } from '@silas/sdk'
import { fakeContext, type FakeContextOptions } from '@silas/sdk/testing'
import { testDb } from '@silas/sdk/testing/db'
import { beforeEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { orderList, overview } from '../contract.ts'
import { DETAILS_PER_RUN, LISTS_PER_RUN, PAGES_PER_DAY } from '../server/history.ts'
import { amazonPlugin } from '../server/index.ts'
import { parseListPager } from '../server/pages.ts'
import { fixture } from './fixtures.ts'

const NOW = new Date('2026-03-10T12:00:00.000Z')
const MINUTE = 60_000
const DAY = 86_400_000
const STORE = 'www.amazon.com'
const LIST = `https://${STORE}/your-orders/orders`
const year = (y: number, page: number) =>
  `${LIST}?timeFilter=year-${String(y)}&page=${String(page - 1)}`
const details = (id: string) => `https://${STORE}/your-orders/order-details?orderID=${id}`
const FIRST: Record<string, string> = {
  '113-0000001-0000001': 'order-details-1.html',
  '113-0000002-0000002': 'order-details-2.html',
  '113-0000003-0000003': 'order-details-3.html',
  '113-0000004-0000004': 'order-details-4.html',
}

const made = () =>
  amazonPlugin({
    fetchPicture: () => Promise.resolve(new Response(null, { status: 404 })),
    writeSkeleton: () => Promise.resolve(),
  })
let plugin = made()

const run = async <I extends z.ZodType, O extends z.ZodType>(
  contract: ActionContract<I, O>,
  input: z.input<I>,
  ctx: PluginContext,
): Promise<z.output<O>> => {
  const found = plugin.actions.find((a) => a.contract === contract)
  if (found === undefined) throw new Error(`no action ${contract.name}`)
  return contract.output.parse(await found.run(contract.input.parse(input), ctx))
}

const readJob = async (ctx: PluginContext) => {
  const job = plugin.jobs.find((j) => j.name === 'amazon.readOrders')
  if (job === undefined) throw new Error('no amazon.readOrders')
  const at: JobContext = { ...ctx, scheduledFor: ctx.now() }
  await job.run(at)
}

/** The drawn list's filter, offering 2026 and 2025 besides the last months, one chosen. */
const SELECT = '<option value="months-3" data-ref="example" selected>past 3 months</option>'
const withYears = (chosen: string) =>
  fixture('orders-drawn.html').replace(
    SELECT,
    ['months-3', 'year-2026', 'year-2025']
      .map((v) => `<option value="${v}"${v === chosen ? ' selected' : ''}>${v}</option>`)
      .join(''),
  )

const PAGES = JSON.parse(fixture('pages.json')) as Record<
  string,
  string | { fetched?: string; drawn?: string }
>
/** A page pages.json names for the address, as the dev fake browser serves it. */
const served = (url: string, drawn: boolean): string | null => {
  const entry = PAGES[url]
  const file =
    entry === undefined || typeof entry === 'string' ? entry : drawn ? entry.drawn : entry.fetched
  return file === undefined ? null : fixture(file)
}

/** An order's details page: the first page's own, else order 1's with the id made this one's. */
const detailsOf = (id: string) =>
  fixture(FIRST[id] ?? 'order-details-1.html').replaceAll('113-0000001-0000001', id)

/**
 * The owner's browser: the first page (the last three months) with the years in its filter, 2026's
 * first page the same orders, the pages pages.json names, and every order's details page.
 */
const browser = (
  own: (url: string) => string | null = () => null,
): NonNullable<FakeContextOptions['browser']> => ({
  state: { linked: true, allowed: [STORE], drawn: [STORE] },
  page: (url, how) => {
    const html =
      own(url) ??
      (url === LIST
        ? how.drawn
          ? withYears('months-3')
          : fixture('orders-fetched.html')
        : url === year(2026, 1)
          ? withYears('year-2026')
          : served(url, how.drawn))
    if (html !== null) return { url, html }
    const id = new URL(url).searchParams.get('orderID')
    return id === null
      ? { url, status: 404, html: '<html><body></body></html>' }
      : { url, html: detailsOf(id) }
  },
})

const home = (at: Date, wants: Record<string, unknown> = {}, play = browser()) =>
  fakeContext({ now: at, db, browser: play, wants: { store: 'amazon.com', ...wants } })

const topics = (fake: ReturnType<typeof home>, topic: string) =>
  fake.emitted.filter((e) => e.topic === topic).map((e) => e.payload)

let db: PluginDb
beforeEach(() => {
  plugin = made()
  db = testDb(plugin.migrations)
})

describe('the walk back through older orders', () => {
  it('reads the list’s pager and filter by shape only', () => {
    expect(parseListPager(fixture('orders-history-2.html'))).toEqual({
      name: 'timeFilter',
      filters: ['last30', 'months-3', 'year-2026', 'year-2025'],
      selected: 'year-2026',
      page: 2,
      next: false,
    })
    expect(parseListPager(fixture('orders-drawn.html'))).toMatchObject({ page: 1, next: true })
    // A name or a value of another shape is dropped, never put in an address.
    const odd = fixture('orders-history-2.html')
      .replace('name="timeFilter"', 'name="time filter"')
      .replace('value="last30"', 'value="javascript:alert(1)"')
    expect(parseListPager(odd)).toMatchObject({
      name: null,
      filters: ['months-3', 'year-2026', 'year-2025'],
    })
    expect(parseListPager(fixture('buy-again.html'))).toBeNull()
  })

  it('reads a second page and an older year in order, as history, and goes on after a restart', async () => {
    const fake = home(NOW, { historyYears: 1 })
    await readJob(fake.ctx)
    // The first page, then 2026 from its first page to its last, then 2025.
    expect(fake.drawnReads).toEqual([LIST, year(2026, 1), year(2026, 2), year(2025, 1)])
    const walked = ['31', '32', '33', '34'].map((n) => `113-00000${n}-00000${n}`)
    expect(fake.fetched.filter((u) => u.includes('orderID=113-000003'))).toEqual(
      walked.map(details),
    )
    const held = (await run(orderList, {}, fake.ctx)).orders.filter((o) =>
      o.orderId.startsWith('113-000003'),
    )
    // Order 35, placed more than the one year asked for ago, waits on its page.
    expect(held.map((o) => [o.orderId, o.day, o.status])).toEqual([
      [walked[0], '2026-02-14', 'delivered'],
      [walked[1], '2026-01-20', 'delivered'],
      [walked[2], '2025-11-03', 'delivered'],
      [walked[3], '2025-06-02', 'delivered'],
    ])
    // History: never told as ordered or delivered; one amazon.imported says what it added.
    const told = [...topics(fake, 'amazon.ordered'), ...topics(fake, 'amazon.delivered')]
    expect(JSON.stringify(told)).not.toContain('113-000003')
    expect(topics(fake, 'amazon.imported')).toEqual([
      { added: 8, orders: 4, at: NOW.toISOString() },
      { added: 4, orders: 8, at: NOW.toISOString() },
    ])
    expect((await run(overview, {}, fake.ctx)).source.history).toEqual({
      years: 1,
      backTo: '2025-06-02T12:00:00.000Z',
      reading: false,
    })

    // Core restarts, and the owner asks for two years: the walk goes on from the 2025 page, reads
    // order 35, and ends at the list's end (no older year in the filter).
    plugin = made()
    const later = home(new Date(NOW.getTime() + 60 * MINUTE), { historyYears: 2 })
    await readJob(later.ctx)
    expect(later.drawnReads).toEqual([LIST, year(2025, 1)])
    expect(later.fetched).toEqual([details('113-0000035-0000035')])
    expect(topics(later, 'amazon.ordered')).toEqual([])
    expect((await run(overview, {}, later.ctx)).source.history).toEqual({
      years: 2,
      backTo: '2025-02-14T12:00:00.000Z',
      reading: false,
    })
    // At the list's end even more years read nothing more.
    const after = home(new Date(NOW.getTime() + 120 * MINUTE), { historyYears: 10 })
    await readJob(after.ctx)
    expect(after.drawnReads).toEqual([LIST])
  })

  it('never reads more pages than a run’s, nor the day’s, and goes on the next day', async () => {
    // 2026 has 40 pages of five orders each, all new.
    const idOf = (page: number, k: number) =>
      `114-${String(page).padStart(7, '0')}-${String(k).padStart(7, '0')}`
    const card = (id: string) => `
      <div class="order-card"><ul>
        <li class="order-header__header-list-item">
          <span class="a-text-caps">Order placed</span><span class="a-size-base">February 2, 2026</span>
        </li>
        <li class="order-header__header-list-item"><div class="yohtmlc-order-id">
          <span class="a-color-secondary a-text-caps">Order #</span><span class="a-color-secondary">${id}</span>
        </div></li>
      </ul>
      <div class="delivery-box"><span class="delivery-box__primary-text">Delivered</span>
        <div class="item-box"><div class="yohtmlc-product-title">
          <a href="/dp/B0EXHIST01">Example Rye Crackers 200 g</a>
        </div></div>
      </div></div>`
    const listPage = (page: number) => `<html><body><div class="js-yo-main-content">
      <select id="time-filter" name="timeFilter">
        <option value="year-2026" selected>2026</option><option value="year-2025">2025</option>
      </select>
      ${[1, 2, 3, 4, 5].map((k) => card(idOf(page, k))).join('')}
      <ul class="a-pagination"><li class="a-selected"><a>${String(page)}</a></li>
        ${page < 40 ? '<li class="a-last"><a href="/elsewhere">Next</a></li>' : '<li class="a-disabled a-last">Next</li>'}
      </ul></div></body></html>`
    const play = browser((url) => {
      const q = new URL(url).searchParams
      const page = Number(q.get('page')) + 1
      return q.get('timeFilter') === 'year-2026' && page >= 1 && page <= 40 ? listPage(page) : null
    })
    const walk = (fake: ReturnType<typeof home>) => {
      const lists = fake.drawnReads.filter((u) => u !== LIST).length
      const pages = fake.fetched.filter((u) => u.includes('orderID=114-')).length
      expect(lists).toBeLessThanOrEqual(LISTS_PER_RUN)
      expect(pages).toBeLessThanOrEqual(DETAILS_PER_RUN)
      return lists + pages
    }
    // A run a minute on the same day, until the day's pages are spent.
    let day = 0
    let last = -1
    for (let i = 0; i < 15 && last !== 0; i += 1) {
      const fake = home(new Date(NOW.getTime() + i * MINUTE), {}, play)
      await readJob(fake.ctx)
      last = walk(fake)
      day += last
    }
    expect(last).toBe(0)
    expect(day).toBeLessThanOrEqual(PAGES_PER_DAY)
    expect(day).toBeGreaterThan(PAGES_PER_DAY - DETAILS_PER_RUN - LISTS_PER_RUN)
    // The next day it goes on.
    const tomorrow = home(new Date(NOW.getTime() + DAY), {}, play)
    await readJob(tomorrow.ctx)
    expect(walk(tomorrow)).toBeGreaterThan(0)
    expect((await run(overview, {}, tomorrow.ctx)).source.history).toMatchObject({
      years: 3,
      reading: true,
    })
  })
})
