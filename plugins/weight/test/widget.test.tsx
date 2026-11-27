// @vitest-environment jsdom
// The Weight widget against a mock core, with synthetic data.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { Dashboard, dashboard, log } from '../contract.ts'
import { weightTrend } from '../glance.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
  vi.unstubAllGlobals()
})

const TODAY = '2026-03-05'
function data(overrides: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return {
    unit: 'lb',
    today: TODAY,
    todayEntry: null,
    series: [
      { date: '2026-02-20', weight: 181, avg7: 181 },
      { date: '2026-02-28', weight: 180, avg7: 180 },
      { date: '2026-03-04', weight: 179.2, avg7: 179.6 },
    ],
    current: { date: '2026-03-04', weight: 179.2 },
    change7: { delta: -0.8, from: { date: '2026-02-28', weight: 180 } },
    change30: null,
    sinceStart: { delta: -1.8, from: { date: '2026-02-20', weight: 181 } },
    weeks: Array.from({ length: 12 }, (_, i) => ({
      start: `2026-0${i < 9 ? '1' : '2'}-0${String((i % 9) + 1)}`,
      avg: i === 11 ? 179.2 : null,
      n: i === 11 ? 1 : 0,
    })),
    streak: 2,
    logged: { days: 3, of: 81 },
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

function show(mock: MockCore, { grown = false }: { grown?: boolean } = {}) {
  client = mock.client({ plugin: 'weight' })
  return render(
    <CoreProvider client={client}>
      <WidgetPageContext.Provider value={{ page: grown }}>
        <Widget />
      </WidgetPageContext.Provider>
    </CoreProvider>,
  )
}

describe('the Weight widget', () => {
  it('draws four stats over one sparkline in glass at the column width', async () => {
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('No weigh-in today')
    expect(container.querySelector('[data-wb-family="glass"]')).not.toBeNull()
    expect(
      container.querySelector('[data-wb-family="glass"] > * > [style="width: 340px;"]'),
    ).not.toBeNull()
    const regions = ['Current', 'Change 7d', 'Change 30d', 'Since start']
    for (const name of regions) expect(screen.getByRole('region', { name })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Current' }).textContent).toContain('179.2')
    // A change below zero is good news: the value is in the good tone.
    const down = screen.getByText('−0.8')
    expect(down.getAttribute('style')).toContain('--wb-tone-good-to')
    expect(screen.getByRole('region', { name: 'Change 30d' }).textContent).toContain(
      'need 30+ days',
    )
    // The captions' dates and numbers are in the number face (#751), their words are not.
    const nums = (name: string) =>
      [...screen.getByRole('region', { name }).querySelectorAll('[class*="_num_"]')].map(
        (n) => n.textContent,
      )
    expect(screen.getByRole('region', { name: 'Current' }).textContent).toContain('as of Wed 3/4')
    expect(nums('Current')).toEqual(['3/4'])
    expect(screen.getByRole('region', { name: 'Change 7d' }).textContent).toContain(
      'vs 180.0 on 2/28',
    )
    expect(nums('Change 7d')).toEqual(['180.0', '2/28'])
    expect(nums('Change 30d')).toEqual(['30+'])
    expect(screen.getAllByRole('img', { name: /^Weight, last 30 days/ })).toHaveLength(1)
    // The high over the low at the line's left, its first and last days under it.
    const axis = [...(container.querySelector('figure > div > div')?.children ?? [])]
    expect(axis.map((el) => el.textContent)).toEqual(['181.0', '179.2'])
    const days = [...(container.querySelector('figcaption')?.children ?? [])]
    expect(days.map((el) => el.textContent)).toEqual(['2/20', '3/4'])
    // The scene's trend view (#388) is the same points the sparkline draws.
    const trend = weightTrend(Dashboard.parse(data()))
    expect(trend).toEqual({
      points: [
        { at: '2026-02-20', value: 181 },
        { at: '2026-02-28', value: 180 },
        { at: '2026-03-04', value: 179.2 },
      ],
      value: '179.2 lb',
      change: '',
    })
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days/ })
    expect(spark.getAttribute('aria-label')).toBe('Weight, last 30 days, from 181.0 to 179.2 lbs')
    // The old panel's charts are folded under "More", closed by default.
    const more = container.querySelector('details')
    expect(more?.open).toBe(false)
    expect(more?.querySelector('summary')?.textContent).toBe('More')
    expect(screen.getByRole('img', { name: 'Daily weight over 90d', hidden: true })).toBeTruthy()
  })

  it('shows "--" with the reasons and an empty line when there are no weigh-ins', async () => {
    const empty = data({
      series: [],
      current: null,
      change7: null,
      change30: null,
      sinceStart: null,
      streak: 0,
      logged: { days: 0, of: 81 },
    })
    const { container } = show(new MockCore().handle(dashboard, () => empty))
    await screen.findByText('Log your first weigh-in below')
    for (const name of ['Current', 'Change 7d', 'Change 30d', 'Since start']) {
      const tile = screen.getByRole('region', { name }).textContent
      expect(tile).toContain('--')
      expect(tile).toContain('no data yet')
    }
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days: not enough/ })
    expect(spark.querySelector('line')).not.toBeNull()
    expect(spark.querySelector('polyline')).toBeNull()
    // With no weigh-ins the dates are the 30-day window's ends.
    const days = [...(container.querySelector('figcaption')?.children ?? [])]
    expect(days.map((el) => el.textContent)).toEqual(['2/4', '3/5'])
  })

  it('says when today was weighed, on the owner’s clock', async () => {
    const today = { weight: 123.4, loggedAt: '2026-03-05T13:10:00.000Z' }
    const mock = new MockCore().handle(dashboard, () => data({ todayEntry: today }))
    mock.owner = { ...mock.owner, timeZone: 'Asia/Tokyo' }
    show(mock)
    await screen.findByText('Weighed today at 10:10 PM')
  })

  it('sets no width wider than the column', async () => {
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('No weigh-in today')
    // jsdom has no layout, so the check is on the widths the widget sets itself.
    const widths = [...container.querySelectorAll<HTMLElement | SVGElement>('*')].flatMap((el) => {
      const own = el.getAttribute('width')
      const styled = /(?:^|;)\s*width:\s*(\d+)px/.exec(el.getAttribute('style') ?? '')?.[1]
      return [own, styled].filter((w): w is string => w !== null && w !== undefined).map(Number)
    })
    expect(widths.length).toBeGreaterThan(0)
    expect(Math.max(...widths)).toBeLessThanOrEqual(340)
  })

  it('draws each chart at the width of its box, as wide as the console’s pane (#750)', async () => {
    // jsdom has no layout: an observer that reports every box 600 px wide stands in for the pane.
    class PaneWide {
      readonly #report: ResizeObserverCallback
      constructor(report: ResizeObserverCallback) {
        this.#report = report
      }
      observe(target: Element) {
        const entry = { target, contentRect: { width: 600 } } as unknown as ResizeObserverEntry
        this.#report([entry], this)
      }
      unobserve() {
        return undefined
      }
      disconnect() {
        return undefined
      }
    }
    vi.stubGlobal('ResizeObserver', PaneWide)
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('No weigh-in today')
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days/ })
    expect(spark.getAttribute('width')).toBe('600')
    expect(spark.getAttribute('viewBox')).toBe('0 0 600 56')
    for (const name of ['Daily weight over 90d', 'Weekly averages over 12 weeks']) {
      const chart = screen.getByRole('img', { name, hidden: true })
      expect(chart.getAttribute('width')).toBe('600')
      expect(chart.getAttribute('viewBox')).toMatch(/^0 0 600 /)
    }
  })

  it('grown, sets the stats in one row over the daily chart, with the history as a table', async () => {
    const { container } = show(
      new MockCore().handle(dashboard, () => data()),
      { grown: true },
    )
    await screen.findByText('No weigh-in today')
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    const stats = container.querySelector<HTMLElement>('[data-weight-tiles]')
    expect(stats?.style.gridTemplateColumns).toBe('repeat(4, minmax(0, 1fr))')
    for (const name of ['Current', 'Change 7d', 'Change 30d', 'Since start']) {
      expect(stats?.contains(screen.getByRole('region', { name }))).toBe(true)
    }
    // Nothing folded: the daily chart is the chart, taller than More's, and no sparkline.
    expect(container.querySelector('details')).toBeNull()
    expect(screen.queryByRole('img', { name: /^Weight, last 30 days/ })).toBeNull()
    const chart = screen.getByRole('img', { name: 'Daily weight over 30d' })
    expect(Number(chart.getAttribute('height'))).toBeGreaterThan(120)

    // The range's weigh-ins, newest first, each with its change from the one before.
    const table = screen.getByRole('table', { name: 'Weigh-ins over 30d' })
    expect(
      within(table)
        .getAllByRole('row')
        .map((r) => r.textContent),
    ).toEqual([
      'DateWeightChange',
      'Wed 3/4179.2 lbs−0.8',
      'Sat 2/28180.0 lbs−1.0',
      'Fri 2/20181.0 lbs--',
    ])
    // Its dates and numbers are in the number face.
    const nums = [...table.querySelectorAll('[class*="_num_"]')].map((n) => n.textContent)
    expect(nums.slice(0, 3)).toEqual(['3/4', '179.2', '−0.8'])
    // The weekly averages and the heatmap lie open beside it.
    expect(screen.getByRole('img', { name: 'Weekly averages over 12 weeks' })).toBeTruthy()
    expect(screen.getByRole('region', { name: 'Logging consistency' })).toBeTruthy()

    // One range rules the chart and the table.
    await userEvent.click(screen.getByRole('button', { name: '90d' }))
    expect(screen.getByRole('img', { name: 'Daily weight over 90d' })).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Weigh-ins over 90d' })).toBeTruthy()
  })

  it("logs a weigh-in, asking before replacing today's", async () => {
    const today = { weight: 179.4, loggedAt: '2026-03-05T13:10:00.000Z' }
    const mock = new MockCore()
      .handle(dashboard, () => data({ todayEntry: today }))
      .handle(log, ({ weight }) => ({
        unit: 'lb' as const,
        saved: { date: TODAY, weight },
        replaced: 179.4,
      }))
    show(mock)
    const box = await screen.findByLabelText('Weight in lbs')
    await userEvent.type(box, '30')
    await userEvent.click(screen.getByRole('button', { name: 'Log' }))
    expect(screen.getByText('Enter a weight between 50 and 700 lbs.')).toBeTruthy()

    await userEvent.clear(box)
    // Typing again clears the last answer (#893).
    expect(screen.queryByText('Enter a weight between 50 and 700 lbs.')).toBeNull()
    await userEvent.type(box, '178,64')
    const gold = screen.getByRole('button', { name: 'Log' }).className
    await userEvent.click(screen.getByRole('button', { name: 'Log' }))
    expect(screen.getByText("Replace today's 179.4 with 178.6?")).toBeTruthy()
    // While it asks, Replace takes Log's primary class and Log gives it up (#893).
    expect(screen.getByRole('button', { name: 'Replace' }).className).toBe(gold)
    expect(screen.getByRole('button', { name: 'Log' }).className).not.toBe(gold)
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await screen.findByText('Saved 178.6 lbs')
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([
      { action: 'weight.log', input: { weight: 178.6 } },
    ])
  })
})
