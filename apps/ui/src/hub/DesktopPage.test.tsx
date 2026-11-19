// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopPage } from './DesktopPage.tsx'

/** A fake core with one synthetic widget portal; it keeps the compact setting it's sent. */
function fakeCore() {
  const compact: { default: 'on' | 'off'; widgets: Record<string, 'on' | 'off'> } = {
    default: 'on',
    widgets: {},
  }
  const scene = {
    mode: 'windows',
    gate: { monitor: 'primary', corner: 'bottom-left', idleSize: 620, entryScale: 1.11 },
    belt: { limit: 6, order: ['zorbulon'] },
    slots: { count: 3, views: [null, null, null] },
    focus: { open: 'click' },
  }
  const monitors = {
    setup: 'setup-a1',
    monitors: [
      { key: 'mon-a1', primary: true, work: { w: 1000, h: 800 }, scale: 1 },
      { key: 'mon-b2', primary: false, work: { w: 800, h: 600 }, scale: 1.5 },
    ],
  }
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const portal = { id: 'zorbulon', name: 'Example Portal', widget: true }
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const path = url.pathname
    calls.push({ method, path, body })
    if (path === '/v1/plugins') return Promise.resolve(json({ plugins: [portal] }))
    if (path === '/v1/plugins/switches') {
      const sw = { ...portal, description: '', devOnly: false, on: true, running: true }
      const more = [
        { ...sw, id: 'blarnik', name: 'Second Example' },
        { ...sw, id: 'quuxle', name: 'Third Example', on: false, running: false },
      ]
      return Promise.resolve(json({ plugins: [sw, ...more], restarting: false }))
    }
    if (path === '/v1/layout/scene/belt' && method === 'PATCH') {
      scene.belt = { ...scene.belt, ...(body as Partial<typeof scene.belt>) }
      return Promise.resolve(json({ belt: scene.belt }))
    }
    if (path === '/v1/actions') return Promise.resolve(json({ actions: [] }))
    if (path === '/v1/jobs') return Promise.resolve(json({ jobs: [] }))
    if (path === '/v1/layout') {
      return Promise.resolve(
        json({
          widgets: [],
          dock: { monitor: 'primary', edge: 'right', gap: 0 },
          monitors,
          defaultClusters: {},
          compact,
          scene,
        }),
      )
    }
    if (path === '/v1/layout/scene/mode' && method === 'PATCH') {
      scene.mode = (body as { mode: string }).mode
      return Promise.resolve(json({ mode: scene.mode }))
    }
    if (path === '/v1/layout/scene/gate' && method === 'PATCH') {
      scene.gate = { ...scene.gate, ...(body as { monitor: string }) }
      return Promise.resolve(json({ gate: scene.gate }))
    }
    if (path === '/v1/layout/compact' && method === 'PATCH') {
      compact.default = (body as { default: 'on' | 'off' }).default
      return Promise.resolve(json({ compact }))
    }
    if (path === '/v1/layout/zorbulon/compact' && method === 'PATCH') {
      const value = (body as { compact: 'on' | 'off' | null }).compact
      if (value === null) compact.widgets = {}
      else compact.widgets = { zorbulon: value }
      return Promise.resolve(json({ compact }))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, calls }
}

afterEach(() => {
  cleanup()
})

describe('the Desktop page, widget windows', () => {
  it('shows and saves whether widgets are compact by default; a widget’s own choice is not here', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DesktopPage />
      </CoreProvider>,
    )
    const toggle = await screen.findByRole('switch', { name: 'Compact by default' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(screen.queryByRole('group', { name: 'Compact for Example Portal' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Desktop clusters' })).toBeNull()
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
        ['/v1/layout/compact', { default: 'off' }],
      ])
    })
  })
})

