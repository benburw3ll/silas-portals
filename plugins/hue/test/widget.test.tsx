// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@widgetbutler/sdk/client'
import { CoreProvider } from '@widgetbutler/sdk/react'
import { MockCore } from '@widgetbutler/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { apply, dashboard, mood, updated, type Dashboard } from '../contract.ts'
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

function data(mode: Dashboard['mode'] = 'write'): z.input<typeof dashboard.output> {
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
    mode,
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

function show(mode: Dashboard['mode'] = 'write') {
  const mock = new MockCore()
    .handle(dashboard, () => data(mode))
    .handle(apply, () => data(mode))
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

  it('is read-only in shadow mode, and follows live updates', async () => {
    const mock = show('shadow')
    const den = await screen.findByRole('region', { name: 'Den' })
    expect(within(den).getByRole<HTMLButtonElement>('switch', { name: 'Den on' }).disabled).toBe(
      true,
    )
    expect(screen.getByText(/v0.1 still controls the lights/)).toBeTruthy()
    const next = data('shadow')
    const room = next.rooms[0]
    if (room !== undefined) room.name = 'Den (renamed)'
    mock.handle(dashboard, () => next)
    act(() => {
      mock.emit(updated, next)
    })
    await screen.findByRole('region', { name: 'Den (renamed)' })
  })
})
