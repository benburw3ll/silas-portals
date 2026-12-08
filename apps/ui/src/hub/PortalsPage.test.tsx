// @vitest-environment jsdom
// The Portals page (#614): groups by cluster, the filter, the search and the switch, on a fake
// core with invented portals.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PortalsPage } from './PortalsPage.tsx'

interface FakePortal {
  id: string
  name: string
  widget: boolean
  on: boolean
  /** The portal it sits under as a tab (ADR-0068 decision 7). */
  tabOf?: string
  status?:
    | { state: 'ready' }
    | { state: 'needs-setup'; step: string }
    | { state: 'failing'; cause: string }
}

/** Four invented portals: on and ready, on and to set up, off, and no widget and failing. */
const FOUR: FakePortal[] = [
  { id: 'zorb-lamp', name: 'Example Lamp', widget: true, on: true, status: { state: 'ready' } },
  {
    id: 'zorb-scale',
    name: 'Example Scale',
    widget: true,
    on: true,
    status: { state: 'needs-setup', step: 'Pair it.' },
  },
  { id: 'zorb-jar', name: 'Example Jar', widget: true, on: false },
  {
    id: 'zorb-backup',
    name: 'Example Backup',
    widget: false,
    on: true,
    status: { state: 'failing', cause: 'Timed out.' },
  },
]

function fakeCore(portals: FakePortal[]) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const state = new Map(portals.map((p) => [p.id, p.on]))
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const switches = () => {
    const plugins = portals.map((p) => ({
      id: p.id,
      name: p.name,
      description: '',
      devOnly: false,
      widget: p.widget,
      glyph: 'lamp',
      ...(p.tabOf === undefined ? {} : { tabOf: p.tabOf }),
      on: state.get(p.id) ?? p.on,
      running: p.on,
    }))
    return { plugins, restarting: plugins.some((p) => p.on !== p.running) }
  }
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    if (path === '/v1/plugins/switches') return Promise.resolve(json(switches()))
    if (path.startsWith('/v1/plugins/switches/') && method === 'PATCH') {
      state.set(path.slice('/v1/plugins/switches/'.length), (body as { on: boolean }).on)
      return Promise.resolve(json(switches()))
    }
    if (path === '/v1/layout') {
      return Promise.resolve(
        json({
          // The jar is moved to Body; the scale follows its default. Nothing is in Mind.
          widgets: [
            { widget: 'zorb-lamp', cluster: 'home' },
            { widget: 'zorb-jar', cluster: 'body' },
          ],
          dock: { monitor: 'primary', edge: 'right', gap: 0 },
          defaultClusters: { 'zorb-scale': 'body' },
          monitors: null,
        }),
      )
    }
    // The lamp's line view has its own id (#703); its free  would be a 404.
    if (path === '/v1/plugins') {
      return Promise.resolve(
        json({
          plugins: portals.map((p) => ({
            id: p.id,
            name: p.name,
            widget: p.widget,
            scene: {
              glyph: 'lamp',
              glance: p.id === 'zorb-lamp' ? [{ id: 'today', label: 'Today', shape: 'line' }] : [],
            },
          })),
        }),
      )
    }
    if (path === '/v1/portals/zorb-lamp/glance/today') {
      const at = '2026-03-04T10:00:00.000Z'
      return Promise.resolve(
        json({ shape: 'line', state: 'ready', updatedAt: at, payload: { value: '3 lit' } }),
      )
    }
    // The lamp's line view has its own id (#703); its free line view would be a 404.
    if (path === '/v1/plugins') {
      return Promise.resolve(
        json({
          plugins: portals.map((p) => ({
            id: p.id,
            name: p.name,
            widget: p.widget,
            scene: {
              glyph: 'lamp',
              glance: p.id === 'zorb-lamp' ? [{ id: 'today', label: 'Today', shape: 'line' }] : [],
            },
          })),
        }),
      )
    }
    if (path === '/v1/portals/zorb-lamp/glance/today') {
      const at = '2026-03-04T10:00:00.000Z'
      return Promise.resolve(
        json({ shape: 'line', state: 'ready', updatedAt: at, payload: { value: '3 lit' } }),
      )
    }
    // A portal with nothing: core's free line, a bare "--" and its state word (#1272).
    if (path === '/v1/portals/zorb-band/glance/line') {
      const at = '2026-03-04T10:00:00.000Z'
      const payload = { value: '--', state: 'No data yet', tone: 'neutral' }
      return Promise.resolve(json({ shape: 'line', state: 'ready', updatedAt: at, payload }))
    }
    if (path === '/v1/portals/status') {
      return Promise.resolve(
        json({
          portals: portals.flatMap((p) =>
            p.status === undefined ? [] : [{ id: p.id, name: p.name, status: p.status }],
          ),
        }),
      )
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), calls }
}

function show(portals: FakePortal[] = FOUR) {
  const core = fakeCore(portals)
  render(
    <CoreProvider client={core.client}>
      <PortalsPage />
    </CoreProvider>,
  )
  return core
}

const shelfNames = () => screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
const tileNames = (shelf: string) =>
  within(screen.getByRole('region', { name: shelf }))
    .getAllByRole('link')
    .map((a) => a.textContent)

afterEach(() => {
  cleanup()
  location.hash = ''
})

