// @vitest-environment jsdom
// The sober counter in the widget: the card above the habits (start, the clock, reset, the
// next-day question), its graphs and history, the grown console's right column, and the console
// tile. A mock core with invented counters; the window's clock is pinned.
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { SlotCardContext, WidgetPageContext } from '@silas/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  answerSober,
  dashboard,
  history,
  resetSober,
  soberBoard,
  startSober,
  type SoberCounter,
} from '../contract.ts'
import {
  nextMilestone,
  patternLines,
  resetsByWeekday,
  soberStats,
  spanMinutes,
  type SoberSpan,
} from '../sober.ts'
import Widget, { cards } from '../ui/index.tsx'
import { localInput } from '../ui/sober.tsx'

/** 10:00 AM on Tuesday 3 March in the test owner's zone. */
const NOW = new Date('2026-03-03T15:00:00.000Z')
const TODAY = '2026-03-03'
/** The owner's zone, which the words of a time follow; a date field shows the window's own. */
const ZONE = 'America/New_York'

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

type Counter = z.input<typeof SoberCounter> & {
  streaks: {
    id: string
    startedAt: string
    startDay: string
    endedAt: string | null
    endDay: string | null
    minutes: number
  }[]
}

const span = (from: string, to: string | null): SoberSpan => ({
  startedAt: `${from}T15:00:00.000Z`,
  startDay: from,
  endedAt: to === null ? null : `${to}T23:30:00.000Z`,
  endDay: to,
})

/** A counter as core gives it, worked out from its streaks the way the server does. */
function counter(
  spans: SoberSpan[],
  state: Counter['state'],
  more: Partial<Counter> = {},
): Counter {
  const open = spans.at(-1)
  const prev = spans.at(-2)
  if (open === undefined) throw new Error('a counter has a streak')
  const minutes = spanMinutes(open, NOW)
  const stats = soberStats(spans, NOW, TODAY)
  const byWeekday = resetsByWeekday(spans)
  const byHour = Array.from({ length: 24 }, (_, h) => (h === 18 ? stats.resets : 0))
  const next = nextMilestone(minutes)
  return {
    id: 'cccc0001',
    name: 'Sober',
    state,
    since: open.startedAt,
    sinceDay: open.startDay,
    minutes,
    lastResetAt: prev?.endedAt ?? null,
    lastStreakMinutes: prev === undefined ? null : spanMinutes(prev, NOW),
    undoable: false,
    next: {
      days: next.days,
      label: next.label,
      minutesLeft: next.minutesLeft,
      at: new Date(Date.parse(open.startedAt) + next.days * 86_400_000).toISOString(),
    },
    stats,
    byWeekday,
    byHour,
    patterns: patternLines({ stats, byWeekday, byHour, currentMinutes: minutes }),
    streaks: spans.map((s, i) => ({ id: `s${String(i)}`, ...s, minutes: spanMinutes(s, NOW) })),
    ...more,
  }
}

/** Twelve days sober after four streaks that ended in the evening, three of them on Fridays. */
const RUNNING = counter(
  [
    span('2026-01-01', '2026-01-09'),
    span('2026-01-09', '2026-01-16'),
    span('2026-01-16', '2026-01-24'),
    span('2026-01-24', '2026-02-06'),
    span('2026-02-19', null),
  ],
  'sober',
)
/** Reset yesterday evening, and not answered yet. */
const ASKING = counter(
  [
    span('2026-02-01', '2026-03-02'),
    { ...span('2026-03-02', null), startedAt: '2026-03-02T23:30:00.000Z' },
  ],
  'asking',
  { undoable: true },
)

function mount(counters: Counter[], view: 'pane' | 'page' | 'card' = 'pane') {
  const calls: { action: string; input: unknown }[] = []
  const done = (c: Counter) => ({ counter: c, message: 'Done.' })
  const mock = new MockCore()
    .handle(dashboard, () => ({ today: TODAY, habits: [], updatedAt: NOW.toISOString() }))
    .handle(history, () => ({ from: TODAY, to: TODAY, habits: [] }))
    .handle(soberBoard, () => ({ today: TODAY, asOf: NOW.toISOString(), counters }))
    .handle(startSober, (input) => {
      calls.push({ action: 'start', input })
      return done(RUNNING)
    })
    .handle(resetSober, (input) => {
      calls.push({ action: 'reset', input })
      return done(RUNNING)
    })
    .handle(answerSober, (input) => {
      calls.push({ action: 'answer', input })
      return done(RUNNING)
    })
  mock.owner = { ...mock.owner, timeZone: ZONE }
  client = mock.client({ plugin: 'quit-that' })
  const expand = vi.fn()
  const Card = cards.sober
  render(
    <CoreProvider client={client}>
      {view === 'card' ? (
        <SlotCardContext.Provider value={{ expand }}>
          <Card />
        </SlotCardContext.Provider>
      ) : (
        <WidgetPageContext.Provider value={{ page: view === 'page', popIn: () => undefined }}>
          <Widget />
        </WidgetPageContext.Provider>
      )}
    </CoreProvider>,
  )
  return { calls, expand }
}

