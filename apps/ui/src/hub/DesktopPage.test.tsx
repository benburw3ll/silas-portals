// @vitest-environment jsdom
// The Desktop page (#724, #730; ADR-0039, ADR-0040): "On the desktop", one table of every portal
// with Hidden · Glance · Full (#1441: "Off" read as switching the portal off), the order, the
// foot, and the Screen line under it, on a fake core with invented portals and monitors.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopPage } from './DesktopPage.tsx'

interface FakePortal {
  id: string
  name: string
  on?: boolean
  widget?: boolean
  views?: string[]
  setup?: boolean
}

/** Six invented portals with a widget, one without; the views are `<id>-<n>`. */
const PORTALS: FakePortal[] = [
  { id: 'zorb-lamp', name: 'Example Lamp', views: ['Lamp now'] },
  { id: 'zorb-jar', name: 'Example Jar', views: ['Jar today', 'Jar week'] },
  { id: 'zorb-scale', name: 'Example Scale', views: ['Scale now'], setup: true },
  { id: 'zorb-note', name: 'Example Note', views: ['Note now'] },
  { id: 'zorb-bare', name: 'Example Bare', views: [] },
  { id: 'zorb-off', name: 'Example Off', on: false, views: ['Off now'] },
  { id: 'zorb-quiet', name: 'Example Quiet', widget: false },
]
const viewId = (p: FakePortal, i: number) => `${p.id}-${String(i)}`

/**
 * A fake core: the layout as core answers it after #728 (and with the keys of an older core
 * still in it), the desktop route changing one portal in both lists, and the order route. It
 * refuses a desktop change with `refuse` while that is set.
 */
function fakeCore({ hold = Promise.resolve() } = {}) {
  let order = ['zorb-note', 'zorb-lamp', 'zorb-jar', 'zorb-scale', 'zorb-bare']
  const glance = new Map<string, string>([['zorb-lamp', 'zorb-lamp-0']])
  const kept = new Set(['zorb-note'])
  let monitor = 'primary'
  const state = { refuse: null as null | { code: string; message: string } }
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const layout = () => ({
    ...{ widgets: [], dock: { monitor: 'primary', edge: 'right', gap: 0 }, defaultClusters: {} },
    monitors: {
      monitors: [
        { key: 'mon-a1', primary: true, work: { w: 1000, h: 800 } },
        { key: 'mon-b2', primary: false, work: { w: 800, h: 600 } },
      ],
    },
    compact: { default: 'on', widgets: {} },
    scene: {
      mode: 'scene',
      gate: { monitor, corner: 'bottom-left', style: 'console', idleSize: 620, entryScale: 1.11 },
      belt: { limit: 12, order },
      slots: {
        count: order.filter((id) => glance.has(id) && !kept.has(id)).length,
        views: order
          .filter((id) => glance.has(id) && !kept.has(id))
          .map((id) => ({ portal: id, view: glance.get(id) ?? '' })),
      },
      kept: { ids: order.filter((id) => kept.has(id)) },
      focus: { open: 'click' },
    },
  })
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    if (path === '/v1/plugins/switches') {
      const plugins = PORTALS.map((p) => ({
        ...{ id: p.id, name: p.name, description: '', devOnly: false, glyph: 'lamp' },
        ...{ widget: p.widget ?? true, on: p.on ?? true, running: p.on ?? true },
      }))
      return json({ plugins, restarting: false })
    }
    if (path === '/v1/plugins') {
      // A dev home's synthetic stand-in (#395) as well: it runs with a widget and has no switch.
      const running = [
        ...PORTALS.filter((p) => p.on ?? true),
        { id: 'zorb-01', name: 'Example 01', views: ['Stand-in now'] },
      ]
      return json({
        plugins: running.map((p) => ({
          ...{ id: p.id, name: p.name, widget: p.widget ?? true },
          scene: {
            glyph: 'lamp',
            glance: (p.views ?? []).map((label, i) => ({ id: viewId(p, i), label, shape: 'line' })),
          },
        })),
      })
    }
    if (path === '/v1/portals/status') {
      const portals = PORTALS.filter((p) => p.on ?? true).map((p) => ({
        ...{ id: p.id, name: p.name },
        status: p.setup === true ? { state: 'needs-setup', step: 'Pair it.' } : { state: 'ready' },
      }))
      return json({ portals })
    }
    if (path === '/v1/layout') return json(layout())
    const desk = /^\/v1\/layout\/([a-z-]+)\/desktop$/.exec(path)
    if (desk !== null && method === 'PATCH') {
      await hold
      // Refused as core's layout routes refuse: the code, and its words in `issues`.
      if (state.refuse !== null) {
        const { code, message } = state.refuse
        const status = code.endsWith('_full') ? 409 : 400
        return json({ error: code, issues: [{ message }] }, status)
      }
      const id = desk[1] ?? ''
      const { show, view } = body as { show: string; view?: string }
      if (show === 'off') {
        glance.delete(id)
        kept.delete(id)
      } else if (show === 'glance') {
        glance.set(id, view ?? glance.get(id) ?? `${id}-0`)
        kept.delete(id)
      } else kept.add(id)
      return json({ desktop: { show, view: glance.get(id) ?? null } })
    }
    if (path === '/v1/layout/scene/belt' && method === 'PATCH') {
      order = (body as { order: string[] }).order
      return json({ belt: { limit: 12, order } })
    }
    if (path === '/v1/layout/scene/gate' && method === 'PATCH') {
      await hold
      if (state.refuse !== null) return json({ error: 'busy', message: 'Zorbulon says no.' }, 409)
      monitor = (body as { monitor: string }).monitor
      return json({ gate: { monitor } })
    }
    return json({ error: 'not_found' }, 404)
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, calls, state }
}

