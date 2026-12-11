// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { apply, clearSignal, dashboard, mood, setRoomTimer, updated } from '../contract.ts'
import { SET_UP_STEP } from '../steps.ts'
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

type Dash = z.input<typeof dashboard.output>

function data(): Dash {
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

function show(dash: () => Dash = data) {
  const mock = new MockCore()
    .handle(dashboard, dash)
    .handle(apply, dash)
    .handle(mood, () => ({
      ok: true,
      result: 'Warm and low.',
      lights_changed: 2,
      skipped_unreachable: 0,
    }))
  client = mock.client({ plugin: 'hue' })
  const view = render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  return { mock, ...view }
}

const applied = (mock: MockCore) =>
  mock.calls.filter((c) => c.action === 'hue.apply').map((c) => c.input)

describe('the Lights widget', () => {
  it('renders a row per room: dot, name, state, bar and switch, under "Hue · N of M rooms on"', async () => {
    show()
    const den = await screen.findByRole('region', { name: 'Den' })
    const status = screen.getByText((_, el) => el?.textContent === 'Hue · 1 of 2 rooms on')
    expect(den.textContent).toContain('1 of 2 lights · Red · 80% · on 1h 5m')
    // The numbers in the number face (#751): each in a Num, the words around them not.
    const nums = (el: Element) =>
      [...el.querySelectorAll('[class*="_num_"]')].map((n) => n.textContent)
    expect(nums(status)).toEqual(['1', '2'])
    expect(nums(den)).toEqual(['1', '2', '80%', '1h 5m'])
    expect(
      within(den).getByRole('slider', { name: 'Den brightness' }).getAttribute('aria-valuenow'),
    ).toBe('203')
    expect(within(den).getByRole('switch', { name: 'Den on' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    const studio = screen.getByRole('region', { name: 'Studio' })
    expect(within(studio).getByText('Off')).toBeTruthy()
    // Rows only at rest: no lights, scenes, picker or mood box until asked.
    expect(screen.queryByRole('switch', { name: 'Desk lamp on' })).toBeNull()
    expect(screen.queryByLabelText('Describe a mood')).toBeNull()
  })

  it('switches a room with hue.apply { kind: room, id, on }, and every light from the bottom', async () => {
    const { mock } = show()
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(den).getByRole('switch', { name: 'Den on' }))
    fireEvent.click(screen.getByRole('switch', { name: 'All lights' }))
    await waitFor(() => {
      expect(applied(mock)).toEqual([
        { kind: 'room', id: '1', on: false },
        { kind: 'room', id: '0', on: false },
      ])
    })
  })

  it('sets the brightness from the bar with the keys, once the arrow comes up', async () => {
    const { mock } = show()
    const bar = await screen.findByRole('slider', { name: 'Studio brightness' })
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    fireEvent.keyDown(bar, { key: 'ArrowRight' })
    // A modifier coming up sends nothing.
    fireEvent.keyUp(bar, { key: 'Shift' })
    expect(applied(mock)).toEqual([])
    fireEvent.keyUp(bar, { key: 'ArrowRight' })
    await waitFor(() => {
      expect(applied(mock)).toEqual([{ kind: 'room', id: '2', on: true, bri: 154 }])
    })
  })

  it('sets the brightness from a click or drag on the bar, once it lets go, and ignores a right click', async () => {
    const { mock } = show()
    const bar = await screen.findByRole('slider', { name: 'Studio brightness' })
    // jsdom's box is 0 wide, read as 1 px: x 0 is the bottom, x 1 the top.
    fireEvent.pointerDown(bar, { button: 2, clientX: 1 })
    fireEvent.pointerUp(bar, { button: 2, clientX: 1 })
    fireEvent.pointerDown(bar, { button: 0, clientX: 0 })
    fireEvent.pointerMove(bar, { clientX: 1 })
    expect(bar.getAttribute('aria-valuenow')).toBe('254')
    expect(applied(mock)).toEqual([])
    fireEvent.pointerUp(bar, { button: 0, clientX: 1 })
    fireEvent.pointerUp(bar, { button: 0, clientX: 1 })
    await waitFor(() => {
      expect(applied(mock)).toEqual([{ kind: 'room', id: '2', on: true, bri: 254 }])
    })
  })

  it('says the bridge is not responding in the status line, not "All off"', async () => {
    show(() => ({ ...data(), rooms: [], error: 'The bridge did not answer.' }))
    await screen.findByText('The bridge did not answer.')
    expect(screen.getByText('Hue · Not responding')).toBeTruthy()
  })

  it('says a bridge that was never stored needs setup, with the step alone (#845)', async () => {
    show(() => ({ ...data(), rooms: [], error: SET_UP_STEP }))
    const step = await screen.findByRole('alert')
    // The command as code, without its backticks.
    expect(step.textContent).toBe('Store the Hue bridge with cli secrets set hue.bridge.')
    expect(step.querySelector('code')?.textContent).toBe('cli secrets set hue.bridge')
    // The line names the state; the step is right under it, not in the hub.
    expect(screen.getByText('Hue · Needs setup')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'All lights' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Describe a mood/ })).toBeNull()
  })

  it('opens a room under its row on a click of the name, one at a time, and folds it again', async () => {
    const { mock } = show()
    const den = await screen.findByRole('region', { name: 'Den' })
    const name = within(den).getByRole('button', { name: /^Den/ })
    fireEvent.click(name)
    expect(name.getAttribute('aria-expanded')).toBe('true')
    // The scene, not the built-in theme chip of the same name ("Relax theme").
    fireEvent.click(within(den).getByRole('button', { name: 'Relax' }))
    fireEvent.click(within(den).getByRole('switch', { name: 'Desk lamp on' }))
    expect(
      within(den).getByRole<HTMLButtonElement>('switch', { name: 'Shelf strip on' }).disabled,
    ).toBe(true)
    expect(within(den).getByText('Not reachable')).toBeTruthy()
    // Opening another room folds this one.
    const studio = screen.getByRole('region', { name: 'Studio' })
    fireEvent.click(within(studio).getByRole('button', { name: /^Studio/ }))
    expect(within(den).queryByRole('switch', { name: 'Desk lamp on' })).toBeNull()
    expect(within(studio).getByRole('switch', { name: 'Floor light on' })).toBeTruthy()
    fireEvent.click(within(studio).getByRole('button', { name: /^Studio/ }))
    expect(within(studio).queryByRole('switch', { name: 'Floor light on' })).toBeNull()
    await waitFor(() => {
      expect(applied(mock)).toEqual([
        { kind: 'room', id: '1', scene: 's1' },
        { kind: 'light', id: '1', on: false },
      ])
    })
  })

  it('opens the colour picker for a room and applies brightness from it', async () => {
    const { mock } = show()
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(den).getByRole('button', { name: /^Den/ }))
    const control = within(den).getByRole('button', { name: 'Room colour' })
    expect(control.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(control)
    // The control says the picker under it is open (the owner's finding, 2026-11-20).
    expect(control.getAttribute('aria-expanded')).toBe('true')
    const picker = within(den).getByRole('group', { name: 'Colour for Den' })
    const bri = within(picker).getByLabelText('Brightness')
    fireEvent.change(bri, { target: { value: '100' } })
    fireEvent.keyUp(bri)
    await waitFor(() => {
      expect(applied(mock).at(-1)).toEqual({ kind: 'room', id: '1', bri: 100, on: true })
    })
  })

  it('keeps the mood box folded until asked, then sends the description and shows the summary', async () => {
    const { mock } = show()
    const fold = await screen.findByRole('button', { name: /Describe a mood/ })
    expect(fold.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(fold)
    const box = screen.getByLabelText('Describe a mood')
    fireEvent.change(box, { target: { value: 'cozy evening' } })
    fireEvent.click(screen.getByRole('button', { name: 'Set' }))
    await screen.findByText('Warm and low.')
    expect(mock.calls.find((c) => c.action === 'hue.mood')?.input).toEqual({
      description: 'cozy evening',
    })
  })

  it('says which lights the bridge refused when a mood lands only in part', async () => {
    const { mock } = show()
    mock.handle(mood, () => ({
      ok: true,
      result: 'Warm and low.',
      lights_changed: 2,
      skipped_unreachable: 0,
      error: 'The bridge refused 1 light',
    }))
    fireEvent.click(await screen.findByRole('button', { name: /Describe a mood/ }))
    fireEvent.change(screen.getByLabelText('Describe a mood'), {
      target: { value: 'cozy evening' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set' }))
    await screen.findByText('Warm and low. The bridge refused 1 light.')
  })

  it('fits 340 px with eight rooms: no element is set wider and long names cut off', async () => {
    const many = (): Dash => {
      const base = data()
      const room = base.rooms[0]
      if (room === undefined) throw new Error('no room')
      base.rooms = Array.from({ length: 8 }, (_, i) => ({
        ...room,
        id: String(i + 1),
        name: `Example Room ${String(i + 1)} with a very long synthetic name`,
      }))
      return base
    }
    const { container } = show(many)
    await screen.findByRole('region', { name: /Example Room 8/ })
    expect(screen.getAllByRole('switch', { name: /Example Room .* on/ })).toHaveLength(8)
    // jsdom has no layout, so scrollWidth reads 0: instead no element may set a width over the
    // frame's, and every row's text column may shrink (min-width 0) with ellipsis on the name.
    for (const el of container.querySelectorAll<HTMLElement>('*')) {
      for (const w of [el.style.width, el.style.minWidth]) {
        if (w.endsWith('px')) expect(Number.parseFloat(w)).toBeLessThanOrEqual(340)
      }
    }
    for (const row of screen.getAllByRole('region', { name: /Example Room/ })) {
      const name = within(row).getByRole('button', { name: /Example Room/ })
      expect(name.style.textOverflow).toBe('ellipsis')
      expect(name.parentElement?.style.minWidth).toBe('0px')
    }
  })

  it('holds no inline colour values: colours come from the tokens, the lights or the presets', () => {
    const ui = join(import.meta.dirname, '../ui')
    for (const file of readdirSync(ui).filter((f) => f.endsWith('.tsx'))) {
      // The code without its comments, which name issues as "#356".
      const code = readFileSync(join(ui, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      expect(code.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d|hsla?\(\s*\d/g), file).toBeNull()
    }
  })

  it('shows each row its light rules as chips, and calls nothing until a click', async () => {
    const d = data()
    const [den, studio] = d.rooms
    if (den === undefined || studio === undefined) throw new Error('fixture')
    den.lights = [
      light('1', 'Desk lamp', true, { heldBy: 'signal' }),
      light('2', 'Shelf strip', true, { heldBy: 'game' }),
    ]
    d.signals = [
      {
        key: 'example-signal',
        target: { kind: 'light', id: '1' },
        colour: { hue: 43690, sat: 254 },
        show: 'steady',
        until: null,
        showing: ['1'],
        waiting: [],
      },
    ]
    const rules = [
      {
        id: 'core.lights1',
        title: 'Sunset → on 40%',
        summary: 'At sunset: turn Den on at 40%',
        on: true,
        reason: null,
        next: new Date(NOW.getTime() + 6 * 3_600_000).toISOString(),
        spec: {
          trigger: { sun: 'sunset' },
          actions: [{ call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 102 } }],
        },
      },
      {
        id: 'core.lights2',
        title: 'Timer ends → blue until cleared',
        summary: 'When a timer ends: show blue on Floor light until cleared',
        on: false,
        reason: 'Its light action is set to Ask.',
        next: null,
        spec: {
          trigger: { event: 'example.timerEnded' },
          actions: [
            {
              call: 'hue.signal',
              input: {
                target: { kind: 'light', id: '3' },
                colour: { hue: 43690, sat: 254 },
                key: 'example',
              },
            },
          ],
        },
      },
      {
        id: 'core.lights3',
        title: 'Late → all off',
        summary: 'At 23:30: turn every light off',
        on: true,
        reason: null,
        next: null,
        spec: {
          trigger: { at: '23:30' },
          actions: [{ call: 'hue.switchAll', input: { on: false } }],
        },
      },
    ]
    const mock = new MockCore()
      .handle(dashboard, () => d)
      .handle(clearSignal, () => ({ cleared: 1 }))
      .route('POST', '/v1/actions/automations.ownFor', () => ({ output: { rules } }))
      .route('POST', '/v1/actions/automations.switchOwn', () => ({
        output: { id: 'core.lights1', on: false },
      }))
      .route('POST', '/v1/actions/automations.removeOwn', () => ({
        output: { id: 'core.lights1', removed: true },
      }))
    client = mock.client({ plugin: 'hue' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    const row = await screen.findByRole('region', { name: 'Den' })
    const chip = await within(row).findByRole('button', { name: 'Sunset → on 40%' })
    expect(screen.getByRole('group', { name: 'Every light rules' }).textContent).toBe(
      'Late → all off',
    )
    // Mounting the body reads the list and nothing else.
    const sent = () => mock.requests.map((r) => [r.path, r.body])
    expect(sent()).toEqual([['/v1/actions/automations.ownFor', {}]])
    expect(mock.calls.map((c) => c.action)).toEqual(['hue.dashboard'])

    fireEvent.click(chip)
    const detail = within(row).getByRole('group', { name: 'Rule: Sunset → on 40%' })
    expect(detail.textContent).toContain('At sunset: turn Den on at 40%')
    expect(detail.textContent).toContain('Next: ')
    fireEvent.click(within(detail).getByRole('button', { name: 'Switch off' }))
    await waitFor(() => {
      expect(sent()).toContainEqual([
        '/v1/actions/automations.switchOwn',
        { id: 'core.lights1', on: false },
      ])
    })
    // Delete asks once more in place.
    fireEvent.click(within(detail).getByRole('button', { name: 'Delete' }))
    expect(sent().some(([path]) => path === '/v1/actions/automations.removeOwn')).toBe(false)
    fireEvent.click(within(detail).getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => {
      expect(sent()).toContainEqual(['/v1/actions/automations.removeOwn', { id: 'core.lights1' }])
    })

    // Opened, a light the game holds shows Red Light; a signalled one its colour with Clear.
    fireEvent.click(within(row).getByRole('button', { name: 'Den' }))
    // Each light of an opened room has its + Rule too (#1262).
    expect(within(row).getByRole('group', { name: 'Shelf strip rules' }).textContent).toBe(
      'Red Light+ Rule',
    )
    const lamp = within(row).getByRole('group', { name: 'Desk lamp rules' })
    expect(mock.calls.some((c) => c.action === 'hue.clearSignal')).toBe(false)
    fireEvent.click(within(lamp).getByRole('button', { name: 'Clear the signal' }))
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.clearSignal').map((c) => c.input)).toEqual([
        { key: 'example-signal' },
      ])
    })
    // A rule that is off is a muted chip on its own light.
    fireEvent.click(
      within(screen.getByRole('region', { name: 'Studio' })).getByRole('button', {
        name: 'Studio',
      }),
    )
    expect(
      screen.getByRole('button', { name: 'Timer ends → blue until cleared (off)' }).style.opacity,
    ).toBe('0.55')
  })

  it("says why a signal's Clear failed", async () => {
    const d = data()
    d.signals = [
      {
        key: 'example-signal',
        target: { kind: 'light', id: '1' },
        colour: { hue: 43690, sat: 254 },
        show: 'steady',
        until: null,
        showing: ['1'],
        waiting: [],
      },
    ]
    const mock = new MockCore()
      .handle(dashboard, () => d)
      .handle(clearSignal, () => {
        throw new MockActionError('bridge_down', 'The bridge did not answer.', 503)
      })
      .route('POST', '/v1/actions/automations.ownFor', () => ({ output: { rules: [] } }))
    client = mock.client({ plugin: 'hue' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    const row = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(within(row).getByRole('button', { name: 'Den' }))
    const lamp = within(row).getByRole('group', { name: 'Desk lamp rules' })
    fireEvent.click(within(lamp).getByRole('button', { name: 'Clear the signal' }))
    expect((await within(lamp).findByRole('alert')).textContent).toBe('The bridge did not answer.')
  })

  it("sets and clears a room's own timer from its opened panel, and its row counts down or says kept on (#1240)", async () => {
    const timed = (kept: boolean): Dash => {
      const d = data()
      const den = d.rooms[0]
      if (den !== undefined) {
        den.timer = {
          offAfterMinutes: 60,
          warnMinutes: 10,
          offAt: kept ? null : new Date(NOW.getTime() + 12 * 60_000).toISOString(),
          kept,
        }
      }
      return d
    }
    let kept = false
    const mock = new MockCore()
      .handle(dashboard, () => timed(kept))
      .handle(setRoomTimer, (input) => ({
        timer:
          input.offAfterMinutes === null
            ? null
            : { room: input.room, offAfterMinutes: input.offAfterMinutes, warnMinutes: 10 },
      }))
    client = mock.client({ plugin: 'hue' })
    render(
      <CoreProvider client={client}>
        <Widget />
      </CoreProvider>,
    )
    const den = await screen.findByRole('region', { name: 'Den' })
    expect(den.textContent).toContain('on 1h 5m · off in 12m')
    // Nothing is sent until the owner changes one.
    fireEvent.click(within(den).getByRole('button', { name: 'Den' }))
    const after = within(den).getByRole('combobox', { name: 'Den turns off after' })
    expect((after as HTMLSelectElement).value).toBe('60')
    fireEvent.change(within(den).getByRole('combobox', { name: 'Den warning' }), {
      target: { value: '5' },
    })
    // A new length keeps the warning the room has.
    fireEvent.change(after, { target: { value: '90' } })
    fireEvent.change(after, { target: { value: '' } })
    const studio = screen.getByRole('region', { name: 'Studio' })
    fireEvent.click(within(studio).getByRole('button', { name: 'Studio' }))
    // A room without one has no warning to pick yet.
    expect(within(studio).queryByRole('combobox', { name: 'Studio warning' })).toBeNull()
    fireEvent.change(within(studio).getByRole('combobox', { name: 'Studio turns off after' }), {
      target: { value: '30' },
    })
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.setRoomTimer').map((c) => c.input)).toEqual(
        [
          { room: '1', offAfterMinutes: 60, warnMinutes: 5 },
          { room: '1', offAfterMinutes: 90, warnMinutes: 10 },
          { room: '1', offAfterMinutes: null },
          { room: '2', offAfterMinutes: 30 },
        ],
      )
    })
    kept = true
    await act(async () => {
      mock.emit(updated, timed(true))
      await Promise.resolve()
    })
    await waitFor(() => {
      expect(screen.getByRole('region', { name: 'Den' }).textContent).toContain('· kept on')
    })
  })

  it('follows live updates', async () => {
    const { mock } = show()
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
