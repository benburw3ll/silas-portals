// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationView } from './api.ts'
import { AutomationsPage } from './AutomationsPage.tsx'

/** A synthetic automation, as GET /v1/automations answers once core adds #159's fields. */
const auto = (over: Partial<AutomationView>): AutomationView => ({
  n: 1,
  id: 'zorbulon.glow',
  owner: 'zorbulon',
  source: 'default',
  title: 'Zorbulon glow',
  description: '',
  spec: { trigger: { event: 'zorbulon.rang' }, conditions: [], params: {} },
  params: {},
  values: {},
  on: false,
  gone: false,
  running: false,
  skips: { condition: 0, cooldown: 0, hourly: 0, global: 0, running: 0 },
  lastSkipAt: null,
  lastSkipReason: null,
  warnings: [],
  summary: 'When the zorbulon rings: glow a room',
  available: true,
  reason: null,
  lastRun: null,
  choicesFrom: {},
  ...over,
})

function fakeCore(automations: AutomationView[]) {
  const list = structuredClone(automations)
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const path = url.pathname
    calls.push({ method, path: path + url.search, body })
    if (path === '/v1/automations' && method === 'GET')
      return Promise.resolve(json({ automations: list }))
    if (path === '/v1/profile') {
      const units = { weight: 'kg', length: 'cm', temperature: 'c' }
      const profile = { name: '', timeZone: 'UTC', units, aboutMe: '', location: null }
      return Promise.resolve(json({ profile, updatedAt: null }))
    }
    if (path === '/v1/plugins') {
      return Promise.resolve(
        json({ plugins: [{ id: 'zorbulon', name: 'Example Portal', widget: true }] }),
      )
    }
    if (path === '/v1/layout') {
      return Promise.resolve(
        json({
          widgets: [],
          dock: { monitor: 'm', edge: 'right', gap: 8 },
          monitors: null,
          defaultClusters: { zorbulon: 'home' },
        }),
      )
    }
    const m = /^\/v1\/automations\/([^/]+)(\/.*)?$/.exec(path)
    const a = list.find((x) => x.id === decodeURIComponent(m?.[1] ?? ''))
    if (a !== undefined && m?.[2] === undefined && method === 'PATCH') {
      const patch = body as { on?: boolean; params?: Record<string, unknown> }
      if (patch.on !== undefined) a.on = patch.on
      a.params = { ...a.params, ...patch.params }
      a.values = { ...a.values, ...patch.params }
      return Promise.resolve(json(a))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  const sent = (method: string) => calls.filter((c) => c.method === method)
  return { client, calls, sent }
}

afterEach(() => {
  cleanup()
})

function show(automations: AutomationView[]) {
  const core = fakeCore(automations)
  render(
    <CoreProvider client={core.client}>
      <AutomationsPage />
    </CoreProvider>,
  )
  return core
}

describe('the Automations page', () => {
  it("groups a portal's automations under its cluster and name, and the owner's under Yours", async () => {
    show([
      auto({}),
      auto({ n: 2, id: 'core.mine', owner: 'core', source: 'owner', title: 'My zorb' }),
    ])
    const home = await screen.findByRole('region', { name: 'Home' })
    const portal = within(home).getByRole('region', { name: 'Example Portal' })
    expect(within(portal).getByText('Zorbulon glow')).toBeTruthy()
    expect(within(portal).getByText('When the zorbulon rings: glow a room')).toBeTruthy()
    const yours = screen.getByRole('region', { name: 'Yours' })
    expect(within(yours).getByText('My zorb')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Body' })).toBeNull()
  })

  it('switches one at once, and keeps an unavailable one off with its reason', async () => {
    const core = show([
      auto({}),
      auto({
        n: 2,
        id: 'zorbulon.dusk',
        title: 'Zorbulon dusk',
        available: false,
        reason: 'Needs a location for sunset. Set it in Settings.',
        spec: { trigger: { sun: 'sunset' }, conditions: [], params: {} },
      }),
    ])
    const dusk = await screen.findByRole('switch', { name: 'Zorbulon dusk' })
    expect((dusk as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText('Unavailable')).toBeTruthy()
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0)
    expect(screen.getByText(/A sun automation needs a location/)).toBeTruthy()
    fireEvent.click(dusk)
    fireEvent.click(screen.getByRole('switch', { name: 'Zorbulon glow' }))
    await waitFor(() => {
      expect(core.sent('PATCH')).toEqual([
        { method: 'PATCH', path: '/v1/automations/zorbulon.glow', body: { on: true } },
      ])
    })
  })

  it('leaves out the location line when no sun automation exists', async () => {
    show([auto({})])
    await screen.findByText('Zorbulon glow')
    expect(screen.queryByText(/needs a location/)).toBeNull()
  })
})