function show(core: ReturnType<typeof fakeCore>) {
  render(
    <CoreProvider client={core.client}>
      <DesktopPage />
    </CoreProvider>,
  )
}

const patches = (calls: { method: string; path: string; body: unknown }[]) =>
  calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])

/** A portal's row in the table. */
const row = (name: string) => {
  const th = screen.getByRole('rowheader', { name: new RegExp(`^${name}`) })
  const tr = th.closest('tr')
  if (tr === null) throw new Error(`no row for ${name}`)
  return tr
}
const control = (name: string) =>
  within(row(name)).getByRole('group', { name: `${name} on the desktop` })
const pressed = (name: string) =>
  within(control(name))
    .getAllByRole('button')
    .filter((b) => b.getAttribute('aria-pressed') === 'true')
    .map((b) => b.textContent)
const click = (name: string, button: string) => {
  fireEvent.click(within(control(name)).getByRole('button', { name: button }))
}

afterEach(() => {
  cleanup()
})

describe('the Desktop page’s table (ADR-0040)', () => {
  it('lists every portal with a widget, in the portal order and then the rest by name', async () => {
    show(fakeCore())
    await screen.findByRole('rowheader', { name: /^Example Note/ })
    const table = screen.getByRole('table', { name: 'On the desktop' })
    expect(
      within(table)
        .getAllByRole('rowheader')
        .map((h) => h.firstChild?.textContent),
    ).toEqual([
      'Example Note',
      'Example Lamp',
      'Example Jar',
      'Example Scale',
      'Example Bare',
      'Example 01',
      'Example Off',
    ])
    expect(row('Example 01').hasAttribute('data-off')).toBe(false)
    expect(pressed('Example Note')).toEqual(['Full'])
    expect(pressed('Example Lamp')).toEqual(['Glance'])
    expect(pressed('Example Jar')).toEqual(['Hidden'])
  })

  it('sends one request for Hidden, Glance and Full, and a refusal puts the control back with its red line', async () => {
    const core = fakeCore()
    show(core)
    await screen.findByRole('rowheader', { name: /^Example Jar/ })
    click('Example Jar', 'Glance')
    await waitFor(() => {
      expect(pressed('Example Jar')).toEqual(['Glance'])
    })
    click('Example Lamp', 'Full')
    await waitFor(() => {
      expect(pressed('Example Lamp')).toEqual(['Full'])
    })
    click('Example Note', 'Hidden')
    await waitFor(() => {
      expect(pressed('Example Note')).toEqual(['Hidden'])
    })
    expect(patches(core.calls)).toEqual([
      ['/v1/layout/zorb-jar/desktop', { show: 'glance' }],
      ['/v1/layout/zorb-lamp/desktop', { show: 'full' }],
      ['/v1/layout/zorb-note/desktop', { show: 'off' }],
    ])
    // No "Saved" anywhere: the control is the answer.
    expect(screen.queryByText(/Saved/)).toBeNull()

    const refusals: [string, string, string][] = [
      ['slots_full', 'Glance', 'Twelve are at a glance already'],
      ['kept_full', 'Full', 'Six are kept open already'],
      ['unknown_view', 'Glance', 'Zorbulon is busy.'],
    ]
    for (const [code, button, words] of refusals) {
      core.state.refuse = { code, message: 'Zorbulon is busy.' }
      click('Example Note', button)
      expect(
        (await within(row('Example Note')).findByRole('alert', {}, { timeout: 2000 })).textContent,
      ).toBe(words)
      expect(pressed('Example Note')).toEqual(['Hidden'])
    }
    expect(patches(core.calls)).toHaveLength(6)
  })

  it('dims an off row with only Hidden active, disables Glance with no view, and shows the views only at a glance with two or more', async () => {
    const core = fakeCore()
    show(core)
    await screen.findByRole('rowheader', { name: /^Example Off/ })
    const enabled = (name: string) =>
      within(control(name))
        .getAllByRole('button')
        .filter((b) => !(b as HTMLButtonElement).disabled)
        .map((b) => b.textContent)
    expect(row('Example Off').hasAttribute('data-off')).toBe(true)
    expect(enabled('Example Off')).toEqual(['Hidden'])
    // The amber line leads to the portal's page, where the step is taken (#822).
    const off = within(row('Example Off')).getByRole('link', { name: 'Switch it on first' })
    expect(off.getAttribute('href')).toBe('#/portals/zorb-off')
    const setup = await within(row('Example Scale')).findByRole('link', {
      name: 'Needs setup',
    })
    expect(setup.getAttribute('href')).toBe('#/portals/zorb-scale')
    expect(row('Example Scale').hasAttribute('data-off')).toBe(true)
    expect(enabled('Example Scale')).toEqual(['Hidden'])
    expect(enabled('Example Bare')).toEqual(['Hidden', 'Full'])
    expect(row('Example Bare').hasAttribute('data-off')).toBe(false)

    // One view at a glance: no second control. Two views, off: none either.
    const views = (name: string) =>
      within(row(name)).queryByRole('group', { name: `${name}'s glance` })
    expect(views('Example Lamp')).toBeNull()
    expect(views('Example Jar')).toBeNull()
    click('Example Jar', 'Glance')
    const jar = await within(row('Example Jar')).findByRole('group', {
      name: "Example Jar's glance",
    })
    expect(
      within(jar).getByRole('button', { name: 'Jar today' }).getAttribute('aria-pressed'),
    ).toBe('true')
    fireEvent.click(within(jar).getByRole('button', { name: 'Jar week' }))
    await waitFor(() => {
      expect(patches(core.calls).at(-1)).toEqual([
        '/v1/layout/zorb-jar/desktop',
        { show: 'glance', view: 'zorb-jar-1' },
      ])
    })
    await waitFor(() => {
      expect(
        within(jar).getByRole('button', { name: 'Jar week' }).getAttribute('aria-pressed'),
      ).toBe('true')
    })
  })

  it('saves the order with ↑ and ↓, and counts the rows at a glance and full', async () => {
    const core = fakeCore()
    show(core)
    await screen.findByRole('rowheader', { name: /^Example Note/ })
    const foot = () => screen.getByText(/at a glance ·/).textContent
    expect(foot()).toBe('1 at a glance · 1 full')
    const button = (name: string, way: 'up' | 'down') =>
      screen.getByRole<HTMLButtonElement>('button', { name: `Move ${name} ${way}` })
    expect(button('Example Note', 'up').disabled).toBe(true)
    expect(button('Example Bare', 'down').disabled).toBe(true)
    expect(button('Example Off', 'up').disabled).toBe(true)
    expect(button('Example Off', 'down').disabled).toBe(true)
    fireEvent.click(button('Example Lamp', 'up'))
    await waitFor(() => {
      expect(screen.getAllByRole('rowheader')[0]?.firstChild?.textContent).toBe('Example Lamp')
    })
    fireEvent.click(button('Example Lamp', 'down'))
    await waitFor(() => {
      expect(screen.getAllByRole('rowheader')[0]?.firstChild?.textContent).toBe('Example Note')
    })
    const rest = ['zorb-jar', 'zorb-scale', 'zorb-bare']
    expect(patches(core.calls)).toEqual([
      ['/v1/layout/scene/belt', { order: ['zorb-lamp', 'zorb-note', ...rest] }],
      ['/v1/layout/scene/belt', { order: ['zorb-note', 'zorb-lamp', ...rest] }],
    ])
    click('Example Jar', 'Glance')
    await waitFor(() => {
      expect(foot()).toBe('2 at a glance · 1 full')
    })
  })
})

