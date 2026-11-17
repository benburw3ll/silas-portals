// @vitest-environment jsdom
// The Presence widget (#508): home or away and since when, the pause switch, what is kept, and
// "Delete everything" behind a confirmation; its compact line; the places (#509). Invented values
// only: Place A at latitude 0, longitude 0.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { COMPACT_STATE_TEXT, WidgetCompactContext } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  deletePlace,
  forget,
  kept,
  places,
  savePlace,
  setPaused,
  status,
  type Kept,
  type Place,
  type Status,
} from '../contract.ts'
import Widget from '../ui/index.tsx'

afterEach(() => {
  cleanup()
})

const SINCE = '2026-01-02T03:04:00.000Z'
const home: Status = {
  home: true,
  since: SINCE,
  paused: false,
  awayAfterMinutes: 12,
  setup: null,
}
const held = (count: number) => ({
  count,
  oldest: count === 0 ? null : SINCE,
  newest: count === 0 ? null : SINCE,
})
const LEFT = '2026-01-02T05:06:00.000Z'
const some: Kept = {
  sightings: held(1),
  changes: held(2),
  fix: held(1),
  recent: [
    { kind: 'left', at: LEFT, placeId: null },
    { kind: 'arrived', at: SINCE, placeId: null },
  ],
}
const none: Kept = { sightings: held(0), changes: held(0), fix: held(0), recent: [] }

const PLACE_A: Place = { id: 'place-a', label: 'Place A', lat: 0, lon: 0, radiusM: 150, home: true }

function show(core: MockCore, wrap: (n: ReactNode) => ReactNode = (n) => n, list: Place[] = []) {
  core.handle(places, () => ({ places: list }))
  return render(
    <CoreProvider client={core.client({ plugin: 'presence' })}>{wrap(<Widget />)}</CoreProvider>,
  )
}

describe('the Presence widget', () => {
  it('shows home since when, and what is kept: counts, and the arrivals and departures', async () => {
    show(new MockCore().handle(status, () => home).handle(kept, () => some))
    expect((await screen.findByTestId('presence-now')).textContent).toMatch(/^Home since /)
    await screen.findByText(/^Arrivals and departures: 2, /)
    expect(screen.getByText(/^Sightings \(a day at most\): 1, /)).toBeTruthy()
    const rows = [...screen.getByTestId('presence-recent').querySelectorAll('li')]
    expect(rows.map((li) => li.textContent.split(' ')[0])).toEqual(['Left', 'Arrived'])
  })

  it('shows the setup step while no device is named', async () => {
    const step = 'Name the devices that mean home.'
    show(new MockCore().handle(status, () => ({ ...home, setup: step })).handle(kept, () => none))
    await screen.findByText(step)
  })

  it('pauses with the switch', async () => {
    let now = home
    const core = new MockCore()
      .handle(status, () => now)
      .handle(kept, () => some)
      .handle(setPaused, ({ paused }) => {
        now = { ...home, paused }
        return now
      })
    show(core)
    await screen.findByTestId('presence-now')
    fireEvent.click(screen.getByRole('switch', { name: 'Paused' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === setPaused.name)?.input).toEqual({ paused: true })
    })
    await screen.findByText(/Paused: nothing is looked for or kept\./)
  })

  it('asks before "Delete everything", then deletes', async () => {
    const core = new MockCore()
      .handle(status, () => home)
      .handle(kept, () => some)
      .handle(forget, () => none)
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Delete everything' }))
    expect(screen.getByText(/The devices and settings stay\./)).toBeTruthy()
    expect(core.calls.some((c) => c.action === forget.name)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.queryByText(/The devices and settings stay\./)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete everything' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.action === forget.name)).toHaveLength(1)
    })
  })

  it('folds to one line: home or away, or the state', async () => {
    const compact = (n: ReactNode) => (
      <WidgetCompactContext.Provider
        value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
      >
        {n}
      </WidgetCompactContext.Provider>
    )
    show(
      new MockCore().handle(status, () => home).handle(kept, () => some),
      compact,
    )
    await screen.findByText('Home')
    cleanup()
    show(
      new MockCore().handle(status, () => ({ ...home, setup: 'Set up.' })).handle(kept, () => none),
      compact,
    )
    await screen.findByText(COMPACT_STATE_TEXT.needsSetup)
  })

  it('lists the places, adds one from the form, and deletes one', async () => {
    let list: Place[] = [PLACE_A]
    const core = new MockCore()
      .handle(status, () => home)
      .handle(kept, () => ({
        ...some,
        recent: [{ kind: 'atPlace' as const, at: SINCE, placeId: PLACE_A.id }],
      }))
      .handle(savePlace, (input) => {
        list = [...list, { ...PLACE_A, ...input, id: 'place-b' }]
        return { places: list }
      })
      .handle(deletePlace, ({ id }) => {
        list = list.filter((p) => p.id !== id)
        return { places: list }
      })
    core.handle(places, () => ({ places: list }))
    render(
      <CoreProvider client={core.client({ plugin: 'presence' })}>
        <Widget />
      </CoreProvider>,
    )
    expect((await screen.findByTestId('presence-places')).textContent).toContain('Place A · home')
    await waitFor(() => {
      expect(screen.getByTestId('presence-recent').textContent).toMatch(/^At Place A /)
    })
    const add = screen.getByRole<HTMLButtonElement>('button', { name: 'Add place' })
    expect(add.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Label'), { target: { value: 'Place B' } })
    fireEvent.change(screen.getByLabelText('Latitude'), { target: { value: '0.01' } })
    fireEvent.change(screen.getByLabelText('Longitude'), { target: { value: '0' } })
    expect(add.disabled).toBe(false)
    fireEvent.click(add)
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === savePlace.name)?.input).toEqual({
        id: null,
        label: 'Place B',
        lat: 0.01,
        lon: 0,
        radiusM: 150,
        home: false,
      })
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete Place A' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === deletePlace.name)?.input).toEqual({
        id: 'place-a',
      })
    })
  })
})
