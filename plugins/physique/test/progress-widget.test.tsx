// @vitest-environment jsdom
// Physique's Progress section (#942) against a mock core, with synthetic weeks, reads and photos.
import { cleanup, render, screen, within } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { WidgetPageContext } from '@silas/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import {
  dashboard,
  photo,
  progress,
  readProgress,
  setProgressAuto,
  type Dashboard,
  type Progress,
  type ProgressRead,
} from '../contract.ts'
import Widget from '../ui/index.tsx'
import { compareSet, PROGRESS_EMPTY_LINE, READ_REASON } from '../ui/progress.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const ID = 'b'.repeat(64)
/** A 1x1 transparent PNG, made up here. */
const PIXEL =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
const pic = (name: string) => ({ name, original: ID, view: null, thumb: null, side: null })

const checkin = (index: number, date: string) => ({
  index,
  kind: 'checkin' as const,
  date,
  weight: null,
  weighIn: null,
  note: '',
  status: 'pending review',
  scores: null,
  focus: null,
  photos: [pic(`${date}-1.jpg`), pic(`${date}-2.jpg`)],
  advice: null,
  judgedAt: null,
  model: null,
})

function board(
  checkins = [checkin(0, '2026-02-09'), checkin(1, '2026-02-16'), checkin(2, '2026-03-02')],
) {
  return {
    unit: 'kg',
    appearance: { on: false, windowSet: false, latest: null, history: [] },
    checkins,
    defaultFocus: ['Focus A', 'Focus B', 'Focus C'],
    inspiration: [],
    compare: false,
    prompt: 'A synthetic prompt.',
    defaultPrompt: 'The default prompt.',
  } satisfies z.input<typeof Dashboard>
}

const read = (weekOf: string, summary: string): z.input<typeof ProgressRead> => ({
  weekOf,
  summary,
  regions: [
    { region: 'Chest', trend: 'better', note: 'Fuller at the top.' },
    { region: 'Midsection', trend: 'worse', note: '' },
  ],
  withWeight: 'Losing a little while the chest holds: a slow cut.',
  confidence: 'medium',
  next: ['Keep the same routine.'],
  compared: [weekOf, '2026-02-09'],
  judgedAt: `${weekOf}T12:00:00.000Z`,
  model: 'claude-test',
})

const week = (
  weekOf: string,
  weight: number | null,
  overall: number | null,
  at: number | null,
) => ({
  weekOf,
  weight,
  weighIns: weight === null ? 0 : 3,
  scores: overall === null ? null : { Overall: overall, Chest: overall },
  checkin: at,
  photos: at === null ? 0 : 2,
})

function data(over: Partial<z.input<typeof Progress>> = {}): z.input<typeof Progress> {
  return {
    unit: 'kg',
    weeks: [
      week('2026-03-02', 80.2, 7, 2),
      week('2026-02-23', null, null, null),
      week('2026-02-16', 81, null, 1),
      week('2026-02-09', 81.6, 6, 0),
    ],
    changes: [
      { weeks: 1, from: '2026-02-23', weight: null, weightPerWeek: null, scores: null },
      {
        weeks: 4,
        from: '2026-02-02',
        weight: -1.4,
        weightPerWeek: -0.35,
        scores: { Overall: 1, Chest: 0.5, Midsection: -0.5, 'Back width': 0 },
      },
      {
        weeks: 3,
        from: '2026-02-09',
        weight: -1.4,
        weightPerWeek: -0.47,
        scores: { Overall: 1 },
      },
    ],
    line: 'Down 1.4 kg in 3 weeks, Overall up 1.0.',
    read: read('2026-03-02', 'A synthetic read of the newest week.'),
    reads: [read('2026-02-16', 'A synthetic earlier read.')],
    auto: true,
    ...over,
  }
}

function show(mock: MockCore) {
  mock.handle(photo, () => ({ type: 'image/png', data: PIXEL }))
  client = mock.client({ plugin: 'physique' })
  render(
    <WidgetPageContext.Provider value={{ page: true }}>
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>
    </WidgetPageContext.Provider>,
  )
}

