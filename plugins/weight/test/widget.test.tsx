// @vitest-environment jsdom
// The Weight widget against a mock core, with synthetic data.
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext } from '@silas/ui'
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

/** jsdom lays nothing out: a ResizeObserver that reports one width for every box it watches. */
function boxesMeasure(width: number) {
  class Measuring {
    readonly #report: ResizeObserverCallback
    constructor(report: ResizeObserverCallback) {
      this.#report = report
    }
    observe(target: Element) {
      const entry = { target, contentRect: { width } } as ResizeObserverEntry
      queueMicrotask(() => {
        this.#report([entry], this as unknown as ResizeObserver)
      })
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Measuring)
}

/** Every width an element under `root` sets itself, as an attribute or an inline style. */
function setWidths(root: HTMLElement): number[] {
  return [...root.querySelectorAll<HTMLElement | SVGElement>('*')].flatMap((el) => {
    const own = el.getAttribute('width')
    const styled = /(?:^|;)\s*width:\s*(\d+)px/.exec(el.getAttribute('style') ?? '')?.[1]
    return [own, styled].filter((w): w is string => w !== null && w !== undefined).map(Number)
  })
}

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

function show(mock: MockCore) {
  client = mock.client({ plugin: 'weight' })
  return render(
    <CoreProvider client={client}>
      <Widget />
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
    await screen.findByText('No weigh-in today')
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

  it('says when today was weighed', async () => {
    const today = { weight: 123.4, loggedAt: '2026-03-05T13:10:00.000Z' }
    show(new MockCore().handle(dashboard, () => data({ todayEntry: today })))
    await screen.findByText(/^Weighed today at /)
  })

  it('sets no width wider than the column', async () => {
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('No weigh-in today')
    // jsdom has no layout, so the check is on the widths the widget sets itself.
    const widths = setWidths(container)
    expect(widths.length).toBeGreaterThan(0)
    expect(Math.max(...widths)).toBeLessThanOrEqual(340)
  })

  it("draws its charts as wide as the body's box: the console's pane, a kept window, the page (#750)", async () => {
    // The pane at full width: 655 less the wrapper's 20 px padding each side.
    boxesMeasure(615)
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('No weigh-in today')
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days/ })
    await waitFor(() => {
      expect(spark.getAttribute('width')).toBe('575')
    })
    // The sparkline takes the box less the axis column; the folded charts the box less the card.
    expect(spark.getAttribute('viewBox')).toBe('0 0 575 56')
    const daily = screen.getByRole('img', { name: 'Daily weight over 90d', hidden: true })
    expect(daily.getAttribute('width')).toBe('585')
    const weekly = screen.getByRole('img', { name: 'Weekly averages over 12 weeks', hidden: true })
    expect(weekly.getAttribute('width')).toBe('585')
    // Nothing is set wider than the box, and the frame keeps the column's width for its window.
    expect(Math.max(...setWidths(container))).toBeLessThanOrEqual(615)
    expect(
      container.querySelector('[data-wb-family="glass"] > * > [style="width: 340px;"]'),
    ).not.toBeNull()
  })

  it("folds to today's weight and the 7-day change, with no chart", async () => {
    const today = { weight: 123.4, loggedAt: '2026-03-05T13:10:00.000Z' }
    client = new MockCore()
      .handle(dashboard, () => data({ todayEntry: today }))
      .client({ plugin: 'weight' })
    const { container } = render(
      <CoreProvider client={client}>
        <WidgetCompactContext.Provider
          value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
        >
          <Widget />
        </WidgetCompactContext.Provider>
      </CoreProvider>,
    )
    await screen.findByText('123.4 lb')
    expect(screen.getByText('−0.8 lb in 7 days')).toBeTruthy()
    expect(container.querySelector('[data-wb-body]')).toBeNull()
    expect(container.querySelector('svg')).toBeNull()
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
    await userEvent.type(box, '178,64')
    await userEvent.click(screen.getByRole('button', { name: 'Log' }))
    expect(screen.getByText("Replace today's 179.4 with 178.6?")).toBeTruthy()
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await screen.findByText('Saved 178.6 lbs')
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([
      { action: 'weight.log', input: { weight: 178.6 } },
    ])
  })
})
