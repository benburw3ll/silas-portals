// @vitest-environment jsdom
// The Desktop page after ADR-0039 (#724): the Screen line and the glance slots, and none of the
// mode, the gate's style or size, the belt, the dock or the widget windows, on a fake core with
// invented monitors and portals.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopPage } from './DesktopPage.tsx'

/**
 * A fake core that answers the layout as a core from before ADR-0039 does (the mode, the door, its
 * sizes, the belt, the dock, compact); it keeps the monitor it is sent, or refuses it.
 */
function fakeCore({ refuse = false, hold = Promise.resolve() } = {}) {
  const scene = {
    mode: 'windows',
    gate: {
      ...{ monitor: 'primary', corner: 'bottom-left', style: 'door', doorScale: 1 },
      ...{ idleSize: 620, entryScale: 1.11 },
    },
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
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    if (path === '/v1/plugins') {
      return Promise.resolve(json({ plugins: [{ id: 'zorbulon', name: 'Example Portal' }] }))
    }
    if (path === '/v1/layout') {
      return Promise.resolve(
        json({
          ...{ widgets: [], dock: { monitor: 'primary', edge: 'right', gap: 0 }, monitors },
          ...{ defaultClusters: {}, compact: { default: 'on', widgets: {} }, scene },
        }),
      )
    }
    if (path === '/v1/layout/scene/gate' && method === 'PATCH') {
      // Core answers once `hold` settles, so a test can look at the page while it saves.
      return hold.then(() => {
        if (refuse) return json({ error: 'busy', message: 'Zorbulon says no.' }, 409)
        scene.gate = { ...scene.gate, ...(body as { monitor: string }) }
        return json({ gate: scene.gate })
      })
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, calls }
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

afterEach(() => {
  cleanup()
})

describe('the Desktop page (ADR-0039)', () => {
  it('has the Screen line and the glance slots, and no mode, style, size, belt, widget-windows or dock control', async () => {
    let answer: (() => void) | undefined
    const hold = new Promise<void>((r) => {
      answer = r
    })
    const core = fakeCore({ hold })
    show(core)
    const screenCard = within(await screen.findByRole('region', { name: 'Screen' }))
    const monitor = await screenCard.findByRole('combobox', { name: 'Monitor' })
    expect((monitor as HTMLSelectElement).value).toBe('primary')
    expect(await screen.findByRole('list', { name: 'Glance slots' })).toBeTruthy()
    // Every card on the page: the Screen and the slots, nothing else.
    expect(screen.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual([
      'Screen',
      'Glance slots',
    ])
    for (const name of [/mode/i, /style/i, /size/i, /belt/i, /dock/i, /compact/i, /widget/i]) {
      expect(screen.queryByRole('group', { name })).toBeNull()
      expect(screen.queryByRole('combobox', { name })).toBeNull()
      expect(screen.queryByRole('switch', { name })).toBeNull()
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByRole('slider')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Equip|One socket/ })).toBeNull()
    expect(screen.queryByText(/belt|gate|dock|widget windows/i)).toBeNull()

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
    expect((await screen.findByRole('status')).textContent).toBe('Saved')
    expect((monitor as HTMLSelectElement).disabled).toBe(false)
    expect((monitor as HTMLSelectElement).value).toBe('mon-b2')
  })

  it('shows the monitor core still holds when it refuses the change', async () => {
    const core = fakeCore({ refuse: true })
    show(core)
    const monitor = await screen.findByRole('combobox', { name: 'Monitor' })
    fireEvent.change(monitor, { target: { value: 'mon-b2' } })
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved: Zorbulon says no.')
    expect((monitor as HTMLSelectElement).value).toBe('primary')
  })
})
