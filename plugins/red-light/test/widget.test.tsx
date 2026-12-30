// @vitest-environment jsdom
// Red Light's widget (#491, #588), on MockCore with invented portals and synthetic days.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { Button, Toggle, WidgetOpenContext } from '@silas/ui'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftRule, score, type DayMark, type Score } from '../contract.ts'
import Widget from '../ui/index.tsx'
import { dayOf as ruleDay } from '../ui/rules.tsx'

const NOW = new Date('2026-11-19T12:00:00.000Z')
const A = 'example-portal.goalA'
/** 6 to 19 Nov, each day's worst outcome: the 7 before the period, then the period. */
const MARKS: DayMark[] = [
  ...['none', 'dodged', 'failed', 'dodged', 'none', 'late', 'dodged'],
  ...['dodged', 'none', 'failed', 'failed', 'none', 'late', 'dodged'],
] as DayMark[]
const dayOf = (i: number) => `2026-11-${String(6 + i).padStart(2, '0')}`

const base = (over: Partial<Score> = {}): Score => ({
  period: { from: '2026-11-13', to: '2026-11-19' },
  last7: {
    dodged: 2,
    late: 1,
    failed: 2,
    unlit: 1,
    lateSeconds: { typical: 720, fastest: 720, longest: 720 },
  },
  previous7: { dodged: 3, late: 1, failed: 1 },
  days: MARKS.map((mark, i) => ({ day: dayOf(i), mark })),
  recent: [
    { day: '2026-11-19', nudge: A, outcome: 'dodged', redSeconds: null },
    { day: '2026-11-18', nudge: A, outcome: 'late', redSeconds: 720 },
    { day: '2026-11-16', nudge: A, outcome: 'failed', redSeconds: 3900 },
    // A goal core no longer names, whose end was lost.
    { day: '2026-11-15', nudge: 'example-gone.goalB', outcome: 'failed', redSeconds: null },
    { day: '2026-11-13', nudge: A, outcome: 'dodged', redSeconds: null },
    { day: '2026-11-12', nudge: A, outcome: 'dodged', redSeconds: null },
    { day: '2026-11-11', nudge: A, outcome: 'late', redSeconds: 600 },
  ],
  allTime: {
    dodged: 34,
    late: 12,
    failed: 3,
    fastestLateSeconds: 45,
    longRed: 2,
    cleanWeeks: 2,
    recordWeek: { week: '2026-11-09', measure: 'dodged', count: 5 },
  },
  anyRuns: true,
  red: null,
  overdue: [],
  paused: null,
  at: NOW.toISOString(),
  ...over,
})
const RED = {
  since: '2026-11-19T11:48:00.000Z',
  open: true,
  nudges: [A],
}
/** Paused the evening before NOW, on the owner's clock (UTC on MockCore). */
const PAUSED = { since: '2026-11-18T21:14:00.000Z' }

const nudge = (
  portal: string,
  goal: string,
  title: string,
  nextStart: string | null = null,
  name = `${portal}.goalA`,
) => ({ name, portal, glyph: 'generic', title, goal, lock: true, nextStart })
const TWO = [
  nudge('example-portal', 'Zorb the widget', 'Example Portal'),
  nudge('example-other', 'Plink the gadget', 'Example Other'),
]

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

/**
 * The widget on MockCore; `nudges` answers GET /v1/nudges, or it 404s; `lights` answers the
 * lights portal's list, or it can't be read; `open` is how a body opens another portal.
 */
