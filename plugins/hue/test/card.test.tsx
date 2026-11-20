// @vitest-environment jsdom
// The Lights card in a glance slot (ADR-0032): a switch per room through hue.apply, "+N more"
// through the slot's expand, and the widget's words when the bridge isn't answering. Invented
// rooms only.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { SlotCardContext } from '@silas/ui'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { apply, dashboard } from '../contract.ts'
import { cards } from '../ui/index.tsx'

type Dash = z.input<typeof dashboard.output>

const room = (n: number, letter: string, on: boolean) => ({
  id: String(n),
  name: `Example Room ${letter}`,
  type: 'Room' as const,
  anyOn: on,
  allOn: on,
  bri: 200,
  lightsOn: on ? 1 : 0,
  lightsTotal: 1,
  onSince: null,
  colors: [],
  lights: [],
  scenes: [],
})

const dash = (count: number, error: string | null = null): Dash => ({
  rooms:
    error === null
      ? 'ABCDE'
          .slice(0, count)
          .split('')
          .map((l, i) => room(i + 1, l, i === 0))
      : [],
  lightsOn: 1,
  lightsTotal: count,
  error,
  updatedAt: '2026-01-01T12:00:00.000Z',
})

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show(answer: Dash, refuse = false, ignore = false) {
  let state = answer
  const mock = new MockCore()
    .handle(dashboard, () => state)
    .handle(apply, (input) => {
      if (refuse)
        throw new MockActionError('bridge_unreachable', "The Hue bridge didn't answer.", 503)
      // A bridge that takes the switch but whose lights don't follow (cut at the wall).
      if (ignore) return state
      state = {
        ...state,
        rooms: state.rooms.map((r) => (r.id === input.id ? { ...r, anyOn: input.on === true } : r)),
      }
      return state
    })
  let expanded = 0
  const slot = {
    expand: () => {
      expanded++
    },
  }
  client = mock.client({ plugin: 'hue' })
  render(
    <CoreProvider client={client}>
      <SlotCardContext.Provider value={slot}>
        <cards.rooms />
      </SlotCardContext.Provider>
    </CoreProvider>,
  )
  return { mock, expanded: () => expanded }
}

const switchOf = (name: string) => screen.getByRole('switch', { name: `${name} on` })

describe('the Lights card', () => {
  it('switches an invented room on and off through hue.apply', async () => {
    const { mock } = show(dash(2))
    await screen.findByText('Example Room B')
    expect(switchOf('Example Room A').getAttribute('aria-checked')).toBe('true')
    expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('false')
    fireEvent.click(switchOf('Example Room B'))
    await waitFor(() => {
      expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('true')
    })
    fireEvent.click(switchOf('Example Room B'))
    await waitFor(() => {
      expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('false')
    })
    expect(mock.calls.filter((c) => c.action === 'hue.apply').map((c) => c.input)).toEqual([
      { kind: 'room', id: '2', on: true },
      { kind: 'room', id: '2', on: false },
    ])
  })

  it('shows up to four rooms, and with more, three and "+2 more" that opens the body', async () => {
    const four = show(dash(4))
    await screen.findByText('Example Room D')
    expect(screen.getAllByRole('switch')).toHaveLength(4)
    expect(screen.queryByText(/more$/)).toBeNull()
    cleanup()
    const five = show(dash(5))
    fireEvent.click(await screen.findByRole('button', { name: '+2 more' }))
    expect(screen.getAllByRole('switch')).toHaveLength(3)
    expect(five.expanded()).toBe(1)
    expect(four.expanded()).toBe(0)
  })

  it('keeps both answers when two rooms are switched one after the other', async () => {
    show(dash(3))
    await screen.findByText('Example Room C')
    fireEvent.click(switchOf('Example Room B'))
    fireEvent.click(switchOf('Example Room C'))
    await waitFor(() => {
      expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('true')
      expect(switchOf('Example Room C').getAttribute('aria-checked')).toBe('true')
    })
  })

  it('puts a refused switch back and says why on one line', async () => {
    show(dash(2), true)
    await screen.findByText('Example Room B')
    fireEvent.click(switchOf('Example Room B'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe("The Hue bridge didn't answer.")
    expect(alert.style.whiteSpace).toBe('nowrap')
    await waitFor(() => {
      expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('false')
    })
  })

  it('shows the room as it is when the bridge took the switch but nothing changed', async () => {
    const { mock } = show(dash(2), false, true)
    await screen.findByText('Example Room B')
    fireEvent.click(switchOf('Example Room B'))
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.dashboard').length).toBeGreaterThan(1)
    })
    await waitFor(() => {
      expect(switchOf('Example Room B').getAttribute('aria-checked')).toBe('false')
    })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it("says the widget's words when the bridge isn't answering", async () => {
    show(dash(0, 'The bridge did not answer.'))
    await screen.findByText('Not responding')
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
