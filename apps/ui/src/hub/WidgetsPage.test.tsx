// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { WidgetsPage } from './WidgetsPage.tsx'

/** A fake core with one synthetic widget portal; it keeps the compact setting it's sent. */
function fakeCore() {
  const compact: { default: 'on' | 'off'; widgets: Record<string, 'on' | 'off'> } = {
    default: 'on',
    widgets: {},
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
      return Promise.resolve(json({ plugins: [sw], restarting: false }))
    }
    if (path === '/v1/actions') return Promise.resolve(json({ actions: [] }))
    if (path === '/v1/jobs') return Promise.resolve(json({ jobs: [] }))
    if (path === '/v1/layout') {
      return Promise.resolve(
        json({
          widgets: [],
          dock: { monitor: 'primary', edge: 'right', gap: 0 },
          monitors: null,
          defaultClusters: {},
          compact,
        }),
      )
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

describe('the Widgets page, compact widgets', () => {
  it('shows and saves the default and a widget’s override', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <WidgetsPage />
      </CoreProvider>,
    )
    const toggle = await screen.findByRole('switch', { name: 'Compact by default' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    const group = screen.getByRole('group', { name: 'Compact for Example Portal' })
    expect(
      within(group).getByRole('button', { name: 'Default' }).getAttribute('aria-pressed'),
    ).toBe('true')

    fireEvent.click(within(group).getByRole('button', { name: 'Off' }))
    await waitFor(() => {
      expect(within(group).getByRole('button', { name: 'Off' }).getAttribute('aria-pressed')).toBe(
        'true',
      )
    })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'Compact by default' }).getAttribute('aria-checked'),
      ).toBe('false')
    })
    fireEvent.click(within(group).getByRole('button', { name: 'Default' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => [c.path, c.body])).toEqual([
        ['/v1/layout/zorbulon/compact', { compact: 'off' }],
        ['/v1/layout/compact', { default: 'off' }],
        ['/v1/layout/zorbulon/compact', { compact: null }],
      ])
    })
  })
})
