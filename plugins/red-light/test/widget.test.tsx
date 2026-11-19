// @vitest-environment jsdom
// Red Light's widget (#491, #588), on MockCore with invented portals and synthetic days.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockActionError, MockCore } from '@silas/sdk/testing'
import { Button, WidgetCompactContext } from '@silas/ui'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { draftRule, score, type Score } from '../contract.ts'
import Widget from '../ui/index.tsx'

const NOW = new Date('2026-11-19T12:00:00.000Z')
const DAYS = ['16', '17', '18', '19', '20', '21', '22'].map((d) => `2026-11-${d}`)

const base = (over: Partial<Score> = {}): Score => ({
  week: '2026-11-16',
  dodged: 3,
  fixed: 1,
  gaveUp: 1,
  fastestFixSeconds: 300,
  redMinutes: 14,
  lastWeekRedMinutes: 20,
  bulbs: DAYS.map((day, i) => ({ day, bulb: i === 0 ? 'warm' : i < 4 ? 'red' : 'grey' })),
  cleanWeeks: 2,
  anyRuns: true,
  fixedAllTime: 12,
  dodgedAllTime: 34,
  longRed: 2,
  fastestFixEverSeconds: 45,
  recordWeek: { week: '2026-11-09', measure: 'dodged', count: 5 },
  red: null,
  overdue: [],
  at: NOW.toISOString(),
  ...over,
})
const RED = {
  since: '2026-11-19T11:48:00.000Z',
  open: true,
  nudges: ['example-portal.goalA'],
}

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

