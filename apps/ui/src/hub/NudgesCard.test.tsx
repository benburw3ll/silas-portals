// @vitest-environment jsdom
// The hub's Nudges card (#490) against an in-memory core: its rows save through
// PATCH /v1/masters/<id>, and the lights portal off holds the locks. Synthetic rooms and an
// invented time only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { NudgeSettings, NudgeView } from './api.ts'
import { NudgesCard } from './NudgesCard.tsx'

const nudge = (name: string, title: string, portal: string): NudgeView => ({
  name,
  title,
  portal,
  on: false,
  share: null,
  lock: { on: false, room: null },
  lockStep: true,
  next: null,
  nextStart: null,
})

const SETTINGS: NudgeSettings = {
  quietHours: { start: '22:00', end: '07:00' },
  daily: 5,
  perPortal: 2,
  snoozeMinutes: 30,
  cueOn: false,
  cueAction: 'hue.cue',
  cueRoom: null,
  lockAction: 'hue.lock',
  unlockAction: 'hue.unlock',
  unlockAllAction: 'hue.unlockAll',
  fadeMinutes: 10,
  colour: '#ff0000',
}

/** The routes the card uses, in memory; `lights` says whether the lights portal runs. */
function fakeCore(lights = true) {
  const nudges = [
    nudge('weight.weighIn', 'Weigh-in', 'weight'),
    {
      ...nudge('gratitude.entry', 'Gratitude entry', 'gratitude'),
      next: { day: '2030-01-02', time: '07:30' },
    },
  ]
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const portal = (id: string, name: string, running: boolean) => ({
    id,
    name,
    description: 'An example portal.',
    devOnly: false,
    widget: true,
    on: running,
    running,
  })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (method !== 'GET') calls.push({ method, path, body })
    if (path === '/v1/nudges') return Promise.resolve(json({ nudges, settings: SETTINGS }))
    if (path === '/v1/plugins/switches') {
      return Promise.resolve(
        json({
          plugins: [
            portal('hue', 'Lights', lights),
            portal('weight', 'Example Portal', true),
            portal('gratitude', 'Example Journal', true),
          ],
          restarting: false,
        }),
      )
    }
    if (path === '/v1/masters') {
      const may = [{ action: 'hue.lock', may: 'ask', mutates: true }]
      const master = {
        id: 'hue',
        name: 'Lights',
        wants: [],
        may,
        nudges: [],
        memory: false,
        catalog: [],
      }
      return Promise.resolve(json({ masters: [master] }))
    }
    if (path === '/v1/actions/hue.rooms') {
      return Promise.resolve(json({ output: { choices: [{ id: '1', label: 'Room A' }] } }))
    }
    if (path.startsWith('/v1/masters/') && method === 'PATCH') {
      const id = path.slice('/v1/masters/'.length)
      return Promise.resolve(
        json({ id, name: id, wants: [], may: [], nudges: [], memory: false, catalog: [] }),
      )
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  const writes = (prefix: string) =>
    calls.filter((c) => c.path.startsWith(prefix)).map(({ path, body }) => ({ path, body }))
  return { client, calls, writes }
}

function show(lights = true) {
  const core = fakeCore(lights)
  render(
    <CoreProvider client={core.client}>
      <NudgesCard />
    </CoreProvider>,
  )
  return core
}

afterEach(cleanup)

describe('the Nudges card', () => {
  it('lists both nudges and saves a switch, a lock and a room through PATCH /v1/masters/<id>', async () => {
    const core = show()
    const row = await screen.findByRole('group', { name: 'Weigh-in' })
    expect(screen.getByRole('group', { name: 'Gratitude entry' })).toBeTruthy()
    expect(within(row).getByText('Example Portal')).toBeTruthy()
    fireEvent.click(within(row).getByRole('switch', { name: 'Weigh-in nudge' }))
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toHaveLength(1)
    })
    fireEvent.click(within(row).getByRole('switch', { name: 'Weigh-in lock' }))
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toHaveLength(2)
    })
    await within(row).findByRole('option', { name: 'Room A' })
    fireEvent.change(within(row).getByLabelText('Room'), { target: { value: '1' } })
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toHaveLength(3)
    })
    const share = within(row).getByLabelText('Budget share (%)')
    fireEvent.change(share, { target: { value: '40' } })
    fireEvent.blur(share)
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toEqual([
        { path: '/v1/masters/weight', body: { nudges: { 'weight.weighIn': { on: true } } } },
        {
          path: '/v1/masters/weight',
          body: { nudges: { 'weight.weighIn': { lock: { on: true } } } },
        },
        {
          path: '/v1/masters/weight',
          body: { nudges: { 'weight.weighIn': { lock: { room: '1' } } } },
        },
        { path: '/v1/masters/weight', body: { nudges: { 'weight.weighIn': { share: 0.4 } } } },
      ])
    })
    // The want's time stays under Portal masters; the card only says it.
    const other = screen.getByRole('group', { name: 'Gratitude entry' })
    expect(within(other).getByText(/Starts at 07:30/)).toBeTruthy()
    // The card shows the lock action's `may` and never sets it.
    expect(screen.getByText(/is Ask now/)).toBeTruthy()
  })

  it('disables the locks and their rooms while the lights portal is off', async () => {
    const core = show(false)
    expect(await screen.findByText(/Lights portal is off/)).toBeTruthy()
    const row = screen.getByRole('group', { name: 'Weigh-in' })
    expect(
      within(row).getByRole('switch', { name: 'Weigh-in lock' }).hasAttribute('disabled'),
    ).toBe(true)
    expect(within(row).getByLabelText('Room').hasAttribute('disabled')).toBe(true)
    // The rest works: the nudge's own switch saves.
    fireEvent.click(within(row).getByRole('switch', { name: 'Weigh-in nudge' }))
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toHaveLength(1)
    })
    expect(core.calls.some((c) => c.path === '/v1/actions/hue.rooms')).toBe(false)
  })
})
