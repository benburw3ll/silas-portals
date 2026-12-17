// @vitest-environment jsdom
// The Lights studio (#938): the body given the room (the hub screen's page) shows the rooms in a
// column and the selected room on the stage, paints the stage's room in a theme, and starts an
// animation at the chosen speed. jsdom has no layout: an observer that reports every box 1200 px
// wide stands in for the page. Invented rooms and lights only.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { apply, applyTheme, dashboard, startEffect, stopEffect, themes } from '../contract.ts'
import { BUILT_IN_THEMES } from '../presets.ts'
import Widget from '../ui/index.tsx'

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
        onSince: null,
        colors: ['#ff2700'],
        lights: [
          light('1', 'Desk lamp', true),
          light('2', 'Shelf strip', false, { reachable: false }),
        ],
        scenes: [{ id: 's1', name: 'Calm', swatches: ['#ffb46b'] }],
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
    updatedAt: new Date().toISOString(),
    effects: [
      {
        room: '1',
        effect: 'candle',
        theme: null,
        speed: 'slow',
        startedAt: new Date().toISOString(),
        endsAt: null,
      },
    ],
  }
}

/** Reports every box it watches 1200 px wide, as the hub screen's page is. */
class PageWide {
  readonly #report: ResizeObserverCallback
  constructor(report: ResizeObserverCallback) {
    this.#report = report
  }
  observe(target: Element) {
    const entry = { target, contentRect: { width: 1200 } } as unknown as ResizeObserverEntry
    this.#report([entry], this)
  }
  unobserve() {
    return undefined
  }
  disconnect() {
    return undefined
  }
}

let client: CoreClient | undefined
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', PageWide)
})
afterEach(() => {
  cleanup()
  client?.close()
  vi.unstubAllGlobals()
})

/** The owner's light rules, as core's automations.ownFor answers them. */
const rule = (id: string, title: string, target: { kind: 'room' | 'light'; id: string }) => ({
  id,
  title,
  summary: `${title}, in words`,
  on: true,
  reason: null,
  next: null,
  spec: {
    trigger: { sun: 'sunset' },
    actions: [{ call: 'hue.apply', input: { ...target, on: true } }],
  },
})