function show(
  s: () => Score,
  nudges?: object[],
  lights?: object[],
  open?: (portal: string) => void,
) {
  const mock = new MockCore().handle(score, s)
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (nudges !== undefined && url.pathname === '/v1/nudges') {
      return new Response(JSON.stringify({ nudges }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (lights !== undefined && url.pathname === '/v1/actions/hue.lights') {
      return Response.json({ output: { choices: lights } })
    }
    return mock.fetch(input, init)
  }
  client = new CoreClient({
    baseUrl: 'http://core.test',
    token: mock.token,
    plugin: 'red-light',
    fetch,
    WebSocket: mock.WebSocket,
  })
  const widget =
    open === undefined
      ? createElement(Widget)
      : createElement(WidgetOpenContext.Provider, { value: open }, createElement(Widget))
  const view = render(createElement(CoreProvider, { client, children: widget }))
  return { mock, view }
}

describe('the Red Light widget', () => {
  const sections = (view: ReturnType<typeof render>) =>
    [...(view.container.querySelector('[data-rl-body]')?.children ?? [])]
      .map((c) => c.getAttribute('aria-label'))
      .filter((l) => l !== null)

  it('leads with the alarm while a light is red: the goal, the time since counting every second, and what ends it (#701)', async () => {
    // The seconds come from a clock the test fakes: Date and the interval that ticks it.
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(NOW)
    const { view } = show(() => base({ red: RED }), TWO)
    await screen.findByText('Zorb the widget is overdue')
    const alarm = view.container.querySelector('[data-rl-body]')?.firstElementChild
    expect(alarm?.getAttribute('data-alarm')).toBe('red')
    // The outcomes right under the alarm, then the rules and bulbs, all time last.
    expect(sections(view)).toEqual(['Alarm', 'Last 7 days', 'Rules', 'Bulbs', 'All time'])
    const since = () => view.container.querySelector('[data-time-since]')?.textContent
    expect(since()).toBe('for00:12:00')
    expect(alarm?.textContent).toContain('Ends when Zorb the widget is done.')
    // Only the goal that is red, never the other lock nudge.
    expect(screen.queryByText(/Plink the gadget/)).toBeNull()
    act(() => {
      vi.advanceTimersByTime(3000)
    })
    expect(since()).toBe('for00:12:03')
    // Nothing ends a lock: with no rule on, the only buttons are the recent runs' and all time's.
    expect(screen.queryAllByRole('button').map((b) => b.textContent)).toEqual([
      'Show 2 more',
      'All time ›',
    ])
  })

  it('says a rule holds the light while it is red with no goal’s run open (#1418)', async () => {
    const byRule = { since: '2026-11-19T11:48:00.000Z', open: false, nudges: [] }
    const { view } = show(() => base({ red: byRule }), TWO)
    await screen.findByText('A rule holds a light red')
    const alarm = view.container.querySelector('[data-alarm]')
    expect(alarm?.getAttribute('data-alarm')).toBe('red')
    expect(alarm?.textContent).toMatch(/^Red since /)
    expect(view.container.querySelector('[data-time-since]')?.textContent).toBe('for00:12:00')
    expect(alarm?.textContent).toContain('Ends when its rule lets go.')
    // No goal is named or called overdue.
    expect(alarm?.textContent).not.toMatch(/overdue|goal|is done/i)
  })

  it('shows a goal overdue with no light held as quieter than red, never as a red light (#673)', async () => {
    const { view } = show(() => base({ overdue: ['example-portal.goalA'] }), TWO)
    await screen.findByText('Zorb the widget is overdue')
    expect(view.container.querySelector('[data-alarm]')?.getAttribute('data-alarm')).toBe('overdue')
    expect(view.container.querySelector('[data-time-since]')).toBeNull()
    // The portal's own name aside, nothing calls it red.
    expect(view.container.textContent.replace('Red Light', '')).not.toMatch(/red light|is red/i)
    cleanup()
    client?.close()
    show(() => base({ overdue: ['example-portal.goalA'] }))
    await screen.findByText('Overdue')
  })

  it('says what is next and when with nothing red, counting down, amber in its last 30 minutes', async () => {
    const soon = new Date(NOW.getTime() + 20 * 60_000).toISOString()
    const goal = { ...nudge('example-portal', 'Zorb', 'Example Portal', soon), time: '12:20' }
    const { view } = show(() => base(), [goal])
    await screen.findByText('Zorb by 12:20')
    const alarm = view.container.querySelector('[data-alarm]')
    expect(alarm?.getAttribute('data-alarm')).toBe('next')
    expect(view.container.querySelector('[data-next]')?.textContent).toMatch(/^Next at /)
    expect(view.container.querySelector('[data-soon]')?.textContent).toBe('in00:20:00')
    cleanup()
    client?.close()
    const clear = show(() => base(), [], [])
    await screen.findByText('No light is red')
    expect(clear.view.container.querySelector('[data-alarm]')?.getAttribute('data-alarm')).toBe(
      'clear',
    )
  })

  it('never says all clear when no bulb can be read: Lights isn’t set up yet, with the way there (#1496)', async () => {
    const open = vi.fn()
    const { view } = show(() => base(), [], undefined, open)
    await screen.findByText("Lights isn't set up yet")
    const alarm = view.container.querySelector('[data-alarm]')
    expect(alarm?.getAttribute('data-alarm')).toBe('no-lights')
    expect(view.container.textContent).not.toMatch(/all clear|no light is red/i)
    fireEvent.click(screen.getByRole('button', { name: 'Open Lights' }))
    expect(open).toHaveBeenCalledWith('hue')
    cleanup()
    client?.close()
    // With no way to open it from here, the line names Lights' page instead.
    show(() => base(), [])
    await screen.findByText("Lights isn't set up yet")
    expect(screen.getByRole('region', { name: 'Alarm' }).textContent).toContain(
      "Set it up on Lights' page.",
    )
    expect(screen.queryByRole('button', { name: 'Open Lights' })).toBeNull()
  })

  it('writes the alarm’s cap lines in the rules’ 24-hour form on a 12-hour screen (#1074)', async () => {
    // A screen whose own locale writes 12-hour times: undefined resolves to en-US.
    const Real = Intl.DateTimeFormat
    class TwelveHour extends Real {
      constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
        super(locales ?? 'en-US', options)
      }
    }
    Intl.DateTimeFormat = TwelveHour as typeof Intl.DateTimeFormat
    try {
      expect(
        new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' }).format(NOW),
      ).toBe('12 PM')
      // Nothing red, an invented rule due at 09:00 on the owner's clock (UTC on MockCore).
      vi.setSystemTime(new Date('2026-11-19T08:00:00.000Z'))
      const due = { ...nudge('example-portal', 'Zorb', 'Example Portal'), time: '09:00' }
      const next = { ...due, nextStart: '2026-11-19T09:00:00.000Z' }
      const first = show(() => base(), [next])
      await waitFor(() => {
        expect(first.view.container.querySelector('[data-next]')?.textContent).toBe('Next at 09:00')
      })
      cleanup()
      client?.close()
      // The same rule red since 21:14.
      vi.setSystemTime(new Date('2026-11-19T21:30:00.000Z'))
      const red = { ...RED, since: '2026-11-19T21:14:00.000Z' }
      show(() => base({ red }), [due])
      expect(await screen.findByText('Red since 21:14')).toBeTruthy()
    } finally {
      Intl.DateTimeFormat = Real
    }
  })

  it('shows the last 7 days as three outcomes in their tones, how long late lights were red, and the 7 before', async () => {
    const { view, mock } = show(() => base(), TWO)
    await screen.findByText('Last 7 days')
    const outcomes = () =>
      [...view.container.querySelectorAll('[data-outcome]')].map((o) => [
        o.getAttribute('data-tone'),
        o.textContent,
      ])
    expect(outcomes()).toEqual([
      ['plain', 'Dodged2done before the time'],
      ['warn', 'Late1done after the light went red'],
      ['bad', 'Failed2never done'],
    ])
    expect(view.container.querySelector('[data-period]')?.textContent).toMatch(
      /^(13 Nov to 19 Nov|Nov 13 to Nov 19)$/,
    )
    const text = (attr: string) => view.container.querySelector(`[data-${attr}]`)?.textContent
    expect(text('late')).toBe('The late light was red 12 min')
    expect(text('previous')).toBe('The 7 days before: 3 dodged · 1 late · 1 failed')
    expect(text('unlit')).toBe('1 more came due with no light held')
    // Only the rolling score is read: no week is asked for.
    const inputs = mock.calls.filter((c) => c.action === 'red-light.score').map((c) => c.input)
    expect(inputs.every((i) => JSON.stringify(i) === '{}')).toBe(true)
    cleanup()
    client?.close()
    // Several late lights: the middle one, the quickest and the longest; a zero is muted.
    const last7 = { dodged: 0, late: 3, failed: 0, unlit: 0 }
    const lateSeconds = { typical: 720, fastest: 40, longest: 3900 }
    const none = { dodged: 0, late: 0, failed: 0 }
    const many = show(() => base({ last7: { ...last7, lateSeconds }, previous7: none }))
    await screen.findByText('Last 7 days')
    expect(many.view.container.querySelector('[data-late]')?.textContent).toBe(
      'Late lights were red 12 min typically · fastest 40 s · longest 1 h 05 min',
    )
    expect(
      [...many.view.container.querySelectorAll('[data-outcome]')].map((o) =>
        o.getAttribute('data-tone'),
      ),
    ).toEqual(['muted', 'warn', 'muted'])
    expect(many.view.container.querySelector('[data-previous]')).toBeNull()
    expect(many.view.container.querySelector('[data-unlit]')).toBeNull()
  })

  it('draws the 14 days by their worst outcome, the period apart, and a recent row for each outcome', async () => {
    const red = base().days.map((d) =>
      d.day === '2026-11-19' ? { ...d, mark: 'red' as const } : d,
    )
    const { view } = show(() => base({ days: red }), TWO)
    await screen.findByText('Recent')
    const days = [...view.container.querySelectorAll('[data-day]')]
    expect(days.map((d) => d.getAttribute('data-day'))).toEqual([...MARKS.slice(0, 13), 'red'])
    expect(days[12]?.getAttribute('title')).toMatch(/^Wed,? (18 Nov|Nov 18): late$/)
    expect(view.container.querySelector('[data-today]')?.getAttribute('title')).toMatch(
      /: red now$/,
    )
    // The period's 7 sit apart from the 7 before.
    expect(days[6]?.parentElement).not.toBe(days[7]?.parentElement)
    expect(days[7]?.parentElement).toBe(days[13]?.parentElement)
    expect(view.container.querySelector('[data-legend]')?.textContent).toBe('DodgedLateFailed')
    // One row a run: the day, the goal, how it went, and how long a late or failed light was red.
    const rows = () =>
      [...view.container.querySelectorAll('[data-run]')].map((r) =>
        [...r.children].map((c) => c.textContent),
      )
    expect(rows().slice(0, 2)).toEqual([
      ['Today', 'Zorb the widget', 'Dodged', ''],
      ['Yesterday', 'Zorb the widget', 'Late', 'red 12 min'],
    ])
    expect(rows()[2]?.[0]).toMatch(/^Mon,? (16 Nov|Nov 16)$/)
    expect(rows()[2]?.slice(1)).toEqual(['Zorb the widget', 'Failed', 'red 1 h 05 min'])
    // A goal core no longer names, whose end was lost: failed, with no time.
    expect(rows()[3]?.slice(1)).toEqual(['A goal', 'Failed', ''])
    expect(rows()).toHaveLength(5)
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(rows()).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(rows()).toHaveLength(5)
  })

  it('folds all time behind one button at every width', async () => {
    show(() => base())
    await screen.findByText('Last 7 days')
    expect(screen.queryByText('Best week')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All time ›' }))
    const allTime = screen.getByRole('region', { name: 'All time' })
    const panels: [string, string][] = [
      ['Dodged', '34'],
      ['Late', '12'],
      ['Failed', '3'],
      ['Fastest late', '45 s'],
      ['Red over 4 h', '2'],
      ['Clean weeks', '2'],
    ]
    for (const [label, value] of panels) {
      expect(within(allTime).getByText(label).parentElement?.textContent).toContain(value)
    }
    within(allTime).getByText(/^dodged, week of (9 Nov|Nov 9)$/)
    fireEvent.click(screen.getByRole('button', { name: 'Less' }))
    expect(screen.queryByText('Best week')).toBeNull()
  })

  it('shows nothing to count before any lock nudge has run', async () => {
    show(() => base({ anyRuns: false, recent: [] }))
    await screen.findByText('Nothing to count yet')
    expect(screen.queryByText('Last 7 days')).toBeNull()
    expect(screen.queryByRole('button', { name: 'All time ›' })).toBeNull()
  })

  it('says why the score could not be read, and Loading… only while it is on its way', async () => {
    show(() => {
      throw new MockActionError('example_refused', 'The score could not be read.', 409)
    })
    expect(screen.getByText('Loading…')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toBe('The score could not be read.')
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('names a goal’s run by its goal’s title and a nudge’s own run by its goal (#1476)', async () => {
    const DAILY = 'example-list.daily'
    const goal = (title: string, key: string) => ({
      ...nudge('example-list', title, 'Example List', null, DAILY),
      key,
      ownerGoals: true,
      lockStep: true,
      time: '22:00',
    })
    const red = { ...RED, nudges: [DAILY], runs: [{ nudge: DAILY, key: 'item-b' }] }
    const recent: Score['recent'] = [
      { day: '2026-11-19', nudge: DAILY, key: 'item-a', outcome: 'late', redSeconds: 720 },
      { day: '2026-11-18', nudge: A, outcome: 'dodged', redSeconds: null },
    ]
    const own = nudge('example-portal', 'Zorb the widget', 'Example Portal')
    const views = [own, goal('Item A', 'item-a'), goal('Item B', 'item-b')]
    const { view } = show(() => base({ red, recent }), views)
    await screen.findByText('Item B is overdue')
    const alarm = view.container.querySelector('[data-alarm]')
    expect(alarm?.textContent).toContain('Ends when Item B is done.')
    expect(alarm?.textContent).not.toContain('Item A')
    // Recent names the goal's run by its title, the nudge's own run by its goal.
    const rows = [...view.container.querySelectorAll('[data-run]')].map((r) =>
      [...r.children].map((c) => c.textContent),
    )
    expect(rows).toEqual([
      ['Today', 'Item A', 'Late', 'red 12 min'],
      ['Yesterday', 'Zorb the widget', 'Dodged', ''],
    ])
  })

  it('uses tokens, never inline colour values, and sets no width above the frame', () => {
    for (const file of ['index.tsx', 'rules.tsx']) {
      const source = readFileSync(join(import.meta.dirname, '../ui', file), 'utf8')
      expect(source).not.toMatch(/['"`]#[0-9a-fA-F]{3,8}['"`]|rgba?\(|hsla?\(/)
      expect(source).not.toMatch(/width: (3\d\d|[4-9]\d\d)/)
    }
  })
})

describe('the bulbs and their rules (ADR-0037, #644)', () => {
  const lock = (goal: string, lights: string[], over: object = {}) => ({
    ...nudge('example-portal', goal, 'Example Portal'),
    lockStep: true,
    time: '10:00',
    room: null,
    lights,
    ...over,
  })
  const bulb = (id: string, label: string, room: string | null, over: object = {}) => ({
    id,
    label,
    room,
    kind: 'color',
    reachable: true,
    locked: false,
    ...over,
  })
  const LIGHTS = [
    bulb('1', 'Example Lamp', 'Workshop'),
    bulb('2', 'Shelf Strip', 'Workshop', { locked: true }),
    bulb('3', 'Desk Glow', 'Loft', { reachable: false }),
    bulb('4', 'Spare Bulb', null),
    bulb('5', 'Wall Wash', 'Loft', { kind: 'ambiance' }),
    bulb('6', 'Step Light', 'Loft', { kind: 'dimmable' }),
  ]

  /** The widget with core's actions and the lights portal answered, every POST noted. */
  function showRules(
    nudges: object[],
    lights: object[] | null = LIGHTS,
    draft?: () => unknown,
    lock?: object,
    /** To-do's Daily items, as `todo.dailyItems` answers them; none answers a 404. */
    daily?: object,
    /** The score as it is when read. */
    scoreNow: () => Score = () => base({ red: RED }),
  ) {
    const posts: { name: string; body: unknown }[] = []
    // A plain line core's owner actions refuse with, while set.
    let refusal: string | null = null
    const mock = new MockCore().handle(score, scoreNow)
    if (draft !== undefined) mock.handle(draftRule, draft as never)
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const name = /^\/v1\/actions\/(hue\.\w+|nudges\.\w+)$/.exec(url.pathname)?.[1]
      if (url.pathname === '/v1/nudges') return Response.json({ nudges, lock })
      // A read, never one of core's owner actions: not noted with them.
      if (url.pathname === '/v1/actions/todo.dailyItems') {
        return daily === undefined
          ? Response.json({ error: { code: 'unknown_action', message: 'no' } }, { status: 404 })
          : Response.json({ output: daily })
      }
      if (name !== undefined) {
        posts.push({
          name,
          body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as unknown,
        })
        if (name.startsWith('nudges.') && refusal !== null) {
          return Response.json({ error: 'bad_light', message: refusal }, { status: 409 })
        }
        if (name === 'hue.lights' && lights === null) {
          return Response.json(
            { error: { code: 'unknown_action', message: 'no' } },
            { status: 404 },
          )
        }
        const output =
          name === 'hue.rooms'
            ? { choices: [{ id: '7', label: 'Example Room' }] }
            : name === 'hue.lights'
              ? { choices: lights }
              : {}
        return Response.json({ output })
      }
      return mock.fetch(input, init)
    }
    client = new CoreClient({
      baseUrl: 'http://core.test',
      token: mock.token,
      plugin: 'red-light',
      fetch,
      WebSocket: mock.WebSocket,
    })
    const view = render(createElement(CoreProvider, { client, children: createElement(Widget) }))
    const core = () => posts.filter((p) => p.name.startsWith('nudges.'))
    const refuse = (line: string | null) => {
      refusal = line
    }
    return { view, posts, core, mock, refuse }
  }
  const rows = (view: ReturnType<typeof render>) =>
    [...view.container.querySelectorAll('[data-bulb-rule]')].map(
      // The ledger line; the come-back line under it is read on its own (#674).
      (r) => `${r.getAttribute('data-bulb-rule') ?? ''}: ${r.firstElementChild?.textContent ?? ''}`,
    )

  it('lists every rule as a table row, its rule under the alarm, and every bulb as a lamp by room (#701)', async () => {
    const t = showRules([
      lock('Example Goal', ['1', '2', '3']),
      lock('Other Goal', [], { name: 'example-portal.goalB', lock: false }),
    ])
    await screen.findByText('Example Lamp')
    // The count of rules in the number face, in its own span (desktop-console.md, section 3).
    const count = screen.getByRole('region', { name: 'Rules' }).querySelector('h3 span span')
    expect(count?.textContent).toBe('3')
    // One row a rule: the goal, when, the bulb and its room, its state as a chip, Delete.
    expect(rows(t.view)).toEqual([
      'armed: Example Goalby 10:00Example Lamp · WorkshopArmedDelete',
      'red: Example Goalby 10:00Shelf Strip · WorkshopRed now · 12 minDelete',
      'unreachable: Example Goalby 10:00Desk Glow · LoftUnreachableDelete',
    ])
    // The alarm's rule, drawn from the rule itself: the goal, its deadline, the bulbs it holds.
    expect(
      [...(t.view.container.querySelector('[data-rule-chips]')?.children ?? [])].map(
        (c) => c.textContent,
      ),
    ).toEqual([
      'Example Goal',
      'by 10:00',
      'Example Lamp · Workshop',
      'Shelf Strip · Workshop',
      'Desk Glow · Loft',
    ])
    // Every colour bulb a lamp by room, no room last: red, with a rule, or free.
    const lamps = screen.getByRole('region', { name: 'Bulbs' })
    expect(
      [...lamps.querySelectorAll('[data-room]')].map((r) => r.getAttribute('data-room')),
    ).toEqual(['Loft', 'Workshop', ''])
    expect(
      [...lamps.querySelectorAll('[data-lamp]')].map((l) => l.getAttribute('data-lamp')),
    ).toEqual(['rule', 'rule', 'red', 'free'])
    screen.getByRole('button', { name: 'Spare Bulb' })
    // Whites and brightness only behind one line.
    fireEvent.click(screen.getByRole('button', { name: "2 bulbs can't show red" }))
    expect([...lamps.querySelectorAll('[data-quiet]')].map((q) => q.textContent)).toEqual([
      'Wall WashLoftwhites only',
      'Step LightLoftbrightness only',
    ])
    expect(screen.queryByText(/make a zone/)).toBeNull()
    // Mounting read the bulbs and called none of core's owner actions.
    expect(t.posts.map((p) => p.name)).toEqual(['hue.lights'])
  })

  it('draws nine bulbs in three rooms as nine lamps, the red and the ruled marked, a free one opening the rule box (#701)', async () => {
    const nine = ['Room A', 'Room B', 'Room C'].flatMap((room, r) =>
      [1, 2, 3].map((i) =>
        bulb(String(r * 3 + i), `Lamp ${String(r * 3 + i)}`, room, {
          locked: r * 3 + i === 2,
        }),
      ),
    )
    showRules([lock('Goal A', ['2', '5'])], nine)
    await screen.findByText('Lamp 1')
    const lamps = screen.getByRole('region', { name: 'Bulbs' })
    const marks = [...lamps.querySelectorAll('[data-lamp]')].map((l) => l.getAttribute('data-lamp'))
    expect(marks).toHaveLength(9)
    expect(marks.filter((m) => m === 'red')).toHaveLength(1)
    expect(marks.filter((m) => m === 'rule')).toHaveLength(1)
    expect(marks.filter((m) => m === 'free')).toHaveLength(7)
    expect(
      [...lamps.querySelectorAll('[data-room]')].map((r) => r.getAttribute('data-room')),
    ).toEqual(['Room A', 'Room B', 'Room C'])
    // The ruled and the red ones are not buttons; a free one opens the box for it.
    expect(screen.queryByRole('button', { name: 'Lamp 2' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Lamp 5' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Lamp 7' }))
    screen.getByText('Rule for Lamp 7')
  })

  it('says why no bulb turns red while the lock can’t run, with Allow for Ask on the click only (#673)', async () => {
    const ask = { ready: false, why: 'ask' }
    const t = showRules([lock('Example Goal', ['1', '2'])], LIGHTS, undefined, ask)
    await screen.findByText('Example Lamp')
    // A bulb already red stays red; the others won't turn red.
    expect(rows(t.view)).toEqual([
      'blocked: Example Goalby 10:00Example Lamp · WorkshopWon’t turn redDelete',
      'red: Example Goalby 10:00Shelf Strip · WorkshopRed now · 12 minDelete',
    ])
    expect(screen.getByRole('status').textContent).toBe(
      'The lights can’t be held red yet: the lights portal’s lock still asks first. Allow',
    )
    // Mounting called no owner action; Allow calls nudges.allowLock once.
    expect(t.core()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await waitFor(() => {
      expect(t.core()).toEqual([{ name: 'nudges.allowLock', body: {} }])
    })
    cleanup()
    const never = showRules([lock('Example Goal', ['1'])], LIGHTS, undefined, {
      ready: false,
      why: 'never',
    })
    await screen.findByText('Example Lamp')
    expect(screen.getByRole('status').textContent).toBe(
      'The lights portal’s lock is set to Never on its page in the hub, so no rule can hold a light red.',
    )
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull()
    expect(never.core()).toEqual([])
    cleanup()
    const ready = showRules([lock('Example Goal', ['1'])], LIGHTS, undefined, {
      ready: true,
      why: null,
    })
    await screen.findByText('Example Lamp')
    expect(rows(ready.view)).toEqual([
      'armed: Example Goalby 10:00Example Lamp · WorkshopArmedDelete',
    ])
    expect(ready.view.container.querySelector('[data-lock-blocked]')).toBeNull()
  })

  it('says each bulb’s come-back time in words and changes it with one click on a choice (#674)', async () => {
    const t = showRules([
      lock('Example Goal', ['1', '2', '3'], { backAfter: { '1': 5, '2': 0, '3': null } }),
    ])
    await screen.findByText('Example Lamp')
    const backs = () =>
      [...t.view.container.querySelectorAll('[data-back]')].map(
        (b) => b.firstElementChild?.textContent,
      )
    expect(backs()).toEqual(['back after 5 min', 'back at once', 'stays off'])
    // Mounting called no owner action.
    expect(t.core()).toEqual([])
    // The red bulb's choice: the current one marked, and the note that it applies next time.
    fireEvent.click(screen.getByRole('button', { name: 'Back after, for Shelf Strip' }))
    const group = screen.getByRole('group', { name: 'Back after, for Shelf Strip' })
    expect([...group.querySelectorAll('[aria-pressed="true"]')].map((b) => b.textContent)).toEqual([
      'At once',
    ])
    screen.getByText('Applies from the next time it turns red.')
    fireEvent.click(screen.getByRole('button', { name: '15 min' }))
    await waitFor(() => {
      expect(t.core()).toEqual([{ name: 'nudges.setBack', body: { light: '2', minutes: 15 } }])
    })
    await waitFor(() => {
      expect(screen.queryByRole('group', { name: 'Back after, for Shelf Strip' })).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Back after, for Example Lamp' }))
    fireEvent.click(screen.getByRole('button', { name: 'Never' }))
    await waitFor(() => {
      expect(t.core()[1]).toEqual({ name: 'nudges.setBack', body: { light: '1', minutes: null } })
    })
  })

  it('deletes a bulb’s rule with nudges.clearLight only after the second ask, and changes the goal’s time', async () => {
    const t = showRules([lock('Example Goal', ['1', '2'])])
    await screen.findByText('Shelf Strip')
    fireEvent.click(screen.getByRole('button', { name: 'Delete the rule for Shelf Strip' }))
    screen.getByText('Delete this bulb’s rule? Its goal’s other light goes back for today too.')
    expect(t.core()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => {
      expect(t.core()).toEqual([{ name: 'nudges.clearLight', body: { light: '2' } }])
    })
    // Each of the goal's rows has it; the first is enough.
    const [changeTime] = screen.getAllByRole('button', { name: 'Change time for Example Goal' })
    if (changeTime === undefined) throw new Error('no Change time')
    fireEvent.click(changeTime)
    screen.getByText('Moves all 2 bulbs of this goal.')
    fireEvent.change(screen.getByLabelText('New time for Example Goal'), {
      target: { value: '10:30' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(t.core()[1]).toEqual({
        name: 'nudges.setTime',
        body: { nudge: 'example-portal.goalA', time: '10:30' },
      })
    })
  })

  it('drafts a rule for a picked bulb, sets it with Set rule, and shows a refusal in the box', async () => {
    let answer: () => unknown = () => ({
      rule: { nudge: 'example-portal.goalA', time: '10:30' },
      line: 'Example Goal by 10:30, or Spare Bulb turns red',
    })
    const goal = lock('Example Goal', ['1'])
    const t = showRules([goal], LIGHTS, () => answer())
    fireEvent.click(await screen.findByRole('button', { name: 'Spare Bulb' }))
    screen.getByText('Rule for Spare Bulb')
    // No goal buttons: the owner types the line.
    expect(screen.queryByRole('button', { name: 'Example Goal' })).toBeNull()
    fireEvent.change(screen.getByLabelText('A rule for Spare Bulb'), {
      target: { value: 'Example Goal by 10:30' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText('Example Goal by 10:30, or Spare Bulb turns red')
    screen.getByText('This moves 1 other bulb to 10:30 too.')
    expect(t.mock.calls.at(-1)).toEqual({
      action: 'red-light.draftRule',
      input: {
        text: 'Example Goal by 10:30',
        light: '4',
        goals: [{ nudge: 'example-portal.goalA', goal: 'Example Goal' }],
      },
    })
    // Drafting set nothing; Change goes back to the typed line.
    expect(t.core()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Change' }))
    expect(screen.getByLabelText<HTMLInputElement>('A rule for Spare Bulb').value).toBe(
      'Example Goal by 10:30',
    )
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    // A refusal shows core's line in the box, which stays understood.
    t.refuse("the light can't show a colour")
    fireEvent.click(await screen.findByRole('button', { name: 'Set rule' }))
    await screen.findByText("the light can't show a colour")
    screen.getByRole('button', { name: 'Set rule' })
    // Set rule makes it: core's list then holds the bulb under its goal.
    t.refuse(null)
    goal.lights.push('4')
    fireEvent.click(screen.getByRole('button', { name: 'Set rule' }))
    await waitFor(() => {
      expect(rows(t.view)).toContain('armed: Example Goalby 10:00Spare BulbArmedDelete')
    })
    const set = {
      name: 'nudges.setLight',
      body: { nudge: 'example-portal.goalA', time: '10:30', light: '4' },
    }
    expect(t.core()).toEqual([set, set])
    expect(screen.queryByText('Rule for Spare Bulb')).toBeNull()
    // Nothing understood: the plain line, and nothing set.
    answer = () => {
      throw new MockActionError('ai_cap_reached', "Silas can't draft a rule right now.", 409)
    }
    fireEvent.click(screen.getByRole('button', { name: 'Desk Glow' }))
    fireEvent.change(screen.getByLabelText('A rule for Desk Glow'), {
      target: { value: 'Example Goal by 11:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText("Silas can't draft a rule right now.")
    expect(t.core()).toHaveLength(2)
  })

  it('starts a new box when another bulb of the same room is picked', async () => {
    const pair = [bulb('8', 'Bulb A', 'Loft'), bulb('9', 'Bulb B', 'Loft')]
    const t = showRules([lock('Example Goal', [])], pair, () => ({
      rule: { nudge: 'example-portal.goalA', time: '10:30' },
      line: 'Example Goal by 10:30, or Bulb A turns red',
    }))
    fireEvent.click(await screen.findByRole('button', { name: 'Bulb A' }))
    fireEvent.change(screen.getByLabelText('A rule for Bulb A'), {
      target: { value: 'Example Goal by 10:30' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByRole('button', { name: 'Set rule' })
    // Bulb B's box holds nothing of Bulb A's: no typed line, no drafted line, no Set rule.
    fireEvent.click(screen.getByRole('button', { name: 'Bulb B' }))
    expect(screen.getByLabelText<HTMLInputElement>('A rule for Bulb B').value).toBe('')
    expect(screen.queryByText('Example Goal by 10:30, or Bulb A turns red')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Set rule' })).toBeNull()
    expect(t.core()).toEqual([])
  })

  it('shows an old room rule as one row with its Delete', async () => {
    const t = showRules([lock('Example Goal', [], { room: '7' })])
    await screen.findByText('Old room rule · Example Goal by 10:00, or the Example Room turns red')
    expect(t.view.container.querySelectorAll('[data-room-rule]')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => {
      expect(t.core()).toEqual([
        { name: 'nudges.switchOff', body: { nudge: 'example-portal.goalA' } },
      ])
    })
  })

  it('says so in one line when the lights app can’t list its bulbs, and renders names as text', async () => {
    showRules([lock('Example Goal', ['1'])], null)
    await screen.findByText("The lights app can't list its bulbs yet.")
    cleanup()
    client?.close()
    const t = showRules(
      [lock('<img src=x onerror=alert(1)>', ['1'])],
      [bulb('1', '<img src=y>', 'Workshop')],
    )
    await screen.findByText('<img src=y>')
    expect(screen.getAllByText('<img src=x onerror=alert(1)>').length).toBeGreaterThan(0)
    expect(t.view.container.querySelector('img')).toBeNull()
  })

  it('lists a goal’s bulb with its title and time, sends its key with Change time, and leaves owner goals out of the bulb box (#1476)', async () => {
    const goal = {
      ...lock('Item A', ['4'], { name: 'example-list.daily', title: 'Example List' }),
      time: '22:00',
      key: 'item-a',
      ownerGoals: true,
    }
    const t = showRules([lock('Example Goal', ['1']), goal], LIGHTS, () => ({
      rule: null,
      line: 'That line didn’t name a goal and a time.',
    }))
    await screen.findByText('Example Lamp')
    expect(rows(t.view)).toEqual([
      'armed: Example Goalby 10:00Example Lamp · WorkshopArmedDelete',
      'armed: Item Aby 22:00Spare BulbArmedDelete',
    ])
    // The bulb a goal holds shows its rule.
    expect(screen.getByRole('region', { name: 'Bulbs' }).textContent).toContain('Item A · 22:00')
    // Change time moves that goal alone: its key goes with it.
    fireEvent.click(screen.getByRole('button', { name: 'Change time for Item A' }))
    fireEvent.change(screen.getByLabelText('New time for Item A'), { target: { value: '21:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(t.core()).toEqual([
        {
          name: 'nudges.setTime',
          body: { nudge: 'example-list.daily', time: '21:30', key: 'item-a' },
        },
      ])
    })
    // The bulb box offers the nudge's own goal only, and says where a goal's rule is set.
    fireEvent.click(screen.getByRole('button', { name: 'Desk Glow' }))
    expect(t.view.container.querySelector('[data-goals]')?.textContent).toBe(
      'A rule can use: Example Goal.',
    )
    expect(t.view.container.querySelector('[data-goals-elsewhere]')?.textContent).toBe(
      'Rules for Example List items are set on the item in Example List.',
    )
    fireEvent.change(screen.getByLabelText('A rule for Desk Glow'), {
      target: { value: 'Item A by 21:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText('That line didn’t name a goal and a time.')
    expect(t.mock.calls.at(-1)?.input).toMatchObject({
      goals: [{ nudge: 'example-portal.goalA', goal: 'Example Goal' }],
    })
  })

  it('offers the Daily items in the bulb box, and sets a rule for one with its key and title (ADR-0094)', async () => {
    const daily = { nudge: 'example-list.daily', choices: [{ id: 'item-a', label: 'Item A' }] }
    const t = showRules(
      [lock('Example Goal', ['1'])],
      LIGHTS,
      () => ({
        rule: { nudge: 'example-list.daily', time: '23:00', key: 'item-a' },
        line: 'Item A by 23:00, or Spare Bulb turns red',
      }),
      undefined,
      daily,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Spare Bulb' }))
    await waitFor(() => {
      expect(t.view.container.querySelector('[data-goals]')?.textContent).toBe(
        'A rule can use: Example Goal, Item A.',
      )
    })
    expect(t.view.container.querySelector('[data-goals-elsewhere]')).toBeNull()
    fireEvent.change(screen.getByLabelText('A rule for Spare Bulb'), {
      target: { value: "if Item A isn't ticked by 11pm" },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText('Item A by 23:00, or Spare Bulb turns red')
    expect(t.mock.calls.at(-1)?.input).toMatchObject({
      goals: [
        { nudge: 'example-portal.goalA', goal: 'Example Goal' },
        { nudge: 'example-list.daily', key: 'item-a', goal: 'Item A' },
      ],
    })
    fireEvent.click(screen.getByRole('button', { name: 'Set rule' }))
    await waitFor(() => {
      expect(t.core()).toEqual([
        {
          name: 'nudges.setLight',
          body: {
            nudge: 'example-list.daily',
            time: '23:00',
            light: '4',
            key: 'item-a',
            title: 'Item A',
          },
        },
      ])
    })
    // An item added in To-do since: the next bulb picked offers it, with no Red Light event.
    daily.choices.push({ id: 'item-b', label: 'Item B' })
    fireEvent.click(screen.getByRole('button', { name: 'Desk Glow' }))
    await waitFor(() => {
      expect(t.view.container.querySelector('[data-goals]')?.textContent).toBe(
        'A rule can use: Example Goal, Item A, Item B.',
      )
    })
  })

  describe('the pause of every rule (ADR-0097)', () => {
    // Due in 20 minutes: amber and counting down, were it not paused.
    const soon = { nextStart: '2026-11-19T12:20:00.000Z', time: '12:20' }
    const unlit = LIGHTS.map((l) => ({ ...l, locked: false }))
    const pauseSwitch = () => screen.findByRole('switch', { name: 'Pause red lights' })
    const isOn = (s: HTMLElement) => s.getAttribute('aria-checked')

    it('pauses with one click on the switch, never on mount, and shows it once core answered', async () => {
      let now = base({ red: RED })
      const t = showRules(
        [lock('Example Goal', ['1', '2'])],
        LIGHTS,
        undefined,
        undefined,
        undefined,
        () => now,
      )
      const alarm = await screen.findByRole('region', { name: 'Alarm' })
      expect(isOn(await pauseSwitch())).toBe('false')
      expect(alarm.textContent).toContain('Pausing lets red lights go back now.')
      expect(t.core()).toEqual([])
      now = base({ paused: { since: NOW.toISOString() } })
      const before = await pauseSwitch()
      fireEvent.click(before)
      // Off limits while its call is out: a second click sends nothing.
      expect(before.hasAttribute('disabled')).toBe(true)
      fireEvent.click(before)
      await screen.findByRole('heading', { name: 'Paused' })
      const after = await pauseSwitch()
      expect(isOn(after)).toBe('true')
      await waitFor(() => {
        expect(after.hasAttribute('disabled')).toBe(false)
      })
      expect(t.core()).toEqual([{ name: 'nudges.pause', body: { paused: true } }])
      expect(screen.queryByText('Pausing lets red lights go back now.')).toBeNull()
    })

    it('says Paused and since when, with no deadline counting down and armed rules reading Paused', async () => {
      const { view } = showRules(
        [
          lock('Example Goal', ['1', '3'], soon),
          lock('Other Goal', ['4'], { name: 'example-portal.goalB', lock: false }),
        ],
        unlit,
        undefined,
        undefined,
        undefined,
        () => base({ paused: PAUSED }),
      )
      await screen.findByText('Example Lamp')
      const alarm = screen.getByRole('region', { name: 'Alarm' })
      expect(alarm.getAttribute('data-alarm')).toBe('paused')
      expect(alarm.textContent).toBe(
        'PausedPauseSince yesterday at 21:14No light turns red until you resume. Each rule applies again from its next deadline.',
      )
      expect(view.container.querySelector('[data-next], [data-soon], [data-rule-chips]')).toBeNull()
      // Only an armed rule reads Paused; the row keeps its controls.
      expect(rows(view)).toEqual([
        'paused: Example Goalby 12:20 todayExample Lamp · WorkshopPausedDelete',
        'unreachable: Example Goalby 12:20 todayDesk Glow · LoftUnreachableDelete',
        'off: Other Goalby 10:00Spare BulbSwitched offDelete',
      ])
      expect(screen.getAllByRole('button', { name: 'Change time for Example Goal' })).toHaveLength(
        2,
      )
    })

    it('resumes with one click, and says core’s line by the switch when it is refused', async () => {
      let now = base({ anyRuns: false, recent: [], paused: PAUSED })
      const t = showRules(
        [lock('Example Goal', ['1'], soon)],
        unlit,
        undefined,
        undefined,
        undefined,
        () => now,
      )
      // The switch and the card are there before any run has counted too.
      await screen.findByRole('heading', { name: 'Paused' })
      screen.getByText('Nothing to count yet')
      t.refuse('The rules can’t change right now.')
      fireEvent.click(await pauseSwitch())
      const alarm = screen.getByRole('region', { name: 'Alarm' })
      expect((await within(alarm).findByRole('alert')).textContent).toBe(
        'The rules can’t change right now.',
      )
      expect(isOn(await pauseSwitch())).toBe('true')
      t.refuse(null)
      now = base({ anyRuns: false, recent: [] })
      fireEvent.click(await pauseSwitch())
      await screen.findByText('Example Goal by 12:20')
      expect(isOn(await pauseSwitch())).toBe('false')
      expect(within(alarm).queryByRole('alert')).toBeNull()
      const resume = { name: 'nudges.pause', body: { paused: false } }
      expect(t.core()).toEqual([resume, resume])
    })

    it('keeps the red card while something else holds a light red in a pause, with the switch on', async () => {
      const byRule = { ...RED, open: false, nudges: [] }
      showRules([lock('Example Goal', ['1'], soon)], LIGHTS, undefined, undefined, undefined, () =>
        base({ red: byRule, paused: PAUSED }),
      )
      await screen.findByText('A rule holds a light red')
      expect(isOn(await pauseSwitch())).toBe('true')
      expect(screen.queryByText('Pausing lets red lights go back now.')).toBeNull()
    })
  })

  it('draws every control as the shared Button and every field in the field style (#619)', async () => {
    const t = showRules([lock('Example Goal', ['1'])])
    fireEvent.click(await screen.findByRole('button', { name: 'Spare Bulb' }))
    fireEvent.click(screen.getByRole('button', { name: 'Change time for Example Goal' }))
    const probe = render(createElement(Button, null, 'probe'))
    const shared = probe.getByRole('button', { name: 'probe' }).className.split(' ')[0] ?? ''
    expect(shared).not.toBe('')
    const body = t.view.container
    // The pause is the shared Toggle (ADR-0097), the one switch; every other control a Button.
    const toggle = render(
      createElement(Toggle, { label: 'probe switch', checked: false, onChange: () => undefined }),
    )
    const switches = [...body.querySelectorAll('[role="switch"]')]
    expect(switches.map((s) => s.className)).toEqual([
      toggle.getByRole('switch', { name: 'probe switch' }).className,
    ])
    const buttons = [...body.querySelectorAll('button:not([role="switch"])')]
    const fields = [...body.querySelectorAll('input')]
    expect(buttons.length).toBeGreaterThan(5)
    expect(buttons.every((b) => b.className.split(' ').includes(shared))).toBe(true)
    expect(fields).toHaveLength(2)
    expect(
      fields.every(
        (i) => i.style.borderRadius === '8px' && i.style.background === 'var(--wb-track)',
      ),
    ).toBe(true)
  })
})

describe("a rule's day (#1478)", () => {
  it('reads a start that is due now as today, and a later one by its calendar day', () => {
    const now = new Date('2030-01-03T01:10:00Z')
    // Set after its time before the day turned: its start is on the calendar day before.
    expect(ruleDay('2030-01-02T23:00:00Z', now, 'UTC')).toBe('today')
    expect(ruleDay('2030-01-03T23:00:00Z', now, 'UTC')).toBe('today')
    expect(ruleDay('2030-01-04T23:00:00Z', now, 'UTC')).toBe('tomorrow')
    expect(ruleDay(null, now, 'UTC')).toBe('')
  })
})