describe('the Progress section', () => {
  it('shows the line, the weeks, the changes, the newest read, the earlier ones and the photos', async () => {
    show(new MockCore().handle(dashboard, () => board()).handle(progress, () => data()))
    const section = await screen.findByRole('region', { name: 'Progress' })
    const s = within(section)
    s.getByText('Down 1.4 kg in 3 weeks, Overall up 1.0.')
    s.getByRole('img', { name: 'Overall score by week, 4 weeks' })
    // Four weeks is picked first: the scores up good and down bad, and no weight (Weight's own).
    const changes = s.getByRole('list', { name: 'Change over 4 weeks' })
    expect(changes.textContent).not.toContain('Weight')
    expect(within(changes).getByText('−0.5').closest('li')?.dataset.tone).toBe('bad')
    expect(within(changes).getByText('+1.0').closest('li')?.dataset.tone).toBe('good')
    expect(within(changes).getByText('±0.0').closest('li')?.dataset.tone).toBe('neutral')
    await userEvent.click(s.getByRole('button', { name: 'Since 2/9' }))
    expect(s.getByRole('list', { name: 'Change over Since 2/9' }).textContent).toBe('Overall +1.0')
    // The newest read, with its regions in state colours; the earlier read waits in a fold.
    s.getByText('A synthetic read of the newest week.')
    const regions = s.getAllByRole('list', { name: 'Regions' })[0]
    if (regions === undefined) throw new Error('the read has regions')
    expect(within(regions).getByText('Chest better').closest('li')?.dataset.tone).toBe('good')
    expect(within(regions).getByText('Midsection worse').closest('li')?.dataset.tone).toBe('bad')
    s.getByText('Earlier reads (1)')
    s.getByText('A synthetic earlier read.')
    // The compared check-ins side by side: the earlier one left, the newest right.
    const photos = s.getByRole('group', { name: 'Compare photos' })
    expect(photos.textContent).toContain('3 weeks before · Mon 2/9')
    expect(photos.textContent).toContain('Now · Mon 3/2')
  })

  it('says in one line what will appear before any check-in or weigh-in', async () => {
    const empty = data({ weeks: [], changes: [], line: '', read: null, reads: [] })
    show(new MockCore().handle(dashboard, () => board([])).handle(progress, () => empty))
    await screen.findByText(PROGRESS_EMPTY_LINE)
    expect(screen.queryByRole('button', { name: 'Read now' })).toBeNull()
    expect(screen.queryByRole('img', { name: /Overall score by week/ })).toBeNull()
  })

  it('shows the reading state, then why nothing was read', async () => {
    let answer: (v: { read: null; reason: 'no-earlier'; usd: number }) => void = () => undefined
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(progress, () => data({ read: null, reads: [] }))
      .handle(
        readProgress,
        () =>
          new Promise((resolve) => {
            answer = resolve
          }),
      )
    show(mock)
    await userEvent.click(await screen.findByRole('button', { name: 'Read now' }))
    const busy = await screen.findByRole('button', { name: 'Reading…' })
    expect(busy).toHaveProperty('disabled', true)
    expect(screen.getByRole('status').textContent).toContain('Reading the newest check-in')
    answer({ read: null, reason: 'no-earlier', usd: 0 })
    await screen.findByText(READ_REASON['no-earlier'])
    expect(screen.getByRole('button', { name: 'Read now' })).toHaveProperty('disabled', false)
  })

  it('compares against the first check-in with photos before any read, older than the weeks shown', () => {
    // Two weeks shown, but the first check-in with photos is weeks before them.
    const p = data({
      weeks: [week('2026-03-02', 80.2, null, 2), week('2026-02-23', 81, null, 1)],
      read: null,
      reads: [],
    })
    const set = compareSet(p, [
      checkin(0, '2026-01-05'),
      checkin(1, '2026-02-24'),
      checkin(2, '2026-03-02'),
    ])
    expect(set.map((c) => c.index)).toEqual([2, 0])
  })

  it('switches the automatic weekly read through its action', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(progress, () => data())
      .handle(setProgressAuto, ({ on }) => ({ auto: on }))
    show(mock)
    const toggle = await screen.findByRole('switch', { name: 'Automatic weekly read' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await userEvent.click(toggle)
    await vi.waitFor(() => {
      expect(mock.calls).toContainEqual({
        action: 'physique.setProgressAuto',
        input: { on: false },
      })
    })
  })

  it('says under the switch why the weekly read could not change, as it snaps back (#1496)', async () => {
    const mock = new MockCore()
      .handle(dashboard, () => board())
      .handle(progress, () => data())
      .handle(setProgressAuto, () => {
        throw new MockActionError('example_refused', 'The setting could not be saved.', 409)
      })
    show(mock)
    await userEvent.click(await screen.findByRole('switch', { name: 'Automatic weekly read' }))
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe(
      "Couldn't change the weekly read: The setting could not be saved.",
    )
    expect(
      screen.getByRole('switch', { name: 'Automatic weekly read' }).getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('says why the first read failed, with no Loading… left (#1496)', async () => {
    show(
      new MockCore().handle(dashboard, () => {
        throw new MockActionError('example_refused', 'The check-ins could not be read.', 409)
      }),
    )
    const failed = await screen.findByRole('alert')
    expect(failed.textContent).toBe('The check-ins could not be read.')
    expect(failed.style.color).toBe('var(--wb-tone-bad)')
    expect(screen.queryByText('Loading…')).toBeNull()
  })
})
