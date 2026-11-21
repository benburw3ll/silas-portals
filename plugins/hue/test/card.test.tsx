// @vitest-environment jsdom
// The Lights card in a glance slot (ADR-0032): how many lights are on and in which rooms, one
// all-lights switch through hue.switchAll, the words opening the body through the slot's expand,
// and the widget's words when the bridge isn't answering. Invented rooms only.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { SlotCardContext } from '@silas/ui'
import { afterEach, describe, expect, it } from 'vitest'
import type { z } from 'zod'
import { dashboard, switchAll } from '../contract.ts'
import { cards } from '../ui/index.tsx'

type Dash = z.input<typeof dashboard.output>

const room = (n: number, letter: string, lightsOn: number) => ({
  id: String(n),
  name: `Example Room ${letter}`,
  type: 'Room' as const,
  anyOn: lightsOn > 0,
  allOn: false,
  bri: 200,
  lightsOn,
  lightsTotal: 4,
  onSince: null,
  colors: [],
  lights: [],
  scenes: [],
})

/** Rooms A, B and C with 2, 0 and 3 lights on. */
const dash = (error: string | null = null): Dash => ({
  rooms: error === null ? [room(1, 'A', 2), room(2, 'B', 0), room(3, 'C', 3)] : [],
  lightsOn: 5,
  lightsTotal: 12,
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
  const mock = new MockCore()
    .handle(dashboard, () => state)
    .handle(switchAll, ({ on }) => {
      if (refuse)
        throw new MockActionError('bridge_unreachable', "The Hue bridge didn't answer.", 503)
      state = on
        ? dash()
        : {
            ...state,
            rooms: state.rooms.map((r) => ({ ...r, anyOn: false, lightsOn: 0 })),
            lightsOn: 0,
            restorable: 5,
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

const allSwitch = () => screen.getByRole('switch', { name: 'All lights on' })

describe('the Lights card', () => {
  it('says how many lights are on, room by room, most first', async () => {
    show(dash())
    await screen.findByText('5 lights on')
    expect(screen.getByText('Example Room C 3 · Example Room A 2')).toBeTruthy()
    expect(allSwitch().getAttribute('aria-checked')).toBe('true')
  })

  it('turns every light off and back through hue.switchAll', async () => {
    const { mock } = show(dash())
    await screen.findByText('5 lights on')
    fireEvent.click(allSwitch())
    await screen.findByText('All lights off')
    expect(screen.getByText('Switch on to bring 5 lights back')).toBeTruthy()
    expect(allSwitch().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(allSwitch())
    await screen.findByText('5 lights on')
    expect(mock.calls.filter((c) => c.action === 'hue.switchAll').map((c) => c.input)).toEqual([
      { on: false },
      { on: true },
    ])
  })

  it('puts a refused switch back and says why on one line', async () => {
    show(dash(), true)
    await screen.findByText('5 lights on')
    fireEvent.click(allSwitch())
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe("The Hue bridge didn't answer.")
    await waitFor(() => {
      expect(allSwitch().getAttribute('aria-checked')).toBe('true')
    })
  })

  it('opens the body under the slot from its words', async () => {
    const card = show(dash())
    fireEvent.click(await screen.findByText('5 lights on'))
    expect(card.expanded()).toBe(1)
  })

  it("says the widget's words when the bridge isn't answering", async () => {
    show(dash('The bridge did not answer.'))
    await screen.findByText('Not responding')
    expect(screen.queryByRole('switch')).toBeNull()
  })
})
