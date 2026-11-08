// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext } from '@silas/ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { apply, dashboard, mood, updated } from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-03-01T12:00:00.000Z')

const light = (id: string, name: string, on: boolean, extra: object = {}) => ({
  id,
  name,
  on,
  reachable: true,
  bri: 254,
  color: on ? '#ff2700' : null,
  kind: 'color' as const,
  ct: { min: 153, max: 500 },
  hue: 0,
  sat: 254,
  ctNow: null,
  ...extra,
})

function data(): z.input<typeof dashboard.output> {
  return {
    rooms: [
      {
        id: '1',
        name: 'Den',
        type: 'Room',
        anyOn: true,
        allOn: false,
        bri: 203,
        lightsOn: 1,
        lightsTotal: 2,
        onSince: new Date(NOW.getTime() - 65 * 60_000).toISOString(),
        colors: ['#ff2700'],
        lights: [
          light('1', 'Desk lamp', true),
          light('2', 'Shelf strip', false, { reachable: false }),
        ],
        scenes: [{ id: 's1', name: 'Relax', swatches: ['#ffb46b'] }],
      },
      {
        id: '2',
        name: 'Studio',
        type: 'Room',
        anyOn: false,
        allOn: false,
        bri: 128,
        lightsOn: 0,
        lightsTotal: 1,
        onSince: null,
        colors: [],
        lights: [light('3', 'Floor light', false)],
        scenes: [],
      },
    ],
    lightsOn: 1,
    lightsTotal: 3,
    error: null,
    updatedAt: NOW.toISOString(),
  }
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.useRealTimers()
})

function show() {
  const mock = new MockCore()
    .handle(dashboard, () => data())
    .handle(apply, () => data())
    .handle(mood, () => ({
      ok: true,
      result: 'Warm and low.',
      lights_changed: 2,
      skipped_unreachable: 0,
    }))
  client = mock.client({ plugin: 'hue' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return mock
}

describe('the Hue widget', () => {
  it('shows each room as v0.1 did, with how long it has been on', async () => {
    show()
    const den = await screen.findByRole('region', { name: 'Den' })
    expect(den.textContent).toContain('1 of 2 on  ·  80%  ·  on 1h 5m')
    expect(within(screen.getByRole('region', { name: 'Studio' })).getByText('Off')).toBeTruthy()
    expect(screen.getByText(/1 of 3 lights on/)).toBeTruthy()
  })

  it('switches a room and a light, applies a scene, and sets every light', async () => {
    const mock = show()
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(den).getByRole('switch', { name: 'Den on' }))
    fireEvent.click(within(den).getByRole('button', { name: /Relax/ }))
    fireEvent.click(within(den).getByRole('button', { name: /2 lights/ }))
    fireEvent.click(within(den).getByRole('switch', { name: 'Desk lamp on' }))
    expect(
      within(den).getByRole<HTMLButtonElement>('switch', { name: 'Shelf strip on' }).disabled,
    ).toBe(true)
    fireEvent.click(screen.getByRole('switch', { name: 'All lights' }))
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.apply').map((c) => c.input)).toEqual([
        { kind: 'room', id: '1', on: false },
        { kind: 'room', id: '1', scene: 's1' },
        { kind: 'light', id: '1', on: false },
        { kind: 'room', id: '0', on: false },
      ])
    })
  })

  it('opens the colour picker for a room and applies brightness from it', async () => {
    const mock = show()
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(den).getByTitle('Room colour'))
    const picker = within(den).getByRole('group', { name: 'Colour for Den' })
    const bri = within(picker).getByLabelText('Brightness')
    fireEvent.change(bri, { target: { value: '100' } })
    fireEvent.keyUp(bri)
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.apply').at(-1)).toEqual({
        action: 'hue.apply',
        input: { kind: 'room', id: '1', bri: 100, on: true },
      })
    })
  })

  it('sets a mood from a description and shows Claude’s summary', async () => {
    const mock = show()
    const box = await screen.findByLabelText('Describe a mood')
    fireEvent.change(box, { target: { value: 'cozy evening' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set' }))
    await screen.findByText('Warm and low.')
    expect(mock.calls.find((c) => c.action === 'hue.mood')?.input).toEqual({
      description: 'cozy evening',
    })
  })

  it('folds to rooms on and the brightest room, with no chart', async () => {
    const folded = data()
    const room = folded.rooms[0]
    if (room !== undefined) {
      room.name = 'Example Room'
      // A brighter zone over the same lights: not counted, and not the brightest.
      folded.rooms.push({ ...room, id: '9', name: 'Example Zone', type: 'Zone', bri: 254 })
    }
    client = new MockCore().handle(dashboard, () => folded).client({ plugin: 'hue' })
    const { container } = render(
      <CoreProvider client={client}>
        <WidgetCompactContext.Provider
          value={{ setting: 'on', defaultOn: true, expanded: false, reducedMotion: true }}
        >
          <Widget />
        </WidgetCompactContext.Provider>
      </CoreProvider>,
    )
    await screen.findByText('1 of 2')
    expect(screen.getByText('Example Room · 80%')).toBeTruthy()
    expect(container.querySelector('[data-wb-body]')).toBeNull()
    expect(container.querySelector('svg')).toBeNull()
  })

  it('follows live updates', async () => {
    const mock = show()
    await screen.findByRole('region', { name: 'Den' })
    const next = data()
    const room = next.rooms[0]
    if (room !== undefined) room.name = 'Den (renamed)'
    mock.handle(dashboard, () => next)
    act(() => {
      mock.emit(updated, next)
    })
    await screen.findByRole('region', { name: 'Den (renamed)' })
  })
})