describe('the Desktop page (ADR-0039)', () => {
  it('has the table and the Screen line, and no mode, style, size, belt, widget-windows or dock control', async () => {
    let answer: (() => void) | undefined
    const hold = new Promise<void>((r) => {
      answer = r
    })
    const core = fakeCore({ hold })
    show(core)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('On the desktop')
    const screenCard = within(await screen.findByRole('region', { name: 'Screen' }))
    const monitor = await screenCard.findByRole('combobox', { name: 'Monitor' })
    expect((monitor as HTMLSelectElement).value).toBe('primary')
    expect(await screen.findByRole('table', { name: 'On the desktop' })).toBeTruthy()
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Screen',
    ])
    for (const name of [/mode/i, /style/i, /size/i, /belt/i, /dock/i, /compact/i, /slot/i]) {
      expect(screen.queryByRole('combobox', { name })).toBeNull()
      expect(screen.queryByRole('switch', { name })).toBeNull()
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByRole('slider')).toBeNull()

    // A monitor is saved as soon as it is chosen, with nothing but the monitor; while core has not
    // answered, the select shows the choice and waits.
    fireEvent.change(monitor, { target: { value: 'mon-b2' } })
    await waitFor(() => {
      expect(patches(core.calls)).toEqual([['/v1/layout/scene/gate', { monitor: 'mon-b2' }]])
    })
    await waitFor(() => {
      expect((monitor as HTMLSelectElement).disabled).toBe(true)
    })
    expect((monitor as HTMLSelectElement).value).toBe('mon-b2')
    answer?.()
    expect((await screen.findByRole('status')).textContent).toBe('Saved.')
    expect((monitor as HTMLSelectElement).disabled).toBe(false)
    expect((monitor as HTMLSelectElement).value).toBe('mon-b2')
  })

  it('shows the monitor core still holds when it refuses the change', async () => {
    const core = fakeCore()
    core.state.refuse = { code: 'busy', message: 'Zorbulon says no.' }
    show(core)
    const monitor = await screen.findByRole('combobox', { name: 'Monitor' })
    fireEvent.change(monitor, { target: { value: 'mon-b2' } })
    const screenCard = within(screen.getByRole('region', { name: 'Screen' }))
    expect((await screenCard.findByRole('alert')).textContent).toBe('Not saved: Zorbulon says no.')
    expect((monitor as HTMLSelectElement).value).toBe('primary')
  })
})