function show(rules: readonly ReturnType<typeof rule>[] = []) {
  const mock = new MockCore()
    .route('POST', '/v1/actions/automations.ownFor', () => ({ output: { rules } }))
    .handle(dashboard, data)
    .handle(apply, data)
    .handle(themes, () => ({
      themes: [
        ...BUILT_IN_THEMES,
        {
          id: 'own-1',
          name: 'Example own',
          builtIn: false,
          colors: ['#00ffd0'],
          kelvin: 4000,
          brightness: 50,
        },
      ],
    }))
    .handle(applyTheme, data)
    .handle(startEffect, () => ({ started: false, reason: 'locked' as const }))
  client = mock.client({ plugin: 'hue' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  const calls = (action: string) =>
    mock.calls.filter((c) => c.action === action).map((c) => c.input)
  return { mock, calls }
}

describe('the Lights studio', () => {
  it('shows the rooms in a column and the first lit room on the stage, with its lights as tiles', async () => {
    show()
    const rooms = await screen.findByRole('group', { name: 'Rooms' })
    expect(within(rooms).getByRole('button', { name: 'Den' }).getAttribute('aria-current')).toBe(
      'true',
    )
    const stage = screen.getByRole('region', { name: 'Den' })
    expect(
      within(stage).getByRole('slider', { name: 'Den brightness' }).getAttribute('value'),
    ).toBe('203')
    const tiles = within(stage).getByRole('group', { name: 'Den lights' })
    expect(within(tiles).getByRole('button', { name: 'Desk lamp' })).toBeTruthy()
    expect(within(tiles).getByText('Not reachable')).toBeTruthy()
    // The animation running there, with its Stop; the All switch moved up to the header.
    expect(within(stage).getByRole('status').textContent).toContain('Candle · running')
    expect(screen.getByRole('switch', { name: 'All lights' })).toBeTruthy()
    // A click on another room puts it on the stage.
    fireEvent.click(within(rooms).getByRole('button', { name: 'Studio' }))
    const next = screen.getByRole('region', { name: 'Studio' })
    expect(within(next).getByRole('button', { name: 'Floor light' })).toBeTruthy()
  })

  it('paints the stage’s room in a theme from its card, or every light', async () => {
    const { calls } = show()
    const stage = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(stage).getByRole('button', { name: 'Sunset' }))
    await waitFor(() => {
      expect(calls('hue.applyTheme')).toEqual([{ room: '1', theme: 'sunset' }])
    })
    fireEvent.click(within(stage).getByRole('button', { name: 'Every light' }))
    const own = await within(stage).findByRole<HTMLButtonElement>('button', {
      name: 'Example own',
    })
    await waitFor(() => {
      expect(own.disabled).toBe(false)
    })
    fireEvent.click(own)
    await waitFor(() => {
      expect(calls('hue.applyTheme')).toEqual([
        { room: '1', theme: 'sunset' },
        { room: '0', theme: 'own-1' },
      ])
    })
  })

  it('shows the room’s own brightness again when the bridge took a level but nothing changed', async () => {
    // The mock answers every read with the same rooms, as a bridge whose lights didn't follow.
    const { mock, calls } = show()
    const stage = await screen.findByRole('region', { name: 'Den' })
    const bar = within(stage).getByRole<HTMLInputElement>('slider', { name: 'Den brightness' })
    const reads = mock.calls.filter((c) => c.action === 'hue.dashboard').length
    fireEvent.change(bar, { target: { value: '100' } })
    expect(bar.value).toBe('100')
    fireEvent.pointerUp(bar)
    await waitFor(() => {
      expect(calls('hue.apply')).toEqual([{ kind: 'room', id: '1', on: true, bri: 100 }])
      expect(mock.calls.filter((c) => c.action === 'hue.dashboard').length).toBeGreaterThan(reads)
    })
    await waitFor(() => {
      expect(bar.value).toBe('203')
    })
  })

  it('starts an animation at the chosen speed, and says why it was refused', async () => {
    const { calls } = show()
    const stage = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(stage).getByRole('tab', { name: 'Animations' }))
    fireEvent.click(within(stage).getByRole('button', { name: 'Breathe' }))
    fireEvent.click(within(stage).getByRole('button', { name: 'Fast' }))
    fireEvent.click(within(stage).getByRole('button', { name: 'Start' }))
    await within(stage).findByText(/A lock holds these lights/)
    expect(calls('hue.startEffect')).toEqual([{ room: '1', effect: 'breathe', speed: 'fast' }])
  })

  it('clears an old Stop failure once Start works (#1504)', async () => {
    const { mock, calls } = show()
    mock
      .handle(stopEffect, () => {
        throw new MockActionError('bridge_unreachable', 'Example bridge didn’t answer.', 503)
      })
      .handle(startEffect, () => ({ started: true }))
    const stage = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(stage).getByRole('tab', { name: 'Animations' }))
    const options = within(stage).getByRole('group', { name: 'Candle options' })
    fireEvent.click(within(options).getByRole('button', { name: 'Stop' }))
    expect((await within(stage).findByRole('alert')).textContent).toBe(
      'Example bridge didn’t answer.',
    )
    fireEvent.click(within(options).getByRole('button', { name: 'Start' }))
    await waitFor(() => {
      expect(calls('hue.startEffect')).toHaveLength(1)
    })
    await waitFor(() => {
      expect(within(stage).queryByRole('alert')).toBeNull()
    })
  })

  it('puts Describe a mood under the rooms, in their column (#1504)', async () => {
    show()
    const rooms = await screen.findByRole('group', { name: 'Rooms' })
    const mood = screen.getByRole('button', { name: 'Describe a mood' })
    expect(rooms.parentElement?.contains(mood)).toBe(true)
    expect(screen.getByRole('region', { name: 'Den' }).contains(mood)).toBe(false)
  })

  it('shows the light rules on the stage and its tiles, with + Rule, as the pane does', async () => {
    show([
      rule('core.lights1', 'Sunset → on', { kind: 'room', id: '1' }),
      rule('core.lights2', 'Dusk lamp', { kind: 'light', id: '1' }),
      rule('core.lights3', 'Late → all off', { kind: 'room', id: '0' }),
    ])
    const stage = await screen.findByRole('region', { name: 'Den' })
    const den = await within(stage).findByRole('group', { name: 'Den rules' })
    expect(den.textContent).toBe('Sunset → on+ Rule')
    const tiles = within(stage).getByRole('group', { name: 'Den lights' })
    expect(within(tiles).getByRole('group', { name: 'Desk lamp rules' }).textContent).toBe(
      'Dusk lamp+ Rule',
    )
    expect(screen.getByRole('group', { name: 'Every light rules' }).textContent).toBe(
      'Late → all off',
    )
    // The room's chip opens its detail on the stage, and Change the builder.
    fireEvent.click(within(den).getByRole('button', { name: 'Sunset → on' }))
    const detail = within(stage).getByRole('group', { name: 'Rule: Sunset → on' })
    fireEvent.click(within(detail).getByRole('button', { name: 'Change' }))
    expect(within(stage).getByRole('group', { name: 'Change Sunset → on' })).toBeTruthy()
    // A tile's chip opens under the tiles, not inside the tile.
    fireEvent.click(within(tiles).getByRole('button', { name: 'Dusk lamp' }))
    expect(within(tiles).queryByRole('group', { name: 'Rule: Dusk lamp' })).toBeNull()
    expect(within(stage).getByRole('group', { name: 'Rule: Dusk lamp' })).toBeTruthy()
  })
})
