// @vitest-environment jsdom
// The rule builder in the Lights body (#1262): a routine and a signal made in the panel save as
// the specs expected, the event list is what core says the portals that are on send, the summary
// and dry run show before Save, Change saves with `replaces`, and a starting point saves nothing
// by itself. Synthetic rooms, lights, sensors, events and rules only.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { AutomationSpec } from '@silas/sdk'
import type { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { z } from 'zod'
import { dashboard, sensors, setRoomTimer } from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-03-01T12:00:00.000Z')

const light = (id: string, name: string) => ({
  id,
  name,
  on: true,
  reachable: true,
  bri: 254,
  color: '#ff2700',
  kind: 'color' as const,
  ct: { min: 153, max: 500 },
  hue: 0,
  sat: 254,
  ctNow: null,
})

type Dash = z.input<typeof dashboard.output>

const data = (): Dash => ({
  rooms: [
    {
      id: '1',
      name: 'Den',
      type: 'Room',
      anyOn: true,
      allOn: true,
      bri: 254,
      lightsOn: 1,
      lightsTotal: 1,
      onSince: NOW.toISOString(),
      colors: ['#ff2700'],
      lights: [light('7', 'Desk lamp')],
      scenes: [],
    },
  ],
  lightsOn: 1,
  lightsTotal: 1,
  error: null,
  updatedAt: NOW.toISOString(),
})

const EVENTS = [
  {
    topic: 'example.rang',
    portal: 'example',
    portalName: 'Example',
    label: 'the example timer rings',
    description: 'Sent when the example timer rings.',
    fields: [],
  },
  {
    topic: 'todo.timerStarted',
    portal: 'todo',
    portalName: 'To-do',
    label: null,
    description: 'Sent when a block starts, with its minutes. A short block counts too.',
    fields: ['minutes'],
  },
  {
    topic: 'todo.timerEnded',
    portal: 'todo',
    portalName: 'To-do',
    label: null,
    description: 'Sent when a block ends.',
    fields: ['minutes'],
  },
  {
    topic: 'hue.motion',
    portal: 'hue',
    portalName: 'Lights',
    label: 'a motion sensor sees motion',
    description: 'Sent when a motion sensor sees motion.',
    fields: ['sensorId'],
  },
]

/** A rule the builder made for the Den: on at sunset in warm white. */
const SUNSET = {
  id: 'core.lights1',
  title: 'Sunset → on 60% warm white',
  summary: 'At sunset: turn the Den on',
  on: true,
  reason: null,
  next: null,
  spec: {
    trigger: { sun: 'sunset' },
    conditions: [],
    actions: [{ call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 152, ct: 454 } }],
  },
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

interface Body {
  title?: string
  spec?: unknown
  replaces?: string
}

function show(rules: unknown[] = []) {
  const mock = new MockCore()
    .handle(dashboard, data)
    .handle(sensors, (input) => ({
      choices:
        input.kind === 'motion'
          ? [{ id: '41', label: 'Hall sensor' }]
          : [{ id: '42', label: 'Desk dimmer' }],
    }))
    .handle(setRoomTimer, (input) => ({
      timer:
        input.offAfterMinutes === null
          ? null
          : { room: input.room, offAfterMinutes: input.offAfterMinutes, warnMinutes: 10 },
    }))
    .route('POST', '/v1/actions/automations.ownFor', () => ({ output: { rules } }))
    .route('POST', '/v1/actions/automations.eventsFor', () => ({ output: { events: EVENTS } }))
    .route('POST', '/v1/actions/automations.checkOwn', () => ({
      output: {
        problems: [],
        summary: 'A synthetic summary',
        on: false,
        reason: 'Its light action is set to Ask.',
        next: null,
        fires: true,
        verdict: 'it would run at its next time',
        warnings: [],
      },
    }))
    .route('POST', '/v1/actions/automations.saveOwn', (body) => ({
      output: { id: (body as Body).replaces ?? 'core.lights2', on: true, reason: null },
    }))
  client = mock.client({ plugin: 'hue' })
  render(
    <CoreProvider client={client}>
      <Widget />
    </CoreProvider>,
  )
  const sent = (path: string) =>
    mock.requests
      .filter((r) => r.path === `/v1/actions/automations.${path}`)
      .map((r) => r.body as Body)
  return { mock, sent }
}

async function openDen() {
  const den = await screen.findByRole('region', { name: 'Den' })
  fireEvent.click(within(den).getByRole('button', { name: 'Den' }))
  return den
}

const pick = (name: string, value: string, root: HTMLElement) => {
  fireEvent.change(within(root).getByRole('combobox', { name }), { target: { value } })
}

describe('the rule builder', () => {
  it('saves a routine made in the panel as the spec expected, after its summary and dry run', async () => {
    const { sent } = show()
    const den = await openDen()
    fireEvent.click(within(den).getByRole('button', { name: 'New rule for Den' }))
    const panel = within(den).getByRole('group', { name: 'New rule for Den' })
    pick('When', 'sun', panel)
    pick('Before or after', '-15', panel)
    fireEvent.click(within(panel).getByRole('checkbox', { name: 'Dark out' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Warm white' }))
    fireEvent.change(within(panel).getByRole('slider', { name: 'Brightness' }), {
      target: { value: '40' },
    })
    pick('Then', 'm:30', panel)
    const spec = {
      trigger: { sun: 'sunset', offsetMinutes: -15 },
      conditions: [{ sun: 'down' }],
      actions: [
        { call: 'hue.apply', input: { kind: 'room', id: '1', on: true, bri: 102, ct: 454 } },
        { wait: { minutes: 30 } },
        { call: 'hue.apply', input: { kind: 'room', id: '1', on: false } },
      ],
    }
    // The summary and the dry run show before Save, from core's check of this very spec.
    await within(panel).findByText('Dry run: it would run at its next time')
    within(panel).getByText('A synthetic summary')
    within(panel).getByText('Saves off: Its light action is set to Ask.')
    expect(sent('checkOwn').at(-1)).toEqual({ spec })
    expect(sent('saveOwn')).toEqual([])
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(sent('saveOwn')).toEqual([
        { title: 'Sunset −15 min → on 40% warm white for 30 min', spec },
      ])
    })
    // Saved on: the panel closes, and the list is read again.
    await waitFor(() => {
      expect(within(den).queryByRole('group', { name: 'New rule for Den' })).toBeNull()
    })
    expect(sent('ownFor').length).toBeGreaterThan(1)
  })

  it('says once why a rule saves off, and names the panel by the rule once it saved', async () => {
    const { mock, sent } = show()
    const why = 'It uses the sun, and no location is set: set one in Settings.'
    mock
      .route('POST', '/v1/actions/automations.checkOwn', () => ({
        output: {
          problems: [],
          summary: 'A synthetic summary',
          on: false,
          reason: why,
          next: null,
          fires: false,
          verdict: 'it would not run now: no location set',
          warnings: [],
        },
      }))
      .route('POST', '/v1/actions/automations.saveOwn', () => ({
        output: { id: 'core.lights2', on: false, reason: why },
      }))
    const den = await openDen()
    fireEvent.click(within(den).getByRole('button', { name: 'New rule for Den' }))
    const panel = within(den).getByRole('group', { name: 'New rule for Den' })
    pick('When', 'sun', panel)
    await within(panel).findByText(`Saves off: ${why}`)
    expect(within(panel).queryByText(/^Dry run/)).toBeNull()
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await within(panel).findByText(`Saved, and off: ${why}`)
    expect(within(panel).queryByText(/^Saves off/)).toBeNull()
    const title = sent('saveOwn')[0]?.title ?? ''
    expect(title).not.toBe('')
    expect(within(panel).getByText(title, { selector: 'span' })).toBeTruthy()
    expect(within(panel).queryByText('New rule for Den')).toBeNull()
  })

  it('lists the events of the portals that are on, and saves a signal on a light until one', async () => {
    const { sent } = show()
    const den = await openDen()
    fireEvent.click(within(den).getByRole('button', { name: 'New rule for Desk lamp' }))
    const panel = within(den).getByRole('group', { name: 'New rule for Desk lamp' })
    await waitFor(() => {
      expect(
        within(within(panel).getByRole('combobox', { name: 'When' })).getByRole('option', {
          name: 'On another portal’s event',
        }),
      ).toBeTruthy()
    })
    pick('When', 'event', panel)
    // Its own sensors are When's own kinds: the list is the other portals' events, by group.
    const list = within(panel).getByRole('combobox', { name: 'Event' })
    expect(
      within(list)
        .getAllByRole('group')
        .map((g) => g.getAttribute('label')),
    ).toEqual(['Example', 'To-do'])
    expect(
      within(list)
        .getAllByRole('option')
        .map((o) => [o.textContent, o.getAttribute('title')]),
    ).toEqual([
      ['the example timer rings', 'Sent when the example timer rings.'],
      [
        'Sent when a block starts, with its minutes. A short block counts too.',
        'Sent when a block starts, with its minutes. A short block counts too.',
      ],
      ['Sent when a block ends.', 'Sent when a block ends.'],
    ])
    pick('Event', 'example.rang', panel)
    fireEvent.click(within(panel).getByRole('button', { name: 'Signal' }))
    fireEvent.click(within(panel).getByRole('button', { name: 'Green' }))
    pick('Show', 'pulse', panel)
    // Until lists the events under their portals too, each in a few words.
    const until = within(panel).getByRole('combobox', { name: 'Until' })
    expect(
      within(until)
        .getAllByRole('group')
        .map((g) => [
          g.getAttribute('label'),
          within(g)
            .getAllByRole('option')
            .map((o) => o.textContent),
        ]),
    ).toEqual([
      ['Example', ['Until the example timer rings']],
      ['To-do', ['Until a block starts', 'Until a block ends']],
    ])
    pick('Until', 'e:todo.timerEnded', panel)
    await within(panel).findByText('A synthetic summary')
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(sent('saveOwn')).toHaveLength(1)
    })
    const [saved] = sent('saveOwn')
    const key = `rule-light7-${NOW.getTime().toString(36)}`
    expect(saved).toEqual({
      title: 'When the example timer rings → green pulse until a block ends',
      spec: {
        trigger: { event: 'example.rang' },
        conditions: [],
        actions: [
          {
            call: 'hue.signal',
            input: {
              target: { kind: 'light', id: '7' },
              colour: { hue: 21845, sat: 254 },
              show: 'pulse',
              key,
            },
          },
          { wait: { minutes: 720, until: { event: 'todo.timerEnded' }, onEvent: 'continue' } },
          { call: 'hue.clearSignal', input: { key } },
        ],
      },
    })
  })

  it('opens a rule from its chip with Change, and saves it over the old one with replaces', async () => {
    const { sent } = show([SUNSET])
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(await within(den).findByRole('button', { name: SUNSET.title }))
    fireEvent.click(within(den).getByRole('button', { name: 'Change' }))
    const panel = within(den).getByRole('group', { name: `Change ${SUNSET.title}` })
    expect(within(panel).getByRole<HTMLSelectElement>('combobox', { name: 'When' }).value).toBe(
      'sun',
    )
    pick('Before or after', '15', panel)
    await within(panel).findByText('A synthetic summary')
    expect(sent('checkOwn').at(-1)?.replaces).toBe('core.lights1')
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(sent('saveOwn')).toEqual([
        {
          title: SUNSET.title,
          replaces: 'core.lights1',
          spec: { ...SUNSET.spec, trigger: { sun: 'sunset', offsetMinutes: 15 } },
        },
      ])
    })
  })

  it('opens a rule saved from an untouched new panel in Change, not as made another way', async () => {
    const first = show()
    const den = await openDen()
    fireEvent.click(within(den).getByRole('button', { name: 'New rule for Den' }))
    const panel = within(den).getByRole('group', { name: 'New rule for Den' })
    await within(panel).findByText('A synthetic summary')
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(first.sent('saveOwn')).toHaveLength(1)
    })
    const [saved] = first.sent('saveOwn')
    cleanup()
    client?.close()
    // As core keeps it: its defaults filled in.
    const kept = { ...SUNSET, title: saved?.title ?? '', spec: AutomationSpec.parse(saved?.spec) }
    show([kept])
    const again = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(await within(again).findByRole('button', { name: kept.title }))
    fireEvent.click(within(again).getByRole('button', { name: 'Change' }))
    within(again).getByRole('group', { name: `Change ${kept.title}` })
    expect(within(again).queryByText(/Made another way/)).toBeNull()
  })

  it('shows an offset and a length its menus do not list as themselves', async () => {
    const off = (on: boolean) => ({ call: 'hue.apply', input: { kind: 'room', id: '1', on } })
    const odd = {
      ...SUNSET,
      title: 'Sunset −20 min → on for 45 min',
      spec: {
        trigger: { sun: 'sunset', offsetMinutes: -20 },
        conditions: [],
        actions: [SUNSET.spec.actions[0], { wait: { minutes: 45 } }, off(false)],
      },
    }
    show([odd])
    const den = await screen.findByRole('region', { name: 'Den' })
    fireEvent.click(await within(den).findByRole('button', { name: odd.title }))
    fireEvent.click(within(den).getByRole('button', { name: 'Change' }))
    const panel = within(den).getByRole('group', { name: `Change ${odd.title}` })
    const chosen = (name: string) => {
      const s = within(panel).getByRole<HTMLSelectElement>('combobox', { name })
      return s.selectedOptions[0]?.textContent
    }
    expect(chosen('Before or after')).toBe('20 min before')
    expect(chosen('Then')).toBe('Off after 45 min')
  })

  it('fills the parts from each starting point and saves nothing until Save', async () => {
    const { mock, sent } = show()
    const den = await openDen()
    fireEvent.click(within(den).getByRole('button', { name: 'New rule for Den' }))
    const panel = within(den).getByRole('group', { name: 'New rule for Den' })
    const starts = within(panel).getByRole('group', { name: 'Starting points' })
    await waitFor(() => {
      expect(
        within(starts)
          .getAllByRole('button')
          .map((b) => b.textContent),
      ).toEqual([
        'On at sunset',
        'Off at bedtime',
        'Wake-up fade',
        'Motion night light',
        'Focus while a timer runs',
        'Signal when a timer ends',
        'Off after a while',
      ])
    })
    const when = () =>
      within(panel).getByRole<HTMLSelectElement>('combobox', { name: 'When' }).value
    fireEvent.click(within(starts).getByRole('button', { name: 'Motion night light' }))
    expect(when()).toBe('motion')
    expect(
      within(panel).getByRole<HTMLInputElement>('checkbox', { name: 'Dark out' }).checked,
    ).toBe(true)
    fireEvent.click(within(starts).getByRole('button', { name: 'Signal when a timer ends' }))
    expect(when()).toBe('event')
    expect(within(panel).getByRole('button', { name: 'Signal' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    for (const name of [
      'On at sunset',
      'Off at bedtime',
      'Wake-up fade',
      'Focus while a timer runs',
    ]) {
      fireEvent.click(within(starts).getByRole('button', { name }))
    }
    expect(when()).toBe('event')
    fireEvent.click(within(starts).getByRole('button', { name: 'Off after a while' }))
    // The room's own timer: no When, and no rule.
    expect(within(panel).queryByRole('combobox', { name: 'When' })).toBeNull()
    pick('Turns off after', '90', panel)
    expect(sent('saveOwn')).toEqual([])
    expect(mock.calls.filter((c) => c.action === 'hue.setRoomTimer')).toEqual([])
    fireEvent.click(within(panel).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(mock.calls.filter((c) => c.action === 'hue.setRoomTimer').map((c) => c.input)).toEqual(
        [{ room: '1', offAfterMinutes: 90 }],
      )
    })
    expect(sent('saveOwn')).toEqual([])
  })
})
