// @vitest-environment jsdom
// The Gratitude widget against a mock core, with synthetic entries.
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { add, pastDay, reflect, today } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

type Today = z.input<(typeof today)['output']>
const REFLECTION = {
  date: '2026-01-02',
  savedAt: '2026-01-02T22:00:00.000Z',
  count: 4,
  reflection: {
    headline: 'Steady.',
    going_for_you: ['Friends'],
    patterns_to_be_proud_of: ['Finishing'],
    suggestions: ['Keep going'],
  },
}
function data(overrides: Partial<Today> = {}): Today {
  return {
    mode: 'shadow',
    parity: { state: 'match', days: [], checkedAt: '2026-01-02T22:00:00.000Z' },
    today: '2026-01-02',
    nextDayAt: new Date(Date.now() + 3 * 3_600_000 + 5 * 60_000).toISOString(),
    slots: ['A long nap', null, null],
    prompts: ['One…', 'Two…', 'Three…'],
    promptsForToday: true,
    tracker: { lists: 3, things: 4, full: 0, streak: 2 },
    reflection: null,
    updatedAt: new Date().toISOString(),
    ...overrides,
  }
}

function show(mock: MockCore) {
  client = mock.client({ plugin: 'gratitude' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Gratitude widget', () => {
  it("shows the day, the tracker and today's prompts; in shadow mode nothing can be saved", async () => {
    show(new MockCore().handle(today, () => data()))
    await screen.findByText('Enter your 3 ✨')
    expect(screen.getByText(/Friday, January 2 · ✨ today's prompts/)).toBeTruthy()
    expect(screen.getByText(/3 lists · 4 things · 0 full · 🔥 2-day streak/)).toBeTruthy()
    expect(screen.getByText('1. A long nap')).toBeTruthy()
    const slot2 = screen.getByLabelText<HTMLInputElement>('Entry 2')
    expect([slot2.placeholder, slot2.disabled]).toEqual(['Two…', true])
    expect(screen.getByText(/Shadow mode: read-only until cutover · matches v0.1/)).toBeTruthy()
    expect(screen.getByText(/New day in 3h 0[45]m/)).toBeTruthy()
  })

  it('saves an entry into its slot in write mode', async () => {
    const mock = new MockCore()
      .handle(today, () => data({ mode: 'write', parity: null }))
      .handle(add, ({ text, number }) => ({
        saved: { date: '2026-01-02', number: number ?? 2, text },
      }))
    show(mock)
    await userEvent.type(await screen.findByLabelText('Entry 2'), 'Soup for once')
    await userEvent.click(screen.getByRole('button', { name: 'Save entry 2' }))
    expect(mock.calls.filter((c) => c.action === 'gratitude.add')).toEqual([
      { action: 'gratitude.add', input: { text: 'Soup for once', number: 2 } },
    ])
  })

  it('reflects by itself once the third entry is in, and shows the reflection inside', async () => {
    const mock = new MockCore()
      .handle(today, () => data({ mode: 'write', parity: null, slots: ['a', 'b', 'c'] }))
      .handle(reflect, () => REFLECTION)
    show(mock)
    await screen.findByText('Done for today 💛')
    await screen.findByText('✨ Reflect on my journey')
    expect(mock.calls.filter((c) => c.action === 'gratitude.reflect')).toHaveLength(1)
  })

  it('opens the saved reflection and a day from the past', async () => {
    const mock = new MockCore()
      .handle(today, () => data({ reflection: REFLECTION }))
      .handle(pastDay, () => ({
        day: {
          date: '2025-12-31',
          items: [{ date: '2025-12-31', number: 1, text: 'A quiet evening' }],
        },
      }))
    show(mock)
    await userEvent.click(
      await screen.findByRole('button', { name: '✨ Your reflection is ready' }),
    )
    expect(screen.getByRole('region', { name: 'Your reflection' }).textContent).toContain('Steady.')
    expect(screen.getByText('Friends')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '📖 A day from the past' }))
    await screen.findByText('1. A quiet evening')
    expect(mock.calls.some((c) => c.action === 'gratitude.reflect')).toBe(false)
  })
})
