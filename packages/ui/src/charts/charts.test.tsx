// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BarChart } from './BarChart.tsx'
import { ComboChart } from './ComboChart.tsx'
import { Legend, RangePicker } from './ChartControls.tsx'
import { addDays, dayLabel, daysBetween, shortDate, weekdayIndex, weekStart } from './days.ts'
import { Heatmap, heatmapDays } from './Heatmap.tsx'
import { niceRange, TimeSeries, type ChartPoint } from './TimeSeries.tsx'

afterEach(cleanup)

const series = (n: number, from = '2026-08-01', at = (i: number) => 170 + i * 0.1): ChartPoint[] =>
  Array.from({ length: n }, (_, i) => ({ day: addDays(from, i), value: at(i) }))

describe('days', () => {
  it('counts calendar days without time zones, across months and DST', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
    expect(daysBetween('2026-11-01', '2026-11-08')).toBe(7)
    expect(daysBetween('2026-03-07', '2026-03-09')).toBe(2)
    expect(weekdayIndex('2026-11-02')).toBe(0) // a Monday
    expect(weekdayIndex('2026-11-08')).toBe(6)
    expect(weekStart('2026-11-08')).toBe('2026-11-02')
    expect([shortDate('2026-11-03'), dayLabel('2026-11-03')]).toEqual(['11/3', 'Tue 11/3'])
  })
})

describe('niceRange', () => {
  it("pads by 12% out to whole numbers, and widens a flat series to 2, as v0.1's NiceRange", () => {
    expect(niceRange(170, 180)).toEqual([168, 182])
    expect(niceRange(172.4, 172.4)).toEqual([171, 174])
    expect(niceRange(171.9, 172.6)).toEqual([171, 174])
  })
})

