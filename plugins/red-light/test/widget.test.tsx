// @vitest-environment jsdom
// Red Light's widget (#491), on MockCore with invented portals and synthetic days.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetCompactContext } from '@silas/ui'
import { createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hint, score, type Score } from '../contract.ts'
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
  bulbs: DAYS.map((day, i) => ({
    day,
    bulb: i === 0 ? 'warm' : i < 4 ? 'red' : 'grey',
    spark: i === 1,
  })),
  cleanWeeks: 2,
  anyRuns: true,
  red: null,
  at: NOW.toISOString(),
  ...over,
})
const RED = { since: '2026-11-19T11:48:00.000Z', open: true, hinted: false, portals: [] }

const nudge = (portal: string, glyph: string, title: string, nextStart: string | null = null) => ({
  name: `${portal}.goal`,
  portal,
  glyph,
  title,
  lock: true,
  nextStart,
})
const TWO = [
  nudge('example-portal', 'scale', 'Example Portal'),
  nudge('example-other', 'jar', 'Example Other'),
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

/** The widget on MockCore; `nudges` answers GET /v1/nudges, or it 404s as before #145's route. */
function show(s: () => Score, nudges?: object[], compact = false) {
  const mock = new MockCore().handle(score, s)
  const asked = { nudges: 0 }
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.pathname === '/v1/nudges') asked.nudges++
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
  return { mock, view, asked }
}

describe('the Red Light widget', () => {
  it('with two lock nudges on, shows a red light, its timer and two unnamed glyphs, then the hint', async () => {
    let current = base({ red: RED })
    const { mock, view } = show(() => current, TWO)
    mock.handle(hint, () => {
      current = base({ red: { ...RED, hinted: true, portals: ['example-portal'] } })
      return { portals: ['example-portal'] }
    })
    await screen.findByText('A light is red')
    screen.getByText('12 min')
    await waitFor(() => {
      expect(view.container.querySelectorAll('[data-candidate] svg')).toHaveLength(2)
    })
    expect(screen.queryByText('Example Portal')).toBeNull()
    expect(screen.queryByText('Example Other')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Hint' }))
    await screen.findByText('Example Portal')
    expect(mock.calls.map((c) => c.action)).toContain('red-light.hint')
    expect(screen.queryByText('Example Other')).toBeNull()
    expect(screen.queryByText(/example-portal/)).toBeNull()
  })

  it('with one lock nudge on, or no nudge list yet, shows only the timer', async () => {
    for (const nudges of [[TWO[0] as object], undefined]) {
      const { view, asked } = show(() => base({ red: RED }), nudges)
      await screen.findByText('A light is red')
      screen.getByText('12 min')
      // The list (or its 404) has come back and been drawn before anything is asserted.
      await waitFor(() => {
        expect(asked.nudges).toBe(1)
      })
      await act(async () => {
        await new Promise((r) => setTimeout(r, 20))
      })
      expect(view.container.querySelectorAll('[data-candidate]')).toHaveLength(0)
      expect(screen.queryByRole('button', { name: 'Hint' })).toBeNull()
      cleanup()
      client?.close()
    }
  })

  it('shows a spark on the bulb of a day fixed without a hint, and the week’s bulbs', async () => {
    const { view } = show(() => base())
    await screen.findByText('Clean weeks: 2')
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
    expect(bulbs.map((b) => b.hasAttribute('data-spark'))).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
      false,
    ])
    screen.getByText('Fixed 1 · Gave up 1 · Fastest fix 5 min')
    expect(screen.queryByRole('button')).toBeNull() // no hint, and nothing that ends a lock
  })

  it('shows the next deadline’s time, never its name, ringed amber in its last 30 minutes', async () => {
    const soon = new Date(NOW.getTime() + 20 * 60_000).toISOString()
    const { view } = show(() => base(), [nudge('example-portal', 'scale', 'Example Portal', soon)])
    await waitFor(() => {
      expect(view.container.querySelector('[data-next]')?.textContent).toMatch(/^Next at /)
    })
    expect(view.container.querySelector('[data-soon]')).not.toBeNull()
    expect(view.container.querySelector('[data-next]')?.textContent).toMatch(/ · in 20 min$/)
    expect(screen.queryByText(/goal|Example Portal/)).toBeNull()
    cleanup()
    client?.close()
    // 45 minutes ahead: the time, with no ring yet.
    const later = new Date(NOW.getTime() + 45 * 60_000).toISOString()
    const second = show(() => base(), [nudge('example-portal', 'scale', 'Example Portal', later)])
    await waitFor(() => {
      expect(second.view.container.querySelector('[data-next]')).not.toBeNull()
    })
    expect(second.view.container.querySelector('[data-soon]')).toBeNull()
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

  it('uses tokens, never inline colour values', () => {
    const source = readFileSync(join(import.meta.dirname, '../ui/index.tsx'), 'utf8')
    expect(source).not.toMatch(/['"`]#[0-9a-fA-F]{3,8}['"`]|rgba?\(|hsla?\(/)
  })
})