/** The widget on MockCore; `nudges` answers GET /v1/nudges, or it 404s. */
function show(s: () => Score, nudges?: object[], compact = false) {
  const mock = new MockCore().handle(score, s)
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (nudges !== undefined && url.pathname === '/v1/nudges') {
      return new Response(JSON.stringify({ nudges }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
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
  const widget = compact
    ? createElement(
        WidgetCompactContext.Provider,
        { value: { setting: 'on', defaultOn: true, expanded: false, reducedMotion: true } },
        createElement(Widget),
      )
    : createElement(Widget)
  const view = render(createElement(CoreProvider, { client, children: widget }))
  return { mock, view }
}

describe('the Red Light widget', () => {
  it('names the goal that turned the light red, with its timer, and has no puzzle or hint', async () => {
    const { view } = show(() => base({ red: RED }), TWO)
    await screen.findByText('A light is red')
    screen.getByText('12 min')
    await screen.findByText('Example Portal · Zorb the widget')
    // Only the goal that is red, never the other lock nudge.
    expect(screen.queryByText(/Plink the gadget/)).toBeNull()
    expect(view.container.querySelectorAll('[data-goal]')).toHaveLength(1)
    expect(view.container.querySelector('[data-candidate]')).toBeNull()
    // No hint, and nothing that ends a lock: no button at all with no rule on.
    expect(screen.queryAllByRole('button')).toEqual([])
  })

  it('shows a goal overdue with no light held as quieter than red, never as a red light (#673)', async () => {
    const { view } = show(() => base({ overdue: ['example-portal.goalA'] }), TWO)
    await screen.findByText('A goal is overdue')
    await screen.findByText('Example Portal · Zorb the widget')
    expect(screen.queryByText('A light is red')).toBeNull()
    // The portal's own name aside, nothing calls it red.
    expect(view.container.textContent.replace('Red Light', '')).not.toMatch(/red light|is red/i)
    cleanup()
    client?.close()
    show(() => base({ overdue: ['example-portal.goalA'] }), undefined, true)
    await screen.findByText('Overdue')
  })

  it('shows the score as one strip that opens the panels, the week’s bulbs without sparks, then the rules and the bulbs', async () => {
    const { view } = show(() => base())
    const strip = await screen.findByText('dodged', { exact: false })
    expect(strip.closest('[data-strip]')?.textContent).toMatch(/^3 dodged14 red min1 fixed/)
    expect(screen.queryByText('Dodged this week')).toBeNull()
    expect(view.container.querySelectorAll('[data-strip] [data-dot]')).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'Score ›' }))
    await screen.findByText('Dodged this week')
    fireEvent.click(screen.getByRole('button', { name: 'Less' }))
    expect(screen.queryByText('Dodged this week')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Score ›' }))
    screen.getByText(/^record 5, week of (9 Nov|Nov 9)$/)
    const panels: [string, string][] = [
      ['Turned off', '12'],
      ['Dodged', '34'],
      ['Fastest fix', '45 s'],
      ['Red over 4 h', '2'],
    ]
    for (const [label, value] of panels) {
      expect(screen.getByText(label).parentElement?.textContent).toContain(value)
    }
    const bulbs = [...view.container.querySelectorAll('[data-bulb]')]
    expect(bulbs.map((b) => b.getAttribute('data-bulb'))).toEqual([
      'warm',
      'red',
      'red',
      'red',
      'grey',
      'grey',
      'grey',
    ])
    expect(view.container.querySelector('[data-spark]')).toBeNull()
    expect(screen.queryByText('✦')).toBeNull()
    const body = view.container.querySelector('[data-rules]')?.parentElement
    expect(body?.lastElementChild?.getAttribute('aria-label')).toBe('Free bulbs')
    expect(screen.queryByText(/make a zone/)).toBeNull()
  })

  it('shows the next deadline’s time, never its name, ringed amber in its last 30 minutes', async () => {
    const soon = new Date(NOW.getTime() + 20 * 60_000).toISOString()
    const { view } = show(() => base(), [nudge('example-portal', 'Zorb', 'Example Portal', soon)])
    await waitFor(() => {
      expect(view.container.querySelector('[data-next]')?.textContent).toMatch(/^Next at /)
    })
    expect(view.container.querySelector('[data-soon]')).not.toBeNull()
    expect(view.container.querySelector('[data-next]')?.textContent).toMatch(/ · in 20 min$/)
    expect(screen.queryByText(/Zorb|Example Portal/)).toBeNull()
  })

  it('reads "Red light · 12 min" in warn while locked, else the dodged and red minutes', async () => {
    const locked = show(() => base({ red: RED }), undefined, true)
    await screen.findByText('Red light · 12 min')
    const dot = locked.view.container.querySelector('[data-wb-compact] span')
    expect(dot?.getAttribute('style')).toContain('--wb-tone-warn')
    expect(locked.view.container.querySelector('svg')).toBeNull()
    cleanup()
    client?.close()
    show(() => base(), undefined, true)
    await screen.findByText('3 dodged · 14 red min')
  })

  it('shows nothing to count before any lock nudge has run', async () => {
    show(() => base({ anyRuns: false, dodged: 0, fixed: 0, gaveUp: 0 }), undefined, true)
    await screen.findByText('No data yet')
  })

  it('uses tokens, never inline colour values, and sets no width above the frame', () => {
    const source = readFileSync(join(import.meta.dirname, '../ui/index.tsx'), 'utf8')
    expect(source).not.toMatch(/['"`]#[0-9a-fA-F]{3,8}['"`]|rgba?\(|hsla?\(/)
    expect(source).not.toMatch(/width: (3\d\d|[4-9]\d\d)/)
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
  ) {
    const posts: { name: string; body: unknown }[] = []
    // A plain line core's owner actions refuse with, while set.
    let refusal: string | null = null
    const mock = new MockCore().handle(score, () => base({ red: RED }))
    if (draft !== undefined) mock.handle(draftRule, draft as never)
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const name = /^\/v1\/actions\/(hue\.\w+|nudges\.\w+)$/.exec(url.pathname)?.[1]
      if (url.pathname === '/v1/nudges') return Response.json({ nudges, lock })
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

  it('lists every bulb: rules by goal with time and state, free ones by room, the rest with a reason', async () => {
    const t = showRules([
      lock('Example Goal', ['1', '2', '3']),
      lock('Other Goal', [], { name: 'example-portal.goalB', lock: false }),
    ])
    await screen.findByText('Example Lamp')
    // The goal's head carries its time once; each bulb its room and its state in a word.
    expect(screen.getByText('Example Goal').parentElement?.textContent).toContain('3 bulbs')
    screen.getByText('by 10:00')
    expect(rows(t.view)).toEqual([
      'armed: Example LampWorkshopArmedDelete',
      'red: Shelf StripWorkshopRed now · 12 minDelete',
      'unreachable: Desk GlowLoftUnreachableDelete',
    ])
    // Free colour bulbs by room, no room last; whites and brightness only behind one line.
    const free = screen.getByRole('region', { name: 'Free bulbs' })
    expect(
      [...free.querySelectorAll('[data-room]')].map((r) => r.getAttribute('data-room')),
    ).toEqual([''])
    screen.getByRole('button', { name: 'Spare Bulb' })
    fireEvent.click(screen.getByRole('button', { name: "2 bulbs can't show red" }))
    expect([...free.querySelectorAll('[data-quiet]')].map((q) => q.textContent)).toEqual([
      'Wall WashLoftwhites only',
      'Step LightLoftbrightness only',
    ])
    expect(screen.queryByText(/make a zone/)).toBeNull()
    // Mounting read the bulbs and called none of core's owner actions.
    expect(t.posts.map((p) => p.name)).toEqual(['hue.lights'])
  })

  it('says why no bulb turns red while the lock can’t run, with Allow for Ask on the click only (#673)', async () => {
    const ask = { ready: false, why: 'ask' }
    const t = showRules([lock('Example Goal', ['1', '2'])], LIGHTS, undefined, ask)
    await screen.findByText('Example Lamp')
    // A bulb already red stays red; the others won't turn red.
    expect(rows(t.view)).toEqual([
      'blocked: Example LampWorkshopWon’t turn redDelete',
      'red: Shelf StripWorkshopRed now · 12 minDelete',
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
    expect(rows(ready.view)).toEqual(['armed: Example LampWorkshopArmedDelete'])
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
    fireEvent.click(screen.getByRole('button', { name: 'Change time' }))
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
    expect(screen.queryByRole('button', { name: /Example Goal/ })).toBeNull()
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
      expect(rows(t.view)).toContain('armed: Spare BulbArmedDelete')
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
    screen.getByText('<img src=x onerror=alert(1)>')
    expect(t.view.container.querySelector('img')).toBeNull()
  })

  it('draws every control as the shared Button and every field in the field style (#619)', async () => {
    const t = showRules([lock('Example Goal', ['1'])])
    fireEvent.click(await screen.findByRole('button', { name: 'Spare Bulb' }))
    fireEvent.click(screen.getByRole('button', { name: 'Change time' }))
    const probe = render(createElement(Button, null, 'probe'))
    const shared = probe.getByRole('button', { name: 'probe' }).className.split(' ')[0] ?? ''
    expect(shared).not.toBe('')
    const body = t.view.container
    const buttons = [...body.querySelectorAll('button')]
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