describe('the Portals page', () => {
  it('shows a portal’s value from its own line view, as the console reads it (#703)', async () => {
    const core = show()
    expect(await screen.findByText('3 lit')).toBeTruthy()
    expect(core.calls.some((c) => c.path === '/v1/portals/zorb-lamp/glance/line')).toBe(false)
  })

  it('shows a portal’s value from its own line view, as the console reads it (#703)', async () => {
    const core = show()
    expect(await screen.findByText('3 lit')).toBeTruthy()
    expect(core.calls.some((c) => c.path === '/v1/portals/zorb-lamp/glance/line')).toBe(false)
  })

  it('shows the line’s state word where its value is a bare "--", as the rail says it (#1272)', async () => {
    const band: FakePortal = {
      id: 'zorb-band',
      name: 'Example Band',
      widget: true,
      on: true,
      status: { state: 'ready' },
    }
    show([...FOUR, band])
    const row = (await screen.findByText('No data yet')).closest('tr')
    expect(row === null ? null : within(row).getByRole('link').textContent).toBe('Example Band')
    expect(screen.queryByText('--')).toBeNull()
    expect(await screen.findByText('3 lit')).toBeTruthy()
  })

  it('groups portals by cluster in the design’s order, leaving an empty shelf out', async () => {
    show()
    await screen.findByText('Needs setup')
    expect(shelfNames()).toEqual(['Home', 'Body', 'Not on the desktop'])
    expect(tileNames('Body')).toEqual(['Example Scale', 'Example Jar'])
    expect(tileNames('Not on the desktop')).toEqual(['Example Backup'])
    expect(screen.getByText('3 of 4 switched on')).toBeTruthy()
    // Each name is the link to the portal's page.
    expect(screen.getByRole('link', { name: 'Example Lamp' }).getAttribute('href')).toBe(
      '#/portals/zorb-lamp',
    )
  })

  it('filters to the off portals, and to the on ones needing setup or failing, with counts', async () => {
    show()
    await screen.findByText('Needs setup')
    const show_ = screen.getByRole('radiogroup', { name: 'Show' })
    expect(
      within(show_)
        .getAllByRole('radio')
        .map((r) => r.textContent),
    ).toEqual(['All 4', 'On 3', 'Off 1', 'Needs you 2'])
    fireEvent.click(within(show_).getByRole('radio', { name: /^Off/ }))
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Example Jar',
    ])
    fireEvent.click(within(show_).getByRole('radio', { name: /^Needs you/ }))
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Example Scale',
      'Example Backup',
    ])
  })

  it('has the search from twelve portals, and it narrows the shelves by name', async () => {
    const many = (n: number): FakePortal[] =>
      Array.from({ length: n }, (_, i) => ({
        id: `zorb-${String(i)}`,
        name: `Example ${String(i)}`,
        widget: true,
        on: true,
      }))
    show(many(11))
    await screen.findByText('11 of 11 switched on')
    expect(screen.queryByRole('searchbox', { name: 'Find a portal' })).toBeNull()
    cleanup()
    show([...many(11), { id: 'zorb-quux', name: 'Quuxle', widget: true, on: true }])
    const find = await screen.findByRole('searchbox', { name: 'Find a portal' })
    fireEvent.change(find, { target: { value: 'quux' } })
    expect(screen.getAllByRole('switch').map((s) => s.getAttribute('aria-label'))).toEqual([
      'Quuxle',
    ])
    fireEvent.change(find, { target: { value: 'nothing like it' } })
    expect(screen.getByText('No portal matches.')).toBeTruthy()
  })

  it('switches a portal with its switch: a named switch that sends the PATCH, and the restart line', async () => {
    const core = show()
    const toggle = await screen.findByRole('switch', { name: 'Example Lamp' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'Example Lamp' }).getAttribute('aria-checked'),
      ).toBe('false')
    })
    expect(core.calls.filter((c) => c.method === 'PATCH')).toEqual([
      { method: 'PATCH', path: '/v1/plugins/switches/zorb-lamp', body: { on: false } },
    ])
    expect(screen.getByText('off after the restart')).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Core restarts in a few seconds')
  })

  it('lists a tab right under its main portal, on its shelf, with its own switch (ADR-0068)', async () => {
    // Synthetic: the game sits under the lamp as a tab, as Red Light under the lights; listed
    // last and with no cluster of its own, it would be at the foot of Body.
    const game: FakePortal = {
      id: 'zorb-game',
      name: 'Example Game',
      widget: true,
      on: true,
      tabOf: 'zorb-lamp',
    }
    const core = show([...FOUR, game])
    await screen.findByText('Needs setup')
    expect(tileNames('Home')).toEqual(['Example Lamp', 'Example Game'])
    expect(tileNames('Body')).toEqual(['Example Scale', 'Example Jar'])
    const row = screen.getByRole('link', { name: 'Example Game' }).closest('tr')
    expect(row?.hasAttribute('data-tab')).toBe(true)
    expect(row?.querySelector('th')?.textContent).toBe('Example Game, a tab of Example Lamp')
    fireEvent.click(screen.getByRole('switch', { name: 'Example Game' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/v1/plugins/switches/zorb-game', body: { on: false } },
      ])
    })
  })
})
