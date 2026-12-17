// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AutomationView } from './api.ts'
import { LAPSED_LINE } from './AutomationDetails.tsx'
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
  ok: 'none',
  asks: [],
  ...over,
})

/** A synthetic automation proposal waiting in the inbox (#148). */
const PROPOSAL = {
  id: 9,
  kind: 'automation',
  portal: null,
  from: 'silas',
  title: 'Glow at dusk',
  why: 'An invented reason.',
  change: 'Add the automation “Glow at dusk”.',
  payload: { title: 'Glow at dusk', spec: {} },
  state: 'pending',
  created: '2030-01-01T00:00:00.000Z',
  expires: '2030-01-08T00:00:00.000Z',
  decidedAt: null,
  decidedWhere: null,
  reason: null,
  replaces: null,
}

function fakeCore(
  automations: AutomationView[],
  opts: { refuse?: boolean; proposal?: boolean } = {},
) {
  const list = structuredClone(automations)
  let pending: (typeof PROPOSAL)[] = opts.proposal === true ? [PROPOSAL] : []
  const history: (typeof PROPOSAL)[] = []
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
    if (path === '/v1/proposals' && method === 'GET') {
      return Promise.resolve(json({ pending, history }))
    }
    if (path === '/v1/proposals/9/approve' && method === 'POST') {
      // Approving applies it: core makes the owner's automation, and the proposal is history.
      pending = []
      history.push({ ...PROPOSAL, state: 'approved' })
      list.push(
        auto({
          n: 3,
          id: 'core.glowAtDusk',
          owner: 'core',
          source: 'proposal',
          title: 'Glow at dusk',
        }),
      )
      return Promise.resolve(json({ proposal: { ...PROPOSAL, state: 'approved' } }))
    }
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
    if (path === '/v1/nudges') {
      const lock = { on: false, room: null }
      const nudge = (name: string, title: string, on: boolean) => ({
        ...{ name, title, portal: 'zorbulon', on, share: null, lock, lockStep: false },
        ...{ voiceStep: false, saying: null, next: null, nextStart: null },
        ...{ description: 'A synthetic nudge.', startsAtGoal: true },
      })
      const settings = {
        ...{ daily: 5, perPortal: 2, snoozeMinutes: 30, cueOn: false },
        ...{ cueAction: 'zorbulon.cue', cueRoom: null, lockAction: 'zorbulon.lock' },
        ...{ unlockAction: 'zorbulon.unlock', unlockAllAction: 'zorbulon.unlockAll' },
        ...{ sayAction: 'zorbulon.say', fadeMinutes: 10, colour: '#ff0000' },
      }
      const nudges = [
        nudge('zorbulon.water', 'Water', true),
        nudge('zorbulon.stand', 'Stand', true),
        nudge('zorbulon.nap', 'Nap', false),
      ]
      return Promise.resolve(json({ nudges, settings }))
    }
    if (path === '/v1/actions/zorbulon.rooms' && method === 'POST') {
      return Promise.resolve(
        json({
          output: {
            choices: [
              { id: 'r1', label: 'Attic' },
              { id: 'r2', label: 'Cellar' },
            ],
          },
        }),
      )
    }
    const m = /^\/v1\/automations\/([^/]+)(\/.*)?$/.exec(path)
    const a = list.find((x) => x.id === decodeURIComponent(m?.[1] ?? ''))
    if (a !== undefined && m?.[2] === '/dry-run') {
      return Promise.resolve(
        json({
          problems: [],
          conditions: [{ at: 'conditions.0', holds: false, why: 'the sun is up' }],
          verdict: { fires: false, reason: 'a condition does not hold', warnings: [] },
        }),
      )
    }
    if (a !== undefined && m?.[2] === '/runs') {
      return Promise.resolve(
        json({
          runs: [
            {
              at: '2026-11-03T12:00:00.000Z',
              trigger: 'event',
              topic: 'zorbulon.rang',
              outcome: 'failed',
              actions: [{ name: 'zorbulon.glow', outcome: 'refused', ms: 3 }],
            },
            {
              at: '2026-11-02T12:00:00.000Z',
              trigger: 'event',
              topic: null,
              outcome: 'done',
              actions: [],
            },
          ],
        }),
      )
    }
    if (a !== undefined && m?.[2] === undefined && method === 'PATCH' && opts.refuse === true) {
      return Promise.resolve(
        json({ error: 'invalid_automation', problems: ['params.level: too big'] }, 400),
      )
    }
    if (a !== undefined && m?.[2] === undefined && method === 'PATCH') {
      const patch = body as { on?: boolean; params?: Record<string, unknown> }
      if (patch.on !== undefined) a.on = patch.on
      a.params = { ...a.params, ...patch.params }
      a.values = { ...a.values, ...patch.params }
      return Promise.resolve(json(a))
    }
    // The owner's OK (ADR-0082): the switch gives it and takes it away.
    if (a !== undefined && m?.[2] === '/ok' && method === 'POST') {
      a.ok = (body as { ok: boolean }).ok ? 'held' : 'none'
      return Promise.resolve(json(a))
    }
    if (a !== undefined && m?.[2] === undefined && method === 'DELETE') {
      list.splice(list.indexOf(a), 1)
      return Promise.resolve(json({ deleted: true }))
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

function show(automations: AutomationView[], opts: { refuse?: boolean; proposal?: boolean } = {}) {
  const core = fakeCore(automations, opts)
  render(
    <CoreProvider client={core.client}>
      <AutomationsPage />
    </CoreProvider>,
  )
  return core
}

const open = async (title: string) => {
  fireEvent.click(await screen.findByRole('button', { name: title }))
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

  it("lists the owner's alerts on Alerts only, with one line pointing there (#1440)", async () => {
    show([
      auto({ n: 2, id: 'core.mine', owner: 'core', source: 'owner', title: 'My zorb' }),
      auto({
        n: 3,
        id: 'core.ping',
        owner: 'core',
        source: 'owner',
        title: 'Ping me at dusk',
        spec: {
          trigger: { sun: 'sunset' },
          conditions: [],
          actions: [{ alert: { text: 'An invented line.' } }],
          params: {},
        },
      }),
    ])
    const yours = await screen.findByRole('region', { name: 'Yours' })
    expect(within(yours).getByText('My zorb')).toBeTruthy()
    expect(screen.queryByText('Ping me at dusk')).toBeNull()
    const line = screen.getByText(/^Your alert is on the/)
    expect(within(line).getByRole('link', { name: 'Alerts' }).getAttribute('href')).toBe('#/alerts')
  })

  it('keeps the hub screen in its links to Settings (UG-2)', async () => {
    location.hash = '#/automations?scene=1'
    try {
      // Switched on before the location went: not waiting, so the page warns.
      show([
        auto({
          id: 'zorbulon.dusk',
          title: 'Zorbulon dusk',
          on: true,
          available: false,
          reason: 'Needs a location for sunset. Set it in Settings.',
          spec: { trigger: { sun: 'sunset' }, conditions: [], params: {} },
        }),
      ])
      await screen.findByText(/A sun automation needs a location/)
      const links = screen.getAllByRole('link', { name: 'Settings' })
      expect(links.map((a) => a.getAttribute('href'))).toEqual(
        links.map(() => '#/settings?scene=1'),
      )
    } finally {
      location.hash = ''
    }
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
    // Off and waiting on a value, it sits in one closed fold under the rest, with no warning chip,
    // its portal named (#1441).
    const fold = dusk.closest('details')
    expect(fold?.open).toBe(false)
    expect(fold?.querySelector('summary')?.textContent).toBe('1 more can be set up')
    expect(fold === null ? null : within(fold).getByText('Example Portal')).toBeTruthy()
    expect(screen.queryByText('Unavailable')).toBeNull()
    expect(
      within(screen.getByRole('region', { name: 'Home' })).queryByText('Zorbulon dusk'),
    ).toBeNull()
    expect(screen.getAllByRole('link', { name: 'Settings' }).length).toBeGreaterThan(0)
    // Waiting in the fold, it is no warning: a fresh home's page has none (#1498).
    expect(screen.queryByText(/A sun automation needs a location/)).toBeNull()
    fireEvent.click(dusk)
    fireEvent.click(screen.getByRole('switch', { name: 'Zorbulon glow' }))
    await waitFor(() => {
      expect(core.sent('PATCH')).toEqual([
        { method: 'PATCH', path: '/v1/automations/zorbulon.glow', body: { on: true } },
      ])
    })
  })

  it('gives and takes the OK with "Runs without asking", and says when it lapsed (#1353)', async () => {
    const core = show([
      auto({ asks: ['zorbulon.glow'], ok: 'lapsed' }),
      auto({ n: 2, id: 'zorbulon.quiet', title: 'Zorbulon quiet' }),
    ])
    await open('Zorbulon glow')
    // Lapsed: its spec or a value changed since, so it is off and says it asks again.
    expect(screen.getByText(LAPSED_LINE)).toBeTruthy()
    const toggle = screen.getByRole('switch', { name: 'Runs without asking' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(core.sent('POST')).toContainEqual({
        method: 'POST',
        path: '/v1/automations/zorbulon.glow/ok',
        body: { ok: true },
      })
    })
    await waitFor(() => {
      expect(
        screen.getByRole('switch', { name: 'Runs without asking' }).getAttribute('aria-checked'),
      ).toBe('true')
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Runs without asking' }))
    await waitFor(() => {
      expect(core.sent('POST').at(-1)).toMatchObject({ body: { ok: false } })
    })
    // One whose calls never ask has no such switch.
    await open('Zorbulon glow')
    await open('Zorbulon quiet')
    expect(screen.queryByRole('switch', { name: 'Runs without asking' })).toBeNull()
  })

  it('fills a choice param from its `from` action and saves the pick', async () => {
    const core = show([
      auto({
        spec: {
          trigger: { event: 'zorbulon.rang' },
          conditions: [],
          params: { room: { type: 'choice', label: 'Room', from: 'zorbulon.rooms' } },
        },
        choicesFrom: { room: 'zorbulon.rooms' },
      }),
    ])
    await open('Zorbulon glow')
    const room = await screen.findByRole('combobox', { name: 'Room' })
    await screen.findByRole('option', { name: 'Cellar' })
    expect(core.sent('POST')).toContainEqual({
      method: 'POST',
      path: '/v1/actions/zorbulon.rooms',
      body: {},
    })
    fireEvent.change(room, { target: { value: 'r2' } })
    await waitFor(() => {
      expect(core.sent('PATCH').map((c) => c.body)).toEqual([{ params: { room: 'r2' } }])
    })
    expect(await screen.findByText('Saved')).toBeTruthy()
  })

  it("offers the switched-on nudges for a nudge action and saves the owner's pick", async () => {
    // The spec goes back whole: a param's default and the other actions stay as they were.
    const params = { when: { type: 'time', label: 'When', default: '07:00' } } as const
    const alert = { alert: { text: 'Zorb.' } }
    const core = show([
      auto({
        ...{ n: 2, id: 'core.zorb', owner: 'core', source: 'owner', title: 'My zorb' },
        spec: {
          trigger: { event: 'zorbulon.rang' },
          conditions: [],
          actions: [alert, { nudge: { name: 'zorbulon.water' } }],
          params,
        },
      }),
    ])
    await open('My zorb')
    const pick = await screen.findByRole('combobox', { name: 'Starts the nudge' })
    await screen.findByRole('option', { name: 'Stand' })
    expect(screen.queryByRole('option', { name: /Nap/ })).toBeNull()
    fireEvent.change(pick, { target: { value: 'zorbulon.stand' } })
    await waitFor(() => {
      expect(core.sent('PATCH').map((c) => c.body)).toEqual([
        {
          spec: {
            trigger: { event: 'zorbulon.rang' },
            conditions: [],
            actions: [alert, { nudge: { name: 'zorbulon.stand' } }],
            params,
          },
        },
      ])
    })
  })

  it('shows the dry run after the click, and the run log only on demand', async () => {
    const core = show([auto({})])
    await open('Zorbulon glow')
    fireEvent.click(screen.getByRole('button', { name: /Dry run/ }))
    const dry = await screen.findByLabelText('Dry run result')
    expect(within(dry).getByText(/would not run now: a condition does not hold/)).toBeTruthy()
    expect(within(dry).getByText(/Condition 1: the sun is up/)).toBeTruthy()
    expect(core.calls.some((c) => c.path.includes('/runs'))).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Run history' }))
    const runs = await screen.findByRole('list', { name: 'Run history' })
    const rows = within(runs).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    expect(rows[0]?.textContent).toMatch(/Failed.*zorbulon\.glow refused/)
    expect(rows[1]?.textContent).toMatch(/Success/)
    expect(core.calls.some((c) => c.path === '/v1/automations/zorbulon.glow/runs?limit=20')).toBe(
      true,
    )
  })

  it("asks once before deleting the owner's own, then calls DELETE", async () => {
    const core = show([auto({ id: 'core.mine', owner: 'core', source: 'owner', title: 'My zorb' })])
    await open('My zorb')
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(core.sent('DELETE')).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }))
    await waitFor(() => {
      expect(core.sent('DELETE').map((c) => c.path)).toEqual(['/v1/automations/core.mine'])
    })
    expect(
      await screen.findByText('No automations yet. Ask the assistant: when this happens, do that.'),
    ).toBeTruthy()
    // The empty line is the one place that says to ask.
    expect(screen.queryByText(/^To add one, ask/)).toBeNull()
    expect(screen.queryByText(/contraption/i)).toBeNull()
  })

  it("offers no Delete for a portal's default", async () => {
    show([auto({})])
    await open('Zorbulon glow')
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
  })

  it('puts a refused number back to the saved value and says it was not saved', async () => {
    show(
      [
        auto({
          spec: {
            trigger: { event: 'zorbulon.rang' },
            conditions: [],
            params: {
              level: { type: 'number', label: 'Level', min: 0, max: 10 },
              at: { type: 'time', label: 'Start at' },
            },
          },
          values: { level: 4, at: '07:30' },
        }),
      ],
      { refuse: true },
    )
    await open('Zorbulon glow')
    // A time typed but not yet saved: the refusal of the level leaves it as it is.
    fireEvent.change(await screen.findByLabelText('Start at'), { target: { value: '08:15' } })
    const box = await screen.findByLabelText('Level value')
    fireEvent.change(box, { target: { value: '9' } })
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(await screen.findByText(/Not saved/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Level value').value).toBe('4')
    })
    expect(screen.getByLabelText<HTMLInputElement>('Start at').value).toBe('08:15')
  })

  it('puts a cleared time back to the saved one and sends nothing', async () => {
    const core = show([
      auto({
        spec: {
          trigger: { event: 'zorbulon.rang' },
          conditions: [],
          params: { at: { type: 'time', label: 'Start at' } },
        },
        values: { at: '07:30' },
      }),
    ])
    await open('Zorbulon glow')
    const time = await screen.findByLabelText<HTMLInputElement>('Start at')
    fireEvent.change(time, { target: { value: '' } })
    fireEvent.blur(time)
    expect(time.value).toBe('07:30')
    expect(core.sent('PATCH')).toEqual([])
  })

  it('lists an automation approved in the inbox under Yours at once', async () => {
    show([auto({})], { proposal: true })
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    expect(await screen.findByText('“Glow at dusk” approved.')).toBeTruthy()
    const yours = await screen.findByRole('region', { name: 'Yours' })
    expect(within(yours).getByText('Glow at dusk')).toBeTruthy()
  })

  it('leaves out the location line when no sun automation exists', async () => {
    show([auto({})])
    await screen.findByText('Zorbulon glow')
    expect(screen.queryByText(/needs a location/)).toBeNull()
  })
})