describe('the Desktop page, the desktop (#387)', () => {
  it('shows and saves the mode and the gate monitor', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DesktopPage />
      </CoreProvider>,
    )
    const group = await screen.findByRole('group', { name: 'Desktop mode' })
    const pressed = (name: string) =>
      within(group).getByRole('button', { name }).getAttribute('aria-pressed')
    expect(pressed('Widget windows')).toBe('true')
    fireEvent.click(within(group).getByRole('button', { name: 'Scene' }))
    await waitFor(() => {
      expect(pressed('Scene')).toBe('true')
    })
    const select = screen.getByRole('combobox', { name: /gate.s monitor/ })
    fireEvent.change(select, { target: { value: 'mon-b2' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save gate' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
        ['/v1/layout/scene/mode', { mode: 'scene' }],
        ['/v1/layout/scene/gate', { monitor: 'mon-b2' }],
      ])
    })
  })

  it('sizes the gate by its style, and saves only what changed (#593)', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DesktopPage />
      </CoreProvider>,
    )
    // The fake core's gate row has no style, as a core from before #593 sends: it reads as the door.
    const style = await screen.findByRole('combobox', { name: 'Gate style' })
    expect((style as HTMLSelectElement).value).toBe('door')
    const size = screen.getByRole('slider', { name: /Gate size/ })
    expect([size.getAttribute('min'), size.getAttribute('max')]).toEqual(['0.8', '1.2'])
    expect(screen.getByRole('button', { name: 'Save gate' })).toHaveProperty('disabled', true)
    fireEvent.change(style, { target: { value: 'classic' } })
    expect([size.getAttribute('min'), size.getAttribute('max')]).toEqual(['400', '900'])
    expect((size as HTMLInputElement).value).toBe('620')
    fireEvent.change(size, { target: { value: '700' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save gate' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
        ['/v1/layout/scene/gate', { style: 'classic', idleSize: 700 }],
      ])
    })
  })

  it('offers the console, with no size control, and saves only its style (#694)', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DesktopPage />
      </CoreProvider>,
    )
    const style = await screen.findByRole('combobox', { name: 'Gate style' })
    // A door size moved before the switch is not sent: the console has none.
    fireEvent.change(screen.getByRole('slider', { name: /Gate size/ }), {
      target: { value: '0.9' },
    })
    fireEvent.change(style, { target: { value: 'console' } })
    expect(screen.queryByRole('slider', { name: /Gate size/ })).toBeNull()
    expect(screen.getByText(/A status strip, a rail with a row per portal and a pane/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Save gate' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
        ['/v1/layout/scene/gate', { style: 'console' }],
      ])
    })
  })
})

describe('the Desktop page, the belt (#390, #596)', () => {
  it('equips, unequips and grows the belt through its editor, and an off portal cannot be equipped', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DesktopPage />
      </CoreProvider>,
    )
    const rest = await screen.findByRole('list', { name: 'In the collection only' })
    await within(rest).findByRole('button', { name: 'Equip Second Example' })
    // Off: shown, not equippable.
    expect(within(rest).queryByRole('button', { name: 'Equip Third Example' })).toBeNull()
    expect(within(rest).getByText('Off')).toBeTruthy()

    fireEvent.click(within(rest).getByRole('button', { name: 'Equip Second Example' }))
    // Once saved and read back, unequipped from the keyboard.
    await screen.findByText('Second Example equipped at place 2 of 6')
    fireEvent.keyDown(screen.getByRole('button', { name: 'Second Example, place 2 of 6' }), {
      key: 'Delete',
    })
    expect(screen.queryByRole('button', { name: /^Second Example, place/ })).toBeNull()
    await waitFor(() => {
      expect(screen.getByText('Second Example unequipped')).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'One socket more' }))
    await waitFor(() => {
      expect(
        core.calls.filter((c) => c.path === '/v1/layout/scene/belt').map((c) => [c.method, c.body]),
      ).toEqual([
        ['PATCH', { order: ['zorbulon', 'blarnik'] }],
        ['PATCH', { order: ['zorbulon'] }],
        ['PATCH', { limit: 7 }],
      ])
    })
  })
})
