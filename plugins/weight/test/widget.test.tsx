// @vitest-environment jsdom
// The Weight widget against a mock core, with synthetic data.
import { cleanup, render, screen } from '@testing-library/react'
import { userEvent } from '@testing-library/user-event'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { dashboard, log, type Dashboard } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const TODAY = '2026-03-05'
function data(overrides: Partial<z.input<typeof Dashboard>> = {}): z.input<typeof Dashboard> {
  return {
    unit: 'lb',
    mode: 'shadow',
    parity: { state: 'match', days: [], checkedAt: '2026-03-05T14:00:00.000Z' },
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
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Weight widget', () => {
  it("shows v0.1's tiles, and in shadow mode no weigh-in box but the parity check", async () => {
    show(new MockCore().handle(dashboard, () => data()))
    await screen.findByText('● Log today - no weigh-in yet')
    expect(screen.getByRole('region', { name: 'Current' }).textContent).toContain('179.2')
    expect(screen.getByRole('region', { name: 'Change 7d' }).textContent).toContain('−0.8')
    expect(screen.getByRole('region', { name: 'Change 30d' }).textContent).toContain(
      'need 30+ days',
    )
    expect(screen.getByText('Shadow mode: read-only until cutover · matches v0.1')).toBeTruthy()
    expect(screen.queryByLabelText('Weight in lbs')).toBeNull()
    expect(screen.getByRole('img', { name: 'Daily weight over 90d' })).toBeTruthy()
  })

  it('names the days that differ from v0.1', async () => {
    show(
      new MockCore().handle(dashboard, () =>
        data({
          parity: { state: 'differs', days: ['2026-03-02'], checkedAt: '2026-03-05T14:00:00.000Z' },
        }),
      ),
    )
    expect(await screen.findByText(/1 day differ from v0\.1: 3\/2$/)).toBeTruthy()
  })

  it("logs a weigh-in in write mode, asking before replacing today's", async () => {
    const today = { weight: 179.4, loggedAt: '2026-03-05T13:10:00.000Z' }
    const mock = new MockCore()
      .handle(dashboard, () => data({ mode: 'write', parity: null, todayEntry: today }))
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