describe('TimeSeries', () => {
  const props = {
    from: '2026-08-01',
    to: '2026-10-29',
    label: 'Weight over 90 days',
    emptyText: 'No weigh-ins yet.',
    singleText: 'One so far.',
  }

  it('says so when there is nothing to draw', () => {
    render(<TimeSeries {...props} points={[]} />)
    expect(screen.getByRole('img', { name: 'Weight over 90 days' }).textContent).toBe(
      'No weigh-ins yet.',
    )
  })

  it('draws a lone point as a dot with a note', () => {
    const { container } = render(<TimeSeries {...props} points={series(1)} />)
    expect(container.querySelectorAll('circle')).toHaveLength(1)
    expect(container.querySelectorAll('polyline')).toHaveLength(0)
    expect(screen.getByRole('img').textContent).toContain('One so far.')
    expect(container.querySelector('circle title')?.textContent).toBe('8/1: 170.0')
  })

  it('draws the series, its average and a dot per point up to 45 points', () => {
    const points = series(40)
    const { container } = render(<TimeSeries {...props} points={points} average={points} />)
    expect(container.querySelectorAll('polyline')).toHaveLength(2)
    expect(container.querySelectorAll('polygon')).toHaveLength(1)
    expect(container.querySelectorAll('circle')).toHaveLength(40)
    // Five value labels and five dates.
    expect([...container.querySelectorAll('text')].map((t) => t.textContent)).toEqual([
      '175',
      '8/1',
      '174',
      '8/23',
      '172',
      '9/14', // day 44.5 rounds to even, as v0.1's [math]::Round does
      '171',
      '10/7',
      '169',
      '10/29',
    ])
  })

  it('drops the dots past 45 points, and keeps gaps as gaps', () => {
    const points = series(90).filter((_, i) => i % 10 !== 3)
    const { container } = render(<TimeSeries {...props} points={points} />)
    expect(container.querySelectorAll('circle')).toHaveLength(0)
    expect(container.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(81)
  })

  it('keeps a flat series inside the chart', () => {
    const { container } = render(
      <TimeSeries {...props} points={series(5, '2026-08-01', () => 172)} />,
    )
    const ys = (container.querySelector('polyline')?.getAttribute('points') ?? '')
      .split(' ')
      .map((p) => Number(p.split(',')[1]))
    expect(new Set(ys).size).toBe(1)
    expect(ys[0]).toBeGreaterThan(0)
    expect(ys[0]).toBeLessThan(132 - 14)
  })
})

describe('BarChart', () => {
  it('draws a bar per value, leaves gaps, and marks the latest', () => {
    const bars = [
      { label: '9/1', value: 175, title: 'Week of 9/1' },
      { label: '9/8', value: null },
      { label: '9/15', value: 173 },
      { label: '9/22', value: 172.5, title: 'Week of 9/22' },
    ]
    const { container } = render(
      <BarChart bars={bars} label="Weekly" emptyText="none" valueText="172.5" labelEvery={2} />,
    )
    const rects = [...container.querySelectorAll('rect')]
    expect(rects).toHaveLength(3)
    expect(rects.at(-1)?.getAttribute('class')).not.toBe(rects[0]?.getAttribute('class'))
    expect(rects[0]?.querySelector('title')?.textContent).toBe('Week of 9/1')
    const labels = [...container.querySelectorAll(':scope svg > g > text, :scope svg > text')]
    expect(labels.map((t) => t.textContent)).toEqual(['176', '174', '172', '9/1', '9/15', '172.5'])
  })

  it('says so when no bar has a value', () => {
    render(
      <BarChart bars={[{ label: 'x', value: null }]} label="Weekly" emptyText="Nothing yet." />,
    )
    expect(screen.getByRole('img').textContent).toBe('Nothing yet.')
  })
})

describe('Heatmap', () => {
  it('lays out whole weeks from Monday up to the last day', () => {
    const days = heatmapDays('2026-11-04', 12) // a Wednesday
    expect(days[0]).toEqual({ day: '2026-08-17', week: 0, weekday: 0 })
    expect(days.at(-1)).toEqual({ day: '2026-11-04', week: 11, weekday: 2 })
    expect(days).toHaveLength(11 * 7 + 3)
  })

  it('fills the marked days and outlines the last one', () => {
    const marked = new Set(['2026-11-03', '2026-11-04'])
    const { container } = render(<Heatmap end="2026-11-04" marked={marked} label="Logged" />)
    const cells = [...container.querySelectorAll('rect')]
    const on = cells.filter((c) => c.querySelector('title')?.textContent.endsWith('- logged'))
    expect(on.map((c) => c.querySelector('title')?.textContent)).toEqual([
      'Tue 11/3 - logged',
      'Wed 11/4 - logged',
    ])
    expect(cells.at(-1)?.getAttribute('class')).toMatch(/today/)
    expect(screen.getByRole('img', { name: 'Logged' }).textContent).toMatch(/^MWF/)
  })
})

describe('Legend and RangePicker', () => {
  it('name each series, and press one range at a time', async () => {
    render(<Legend items={['daily', '7d avg']} />)
    expect(screen.getByText('7d avg').textContent).toBe('7d avg')

    const onChange = vi.fn()
    render(<RangePicker options={['30d', '90d']} value="90d" onChange={onChange} label="Range" />)
    expect(screen.getByRole('button', { name: '90d' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '30d' }).getAttribute('aria-pressed')).toBe('false')
    await userEvent.click(screen.getByRole('button', { name: '30d' }))
    expect(onChange).toHaveBeenCalledWith('30d')
  })
})

describe('ComboChart', () => {
  const props = {
    label: 'Recovery and strain',
    emptyText: 'No history yet',
    barMax: 100,
    barTicks: [0, 50, 100],
    lineMax: 21,
    lineTicks: [0, 7, 14, 21],
  }

  it('says so when no day has a value', () => {
    render(<ComboChart {...props} days={[{ label: 'Mon', bar: null, line: null }]} />)
    expect(screen.getByRole('img', { name: 'Recovery and strain' }).textContent).toBe(
      'No history yet',
    )
  })

  it('draws zone-coloured bars with their value inside, and the line over them', () => {
    const { container } = render(
      <ComboChart
        {...props}
        slots={7}
        days={[
          { label: 'Mon', bar: 80, tone: 'good', line: 12.2, title: 'Mon: 80, 12.2' },
          { label: 'Tue', bar: 5, tone: 'bad', line: null },
          { label: 'Wed', bar: null, line: 7 },
        ]}
      />,
    )
    const bars = [...container.querySelectorAll('rect')]
    expect(bars.map((b) => b.getAttribute('style'))).toEqual([
      'fill: var(--wb-tone-good);',
      'fill: var(--wb-tone-bad);',
    ])
    expect(bars[0]?.querySelector('title')?.textContent).toBe('Mon: 80, 12.2')
    // A tall bar carries its value; a short one doesn't.
    const texts = [...container.querySelectorAll('text')].map((t) => t.textContent)
    expect(texts).toContain('80')
    expect(texts).not.toContain('5')
    // A short history keeps the newest day on the right: three days in the last of 7 slots.
    const width = 282 - 24 - 20
    expect(Number(container.querySelectorAll('circle')[1]?.getAttribute('cx'))).toBeCloseTo(
      24 + (width / 7) * 6.5,
    )
    expect(container.querySelector('polyline')?.getAttribute('points')?.split(' ')).toHaveLength(2)
  })
})