describe('the sober counter above the habits', () => {
  it('starts a counter from now with one press', async () => {
    const { calls } = mount([])
    const start = await screen.findByRole('group', { name: 'Start a sober counter' })
    expect(within(start).getByLabelText('Sober since')).toHaveProperty('value', localInput(NOW))
    await userEvent.click(within(start).getByRole('button', { name: 'Start counting' }))
    // An untouched date is core's own now.
    expect(calls).toEqual([{ action: 'start', input: {} }])
  })

  it('shows the clock, the next milestone and the numbers, and resets after asking once more', async () => {
    const { calls } = mount([RUNNING])
    const card = await screen.findByRole('region', { name: 'Sober counter' })
    expect(within(card).getByTestId('sober-clock').textContent).toBe('12d00h00m00s')
    await waitFor(() => {
      expect(within(card).getByTestId('sober-since').textContent).toBe(
        'Sober since Thu, Feb 19 at 10:00 AM',
      )
    })
    expect(within(card).getByRole('meter', { name: 'Next milestone: 2 weeks' })).toBeTruthy()
    expect(card.textContent).toContain('in 2d')
    expect(card.textContent).toContain('Longest13d')
    expect(card.textContent).toContain('Resets4')

    await userEvent.click(within(card).getByRole('button', { name: 'Reset' }))
    expect(calls).toEqual([])
    const sure = within(card).getByRole('group', { name: 'Reset the counter' })
    expect(sure.textContent).toContain('This streak of 12d ends')
    await userEvent.click(within(sure).getByRole('button', { name: 'Yes, reset' }))
    expect(calls).toEqual([{ action: 'reset', input: { counter: 'cccc0001' } }])
  })

  it('opens the patterns, the numbers, the days and the history under the card', async () => {
    mount([RUNNING])
    const card = await screen.findByRole('region', { name: 'Sober counter' })
    expect(screen.queryByTestId('sober-details')).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: 'Graphs and history' }))
    const details = within(card).getByTestId('sober-details')
    expect(
      within(details)
        .getAllByRole('listitem')
        .map((li) => li.textContent)
        .slice(0, 2),
    ).toEqual([
      'Most resets fall on Fridays: 3 of 4.',
      '4 of 4 resets came in the evening, between 6 PM and 12 AM.',
    ])
    // Twelve weeks of days: a reset is its own colour, and the days before the lapse ended too.
    const days = details.querySelectorAll('rect[data-day]')
    expect(days).toHaveLength(84)
    expect(details.querySelector('rect[data-day="2026-02-06"]')?.getAttribute('data-kind')).toBe(
      'reset',
    )
    expect(details.querySelector('rect[data-day="2026-02-10"]')?.getAttribute('data-kind')).toBe(
      'lapse',
    )
    expect(details.querySelector('rect[data-day="2026-03-01"]')?.getAttribute('data-kind')).toBe(
      'sober',
    )
    const past = within(details).getByRole('list', { name: 'Streaks, newest first' })
    expect(within(past).getAllByRole('listitem')[0]?.textContent).toBe(
      'Thu, Feb 19 to now · running12d',
    )
    expect(within(details).getByLabelText('Sober date')).toHaveProperty(
      'value',
      localInput(new Date(RUNNING.since)),
    )
  })

  it('asks the day after a reset, and "No" answers that the owner is sober', async () => {
    const { calls } = mount([ASKING])
    const ask = await screen.findByRole('group', { name: 'Still not sober?' })
    await waitFor(() => {
      expect(ask.textContent).toContain('You reset the counter yesterday at 6:30 PM.')
    })
    expect(within(ask).getByRole('button', { name: 'Yes, still not sober' })).toBeTruthy()
    // No Reset while it asks; the reset can still be taken back.
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Undo the reset' })).toBeTruthy()
    await userEvent.click(within(ask).getByRole('button', { name: "No, I'm sober" }))
    expect(calls).toEqual([{ action: 'answer', input: { counter: 'cccc0001', sober: true } }])
  })

  it('grown, the counter’s graphs take the right column', async () => {
    mount([RUNNING], 'page')
    const board = await screen.findByTestId('sober-board')
    const body = screen.getByTestId('quit-that-body')
    expect(body.children[1]?.contains(board)).toBe(true)
    expect(within(board).getByRole('region', { name: 'Patterns' })).toBeTruthy()
    expect(within(board).getByRole('region', { name: 'Last 12 weeks' })).toBeTruthy()
    expect(screen.queryByTestId('graphs-board')).toBeNull()
    // Pressed again, the habits' graphs take it back.
    await userEvent.click(screen.getByRole('button', { name: 'Graphs and history' }))
    expect(await screen.findByTestId('graphs-board')).toBeTruthy()
    expect(screen.queryByTestId('sober-board')).toBeNull()
  })
})

describe('the console tile', () => {
  it('shows the clock, the next milestone and the numbers, and opens the body on a press', async () => {
    const { expand } = mount([RUNNING], 'card')
    expect((await screen.findByTestId('sober-clock')).textContent).toBe('12d00h00m00s')
    const card = document.querySelector('[data-sober-card]')
    expect(card?.querySelector('[data-sober-next]')?.textContent).toBe('2 weeks in 2d')
    expect(card?.querySelector('[data-sober-under]')?.textContent).toBe(
      'Best 13d · avg 9.3d · 4 resets',
    )
    expect(card?.querySelector('[data-share]')?.getAttribute('style')).toContain('width: 50%')
    await userEvent.click(screen.getByRole('button', { name: /^Sober 12d/ }))
    expect(expand).toHaveBeenCalledTimes(1)
  })

  it('asks on the tile too, and says so with no counter', async () => {
    const { calls } = mount([ASKING], 'card')
    await userEvent.click(await screen.findByRole('button', { name: 'Yes, still not sober' }))
    expect(calls).toEqual([{ action: 'answer', input: { counter: 'cccc0001', sober: false } }])
    cleanup()
    mount([], 'card')
    expect(await screen.findByText('No sober counter yet')).toBeTruthy()
  })
})
