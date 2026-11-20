// @vitest-environment jsdom
// The hub's console skin (#702), always on since ADR-0039 (#724): the family and the mark on the
// root whatever style core answers, the Portals page's table, and a portal's empty section folded
// to one line, on a fake core with invented portals.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { Hub } from './Hub.tsx'
import { PortalPage } from './PortalPage.tsx'
import { PortalsPage } from './PortalsPage.tsx'

const portal = (id: string, name: string, on = true) => ({
  ...{ id, name, description: `${name}, invented.`, devOnly: false, widget: true, glyph: 'lamp' },
  ...{ on, running: on },
})

/** The layout as a core from before ADR-0039 answers it, in this gate style. */
const layout = (style: string) => ({
  widgets: [{ widget: 'zorb-lamp', cluster: 'home' }],
  dock: { monitor: 'primary', edge: 'right', gap: 0 },
  monitors: null,
  defaultClusters: {},
  scene: {
    mode: 'scene',
    gate: { monitor: 'primary', corner: 'bottom-left', style, idleSize: 120, entryScale: 1 },
    belt: { limit: 6, order: [] },
    slots: { count: 0, views: [] },
    focus: { open: 'click' },
  },
})

/** Core answers `routes` by path; every other read is a 404. */
function client(routes: Record<string, unknown>) {
  const fetch: typeof globalThis.fetch = (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const body = routes[path]
    const status = body === undefined ? 404 : 200
    return Promise.resolve(
      new Response(JSON.stringify(body ?? { error: 'not_found' }), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )
  }
  return new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
}

/** A ready portal's line view with this value. */
const line = (value: string) => ({
  ...{ shape: 'line', state: 'ready', updatedAt: '2026-01-01T00:00:00.000Z' },
  payload: { value, state: '', tone: 'neutral' },
})

const ROUTES = {
  '/v1/plugins/switches': {
    plugins: [
      portal('zorb-lamp', 'Example Lamp'),
      portal('zorb-note', 'Example Note'),
      portal('zorb-scale', 'Example Scale'),
      portal('zorb-jar', 'Example Jar', false),
    ],
    restarting: false,
  },
  '/v1/portals/status': {
    portals: [
      { id: 'zorb-lamp', name: 'Example Lamp', status: { state: 'ready' } },
      { id: 'zorb-note', name: 'Example Note', status: { state: 'ready' } },
      { id: 'zorb-scale', name: 'Example Scale', status: { state: 'needs-setup', step: 'Pair.' } },
    ],
  },
  '/v1/portals/zorb-lamp/glance/line': line('42 zorbs'),
  '/v1/portals/zorb-note/glance/line': line('2 of 6 notes kept.'),
}

const show = (routes: Record<string, unknown>, ui: ReactNode) =>
  render(<CoreProvider client={client(routes)}>{ui}</CoreProvider>)

afterEach(() => {
  cleanup()
  location.hash = ''
})

describe('the hub in the console skin', () => {
  it('carries the console family and the mark on its root whatever style core answers', async () => {
    const answers: [string, Record<string, unknown>][] = [
      ['door', { '/v1/layout': layout('door') }],
      ['classic', { '/v1/layout': layout('classic') }],
      ['console', { '/v1/layout': layout('console') }],
      ['no layout read', {}],
    ]
    for (const [style, routes] of answers) {
      const hub = show({ ...ROUTES, ...routes }, <Hub />)
      // The Home group needs the layout's clusters, so core's style has been read by then; with no
      // layout, every portal is in Body.
      const group = '/v1/layout' in routes ? 'Home' : 'Body'
      await screen.findByRole('heading', { name: group })
      const root = hub.container.firstElementChild
      expect([style, root?.getAttribute('data-hub-skin')]).toEqual([style, 'console'])
      expect(root?.getAttribute('data-wb-family')).toBe('console')
      expect(screen.getByRole('main').getAttribute('data-wb-family')).toBe('console')
      cleanup()
    }
  })

  it('has no file under hub/ that names the door’s Lever or the art’s SCENE_LAYERS', () => {
    const dir = import.meta.dirname
    const sources = readdirSync(dir).filter(
      (f) => /\.(ts|tsx|css)$/.test(f) && f !== 'HubSkin.test.tsx',
    )
    expect(sources.length).toBeGreaterThan(20)
    const named = sources.filter((f) =>
      /\bLever\b|SCENE_LAYERS/.test(readFileSync(join(dir, f), 'utf8')),
    )
    expect(named).toEqual([])
  })

  it('lists every portal as a row with its switch; a ready one says nothing, set up is amber', async () => {
    show({ ...ROUTES, '/v1/layout': layout('door') }, <PortalsPage />)
    await screen.findByText('42 zorbs')
    await screen.findByText('2 of 6 notes kept.')
    const rows = screen.getAllByRole('row')
    expect(rows).toHaveLength(4)
    // Each switch is the family's flat one, with no lever's word beside it.
    for (const row of rows) expect(within(row).getByRole('switch').textContent).toBe('')
    // A number in the number face, words in the UI face.
    expect(screen.getByText('42 zorbs').hasAttribute('data-number')).toBe(true)
    // A sentence that starts with a digit is words, not a number (#900).
    expect(screen.getByText('2 of 6 notes kept.').hasAttribute('data-number')).toBe(false)
    // A row's word cell (glyph, name, word, value, switch): its text and its colour.
    const word = (name: string) => {
      const cell = screen.getByRole('rowheader', { name }).closest('tr')?.cells[2]
      return [cell?.textContent, cell?.style.color]
    }
    await screen.findByText('Needs setup')
    expect(word('Example Lamp')).toEqual(['', 'var(--wb-text-muted)'])
    expect(word('Example Scale')).toEqual(['Needs setup', 'var(--wb-tone-warn)'])
    expect(word('Example Jar')).toEqual(['', 'var(--wb-text-muted)'])
    expect(screen.getByRole('heading', { name: 'Home' })).toBeTruthy()
  })

  it('folds a portal page’s empty section to one line', async () => {
    const master = {
      ...{ id: 'zorb-lamp', name: 'Example Lamp', wants: [], nudges: [], memory: false },
      ...{
        may: [{ action: 'zorb-lamp.poke', may: 'ask', mutates: true, label: 'Poke the lamp' }],
        catalog: [],
      },
    }
    show({ ...ROUTES, '/v1/masters': { masters: [master] } }, <PortalPage id="zorb-lamp" />)
    const line = await screen.findByText('No goals')
    const goals = line.closest('section')
    expect(goals?.id).toBe('goals')
    expect(goals?.hasAttribute('data-folded')).toBe(true)
    expect(goals?.textContent).toBe('Goals and timesNo goals')
    const may = screen.getByRole('region', { name: 'What Silas may do' })
    expect(may.hasAttribute('data-folded')).toBe(false)
    // Core's label when it sends one (#812); else words from the id (PortalPage.test.tsx).
    expect(within(may).getByTitle('zorb-lamp.poke').textContent).toBe('Poke the lamp')
    // The memory switch is the family's flat switch, with no lever's word beside it.
    await waitFor(() => {
      expect(
        within(may).getByRole('switch', { name: 'Remember things about Example Lamp' }).textContent,
      ).toBe('')
    })
  })
})
