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
    // No hint, and nothing that ends a lock: the rule box's Draft is the only button.
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Draft'])
  })

  it('shows the score panels, the week’s bulbs without sparks, and ends with the Rules section', async () => {
    const { view } = show(() => base())
    await screen.findByText('Dodged this week')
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
    expect(body?.lastElementChild?.getAttribute('aria-label')).toBe('Rules')
    expect(screen.getByRole('region', { name: 'Rules' }).textContent).toContain(
      'For one light, make a zone with just that light in the lights app.',
    )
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

describe('the Rules section (ADR-0037)', () => {
  const rule = (goal: string) => ({
    ...nudge('example-portal', goal, 'Example Portal'),
    lockStep: true,
    time: '10:00',
    room: '7',
  })
  const plainGoal = {
    ...nudge('example-other', 'Plink', 'Example Other'),
    lock: false,
    lockStep: true,
  }

  /** The widget with core's two actions and the lights' rooms answered, every POST noted. */
  function showRules(nudges: object[], draft?: () => unknown) {
    const posts: { name: string; body: unknown }[] = []
    const mock = new MockCore().handle(score, () => base())
    if (draft !== undefined) mock.handle(draftRule, draft as never)
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      const name = /^\/v1\/actions\/(hue\.rooms|nudges\.\w+)$/.exec(url.pathname)?.[1]
      if (url.pathname === '/v1/nudges') return Response.json({ nudges })
      if (name !== undefined) {
        posts.push({
          name,
          body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as unknown,
        })
        const output = name === 'hue.rooms' ? { choices: [{ id: '7', label: 'Example Room' }] } : {}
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
    return { view, posts, core, mock }
  }

  it('lists the rules, and calls core only on a click, Delete asking once more', async () => {
    const t = showRules([rule('Example Goal'), plainGoal])
    await screen.findByText('Example Goal by 10:00, or the Example Room turns red')
    screen.getByText(
      /Goals a rule can use today: Example Portal · Example Goal, Example Other · Plink/,
    )
    screen.getByText('For one light, make a zone with just that light in the lights app.')
    // Mounted, rooms read, and still no call to either of core's actions.
    await waitFor(() => {
      expect(t.posts.map((p) => p.name)).toEqual(['hue.rooms'])
    })
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    screen.getByText('Delete this rule?')
    expect(t.core()).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => {
      expect(t.core()).toEqual([
        { name: 'nudges.switchOff', body: { nudge: 'example-portal.goalA' } },
      ])
    })
    fireEvent.click(await screen.findByRole('button', { name: 'Change time' }))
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

  it('draws every control as the shared Button and every field in the field style (#619)', async () => {
    const t = showRules([rule('Example Goal'), plainGoal])
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Change time' })).toBeTruthy()
    })
    // The shared Button's own class, from one rendered alone.
    const probe = render(createElement(Button, null, 'probe'))
    const shared = probe.getByRole('button', { name: 'probe' }).className.split(' ')[0] ?? ''
    expect(shared).not.toBe('')
    const section = t.view.container.querySelector('[data-rules]')
    const isShared = (b: Element) => b.className.split(' ').includes(shared)
    const fields = () => [...(section?.querySelectorAll('input') ?? [])] as HTMLInputElement[]
    const looked = (i: HTMLInputElement) =>
      i.style.borderRadius === '8px' && i.style.background === 'var(--wb-track)'
    const buttons = () => [...(section?.querySelectorAll('button') ?? [])]
    expect(section).not.toBeNull()
    expect(buttons()).toHaveLength(3)
    expect(fields()).toHaveLength(1)
    expect(buttons().every(isShared)).toBe(true)
    expect(fields().every(looked)).toBe(true)
    // The one main action is Draft: the shared look and the primary one on top.
    const draft = screen.getByRole('button', { name: 'Draft' }).className.split(' ')
    const plain = screen.getByRole('button', { name: 'Delete' }).className.split(' ')
    expect(plain.every((c) => draft.includes(c))).toBe(true)
    expect(draft.length).toBeGreaterThan(plain.length)
    // The other modes too: Change time's field and buttons, Delete's ask.
    fireEvent.click(screen.getByRole('button', { name: 'Change time' }))
    expect(fields()).toHaveLength(2)
    expect(fields().every(looked)).toBe(true)
    expect(buttons().every(isShared)).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(screen.getByRole('button', { name: 'Yes, delete' })).toBeTruthy()
    expect(buttons().every(isShared)).toBe(true)
  })

  it('renders a name as text, never as markup', async () => {
    const t = showRules([rule('<img src=x onerror=alert(1)>')])
    await screen.findByText('<img src=x onerror=alert(1)> by 10:00, or the Example Room turns red')
    expect(t.view.container.querySelector('img')).toBeNull()
  })

  it('drafts a typed line on the click, and shows where to approve it or a plain line', async () => {
    let answer: () => unknown = () => ({
      proposed: true,
      line: 'Example Goal by 10:00, or the Example Room turns red',
    })
    const t = showRules([rule('Example Goal')], () => answer())
    const box = await screen.findByLabelText('A new rule')
    fireEvent.change(box, {
      target: { value: 'Example Goal by 10:00, or the Example Room turns red' },
    })
    expect(t.mock.calls).toEqual([expect.objectContaining({ action: 'red-light.score' })])
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText(
      /^Waiting for your OK in the hub's inbox or on Telegram: Example Goal by 10:00/,
    )
    expect(t.mock.calls.at(-1)).toEqual({
      action: 'red-light.draftRule',
      input: {
        text: 'Example Goal by 10:00, or the Example Room turns red',
        goals: [{ nudge: 'example-portal.goalA', goal: 'Example Goal' }],
      },
    })
    answer = () => {
      throw new MockActionError(
        'ai_cap_reached',
        "Silas can't draft a rule right now. The daily AI cap is reached.",
        409,
      )
    }
    fireEvent.change(box, { target: { value: 'Example Goal by 11:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }))
    await screen.findByText("Silas can't draft a rule right now. The daily AI cap is reached.")
    expect(t.core()).toEqual([])
  })
})
