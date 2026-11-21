// @vitest-environment jsdom
// The Lights card in a glance slot (ADR-0032): every room as a pill that is its switch, through
// hue.apply, a power button for every light through hue.switchAll, and the widget's words when
// the bridge isn't answering. Invented rooms only.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { SlotCardContext } from '@silas/ui'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { apply, dashboard, switchAll } from '../contract.ts'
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
  colors: on ? ['#ffd6a0'] : [],
  lights: [],
  scenes: [],
})

/** Rooms A to C; A is on. */
const dash = (error: string | null = null): Dash => ({
  rooms: error === null ? [room(1, 'A', true), room(2, 'B', false), room(3, 'C', false)] : [],
  lightsOn: 1,
  lightsTotal: 3,
  error,
  updatedAt: '2026-01-01T12:00:00.000Z',
})

let client: CoreClient | undefined
afterEach(() => {
  cleanup()
  client?.close()
})

function show(answer: Dash, refuse = false) {
  let state = answer
  const refused = () =>
    new MockActionError('bridge_unreachable', "The Hue bridge didn't answer.", 503)
  const mock = new MockCore()
    .handle(dashboard, () => state)
    .handle(apply, (input) => {
      if (refuse) throw refused()
      state = {
        ...state,
        rooms: state.rooms.map((r) => (r.id === input.id ? { ...r, anyOn: input.on === true } : r)),
      }
      return state
    })
    .handle(switchAll, ({ on }) => {
      if (refuse) throw refused()
      state = {
        ...state,
        rooms: state.rooms.map((r) => ({ ...r, anyOn: on && r.id === '1' })),
        lightsOn: on ? 1 : 0,
        restorable: on ? 0 : 1,
      }
      return state
    })
  client = mock.client({ plugin: 'hue' })
  render(
    <CoreProvider client={client}>
      <SlotCardContext.Provider value={{ expand: () => undefined }}>
        <cards.rooms />
      </SlotCardContext.Provider>
    </CoreProvider>,
  )
  return { mock }
}

const pill = (letter: string) => screen.getByRole('switch', { name: `Example Room ${letter} on` })
const checked = (el: HTMLElement) => el.getAttribute('aria-checked')

describe('the Lights card', () => {
  it('shows every room, on or off, and switches one through hue.apply', async () => {
    const { mock } = show(dash())
    await screen.findByText('Example Room C')
    expect([checked(pill('A')), checked(pill('B')), checked(pill('C'))]).toEqual([
      'true',
      'false',
      'false',
    ])
    fireEvent.click(pill('B'))
    await waitFor(() => {
      expect(checked(pill('B'))).toBe('true')
    })
    fireEvent.click(pill('A'))
    await waitFor(() => {
      expect(checked(pill('A'))).toBe('false')
    })
    expect(mock.calls.filter((c) => c.action === 'hue.apply').map((c) => c.input)).toEqual([
      { kind: 'room', id: '2', on: true },
      { kind: 'room', id: '1', on: false },
    ])
  })

  it('turns every light off and back with the power button', async () => {
    const { mock } = show(dash())
    await screen.findByText('Example Room A')
    const power = screen.getByRole('switch', { name: 'All lights on' })
    fireEvent.click(power)
    await waitFor(() => {
      expect(checked(pill('A'))).toBe('false')
    })
    expect(power.getAttribute('title')).toBe('Bring 1 light back as they were')
    fireEvent.click(power)
    await waitFor(() => {
      expect(checked(pill('A'))).toBe('true')
    })
    expect(mock.calls.filter((c) => c.action === 'hue.switchAll').map((c) => c.input)).toEqual([
      { on: false },
      { on: true },
    ])
  })

  it('puts a refused switch back and says why on one line', async () => {
    show(dash(), true)
    await screen.findByText('Example Room B')
    fireEvent.click(pill('B'))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe("The Hue bridge didn't answer.")
    await waitFor(() => {
      expect(checked(pill('B'))).toBe('false')
    })
  })

  it("says the widget's words when the bridge isn't answering", async () => {
    show(dash('The bridge did not answer.'))
    await screen.findByText('Not responding')
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
