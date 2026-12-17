// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { afterEach, describe, expect, it } from 'vitest'
import { recent, updated, type Recent } from '../contract.ts'
import Widget from '../ui/index.tsx'

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

const at = '2026-03-05T14:00:00.000Z'
const entry = (n: number, cents: number, state: 'sent' | 'waiting' | 'undone', day: string) => ({
  id: `0195665a-0000-7000-8000-00000000000${String(n)}`,
  cents,
  day,
  state,
  at,
})

function show(mock: MockCore) {
  client = mock.client({ plugin: 'money' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
}

describe('the Money widget', () => {
  it('shows this month’s sum and each amount’s day and state, then follows the next one', async () => {
    let data: Recent = { entries: [], monthCents: 0, today: '2026-03-05' }
    const mock = new MockCore().handle(recent, () => data)
    show(mock)
    await screen.findByText(/Nothing sent yet/)
    data = {
      entries: [entry(2, 5_500, 'waiting', '2026-03-05'), entry(1, 25_000, 'sent', '2026-03-04')],
      monthCents: 25_000,
      today: '2026-03-05',
    }
    act(() => {
      mock.emit(updated, { at })
    })
    await screen.findByText('Not confirmed')
    expect(screen.getByText('Today')).toBeTruthy()
    expect(screen.getByText('Mar 4')).toBeTruthy()
    expect(screen.getAllByText('$250.00')).toHaveLength(2)
  })

  it('shows the one step while no connection is stored', async () => {
    show(
      new MockCore().handle(recent, () => {
        throw new MockActionError('not_set_up', 'Store it: `cli secrets set x.y`.', 503)
      }),
    )
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Store it: cli secrets set x.y.')
    expect(alert.querySelector('code')?.textContent).toBe('cli secrets set x.y')
  })
})
