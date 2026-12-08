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
import { Dashboard, dashboard, log, setGoal } from '../contract.ts'
import { weightTrend } from '../glance.ts'
import Widget, { cards, compactLine } from '../ui/index.tsx'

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
    avg7: { weight: 179.6, n: 2 },
    goal: null,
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
  it('draws its stats over one sparkline in glass at the column width', async () => {
    const { container } = show(new MockCore().handle(dashboard, () => data()))
    // Not weighed yet today: how old the last weigh-in is, in no tone (#1434).
    const line = await screen.findByText('Last weighed yesterday')
    expect(line.getAttribute('style')).toBeNull()
    expect(container.querySelector('[data-wb-family="glass"]')).not.toBeNull()
    expect(
      container.querySelector('[data-wb-family="glass"] > * > [style="width: 340px;"]'),
    ).not.toBeNull()
    const regions = ['Current', '7-day average', 'Goal', 'Change 7d', 'Since start']
    for (const name of regions) expect(screen.getByRole('region', { name })).toBeTruthy()
    // A stat with no value yet is not drawn (#1434): no 30-day change here.
    expect(screen.queryByRole('region', { name: 'Change 30d' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Current' }).textContent).toContain('179.2')
    expect(screen.getByRole('region', { name: '7-day average' }).textContent).toBe(
      '7-day average179.6lbsof 2 weigh-ins',
    )
    expect(screen.getByRole('region', { name: 'Goal' }).textContent).toBe('GoalSet--no goal yet')
    // With no goal, a change is no news either way: no tone.
    expect(screen.getByText('−0.8').getAttribute('style') ?? '').not.toContain('--wb-tone')
    // The captions' dates and numbers are in the number face (#751), their words are not.
    const nums = (name: string) =>
      [...screen.getByRole('region', { name }).querySelectorAll('[class*="_num_"]')].map(
        (n) => n.textContent,
      )
    expect(screen.getByRole('region', { name: 'Current' }).textContent).toContain(
      'last weighed Wed 3/4',
    )
    expect(nums('Current')).toEqual(['3/4'])
    expect(screen.getByRole('region', { name: 'Change 7d' }).textContent).toContain(
      'vs 180.0 on 2/28',
    )
    expect(nums('Change 7d')).toEqual(['180.0', '2/28'])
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
      // Yesterday's weight is never read as today's (#1434).
      change: 'last weighed yesterday',
    })
    // Weighed today, the 30-day change; none across a gap.
    const weighed = {
      current: { date: TODAY, weight: 178.8 },
      change30: { delta: -2.2, from: { date: '2026-02-03', weight: 181 } },
    }
    expect(weightTrend(Dashboard.parse(data(weighed))).change).toBe('−2.2 lb in 30 days')
    expect(weightTrend(Dashboard.parse(data({ ...weighed, change30: null }))).change).toBe('')
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days/ })
    expect(spark.getAttribute('aria-label')).toBe('Weight, last 30 days, from 181.0 to 179.2 lbs')
    // The old panel's charts are folded under "More", closed by default.
    const more = container.querySelector('details')
    expect(more?.open).toBe(false)
    expect(more?.querySelector('summary')?.textContent).toBe('More')
    expect(screen.getByRole('img', { name: 'Daily weight over 90d', hidden: true })).toBeTruthy()
  })

  it('shows only the goal and an empty line when there are no weigh-ins', async () => {
    const empty = data({
      series: [],
      current: null,
      avg7: null,
      change7: null,
      change30: null,
      sinceStart: null,
      streak: 0,
      logged: { days: 0, of: 81 },
    })
    const { container } = show(new MockCore().handle(dashboard, () => empty))
    await screen.findByText('Log your first weigh-in below')
    // No stat has a value yet, so none is drawn but the goal's, which holds Set (#1434).
    for (const name of ['Current', '7-day average', 'Change 7d', 'Change 30d', 'Since start']) {
      expect(screen.queryByRole('region', { name })).toBeNull()
    }
    expect(screen.getByRole('region', { name: 'Goal' }).textContent).toBe('GoalSet--no goal yet')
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
    await screen.findByText('Last weighed yesterday')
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
    await screen.findByText('Last weighed yesterday')
    const spark = screen.getByRole('img', { name: /^Weight, last 30 days/ })
    expect(spark.getAttribute('width')).toBe('600')
    expect(spark.getAttribute('viewBox')).toBe('0 0 600 56')
    for (const name of ['Daily weight over 90d', 'Weekly averages over 12 weeks']) {
      const chart = screen.getByRole('img', { name, hidden: true })
      expect(chart.getAttribute('width')).toBe('600')
      expect(chart.getAttribute('viewBox')).toMatch(/^0 0 600 /)
    }
  })

  it('grown, sets the stats in rows of three over the daily chart, with the history as a table', async () => {
    const { container } = show(
      new MockCore().handle(dashboard, () => data()),
      { grown: true },
    )
    await screen.findByText('Last weighed yesterday')
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    const stats = container.querySelector<HTMLElement>('[data-weight-tiles]')
    expect(stats?.style.gridTemplateColumns).toBe('repeat(3, minmax(0, 1fr))')
    for (const name of ['Current', '7-day average', 'Goal', 'Change 7d', 'Since start']) {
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
        streak: 1,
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
    const blue = screen.getByRole('button', { name: 'Log' }).className
    await userEvent.click(screen.getByRole('button', { name: 'Log' }))
    expect(screen.getByText("Replace today's 179.4 with 178.6?")).toBeTruthy()
    // While it asks, Replace takes Log's primary class and Log gives it up (#893).
    expect(screen.getByRole('button', { name: 'Replace' }).className).toBe(blue)
    expect(screen.getByRole('button', { name: 'Log' }).className).not.toBe(blue)
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([])

    await userEvent.click(screen.getByRole('button', { name: 'Replace' }))
    await screen.findByText('Saved 178.6 lbs')
    expect(mock.calls.filter((c) => c.action === 'weight.log')).toEqual([
      { action: 'weight.log', input: { weight: 178.6 } },
    ])
  })

  it('sets the goal in its tile, says how far the average is from it, and clears it', async () => {
    let goal: z.input<typeof Dashboard>['goal'] = null
    const mock = new MockCore()
      .handle(dashboard, () => data({ goal }))
      .handle(setGoal, ({ weight }) => {
        goal = weight === null ? null : { weight, toGo: 4.6, reached: false }
        return { unit: 'lb' as const, goal: weight }
      })
    show(mock)
    const tile = () => screen.getByRole('region', { name: 'Goal' })
    await userEvent.click(await screen.findByRole('button', { name: 'Set' }))
    const box = screen.getByLabelText('Goal weight in lbs')
    await userEvent.type(box, '20')
    await userEvent.click(within(tile()).getByRole('button', { name: 'Save' }))
    expect(within(tile()).getByText('Between 50 and 700 lbs.')).toBeTruthy()
    expect(mock.calls.filter((c) => c.action === 'weight.setGoal')).toEqual([])

    await userEvent.clear(box)
    await userEvent.type(box, '175')
    await userEvent.click(within(tile()).getByRole('button', { name: 'Save' }))
    await within(tile()).findByText('Change')
    expect(tile().textContent).toBe('GoalChange175.0lbs4.6 lbs to go')

    await userEvent.click(within(tile()).getByRole('button', { name: 'Change' }))
    await userEvent.click(within(tile()).getByRole('button', { name: 'Clear' }))
    await within(tile()).findByText('no goal yet')
    expect(mock.calls.filter((c) => c.action === 'weight.setGoal').map((c) => c.input)).toEqual([
      { weight: 175 },
      { weight: null },
    ])
  })

  it('the Weigh-in and goal tile shows today, the 7-day average, the goal and what is left', async () => {
    const Tile = cards.goal
    const draw = (d: z.input<typeof Dashboard>) => {
      client = new MockCore().handle(dashboard, () => d).client({ plugin: 'weight' })
      return render(
        <CoreProvider client={client}>
          <Tile />
        </CoreProvider>,
      )
    }
    const first = draw(data({ goal: { weight: 175, toGo: 4.6, reached: false } }))
    // No weigh-in today: its place reads "--", and nothing on the tile is coloured.
    const tile = await screen.findByRole('button', { name: /Today/ })
    expect(tile.textContent).toBe('--Today179.67-day avg175.0Goal4.6lbs to go')
    expect(tile.innerHTML).not.toContain('--wb-tone')
    first.unmount()
    client?.close()

    // Weighed, at the goal, and no average yet reads "--" rather than a made-up number.
    draw(
      data({
        todayEntry: { weight: 175, loggedAt: null },
        avg7: null,
        goal: { weight: 175, toGo: 0, reached: true },
      }),
    )
    const weighed = await screen.findByRole('button', { name: /Today/ })
    expect(weighed.textContent).toBe('175.0Today--7-day avg175.0Goal0.0At goal')
  })

  it('colours a change by the goal, never warns for a direction, and says how old a weight is (#1434)', async () => {
    const todayEntry = { weight: 179.2, loggedAt: null }
    const up = { delta: 0.8, from: { date: '2026-02-28', weight: 178.4 } }
    const down = { delta: -0.8, from: { date: '2026-02-28', weight: 180 } }
    const goal = (toward: 'up' | 'down') => ({ weight: 185, toGo: 5, reached: false, toward })
    const line = (o: Partial<z.input<typeof Dashboard>>) =>
      compactLine(Dashboard.parse(data({ todayEntry, ...o })), false, false)
    // A gain toward a goal set from below, a loss toward one set from above: good.
    expect(line({ change7: up, goal: goal('up') })).toEqual({
      value: '179.2 lb',
      state: '+0.8 lb in 7 days',
      tone: 'good',
    })
    expect(line({ change7: down, goal: goal('down') }).tone).toBe('good')
    // Away from the goal, or with none: neutral, never a warning.
    expect(line({ change7: up, goal: goal('down') }).tone).toBe('neutral')
    expect(line({ change7: up, goal: null }).tone).toBe('neutral')
    expect(line({ change7: down, goal: null }).tone).toBe('neutral')
    // A gap leaves no change, and nothing says "in 7 days".
    expect(line({ change7: null }).state).toBe('Need 7+ days for a change')
    // Not weighed today: the last weight and its age, in no tone.
    const old = { todayEntry: null, current: { date: '2026-02-24', weight: 180.2 } }
    expect(line(old)).toEqual({
      value: '180.2 lb',
      state: 'last weighed 9 days ago',
      tone: 'neutral',
    })
    expect(line({ todayEntry: null }).state).toBe('last weighed yesterday')
    expect(line({ todayEntry: null, current: { date: '2026-03-02', weight: 180 } }).state).toBe(
      'last weighed Mon',
    )

    // The same rule on the body's change tile.
    show(new MockCore().handle(dashboard, () => data({ change7: up, goal: goal('up') })))
    const gain = await screen.findByText('+0.8')
    expect(gain.getAttribute('style')).toContain('--wb-tone-good-to')
  })
})
