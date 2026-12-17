// @vitest-environment jsdom
// A portal's page (#616): the head, the five sections in order with only this portal's items, the
// PATCH bodies the sections send, one failing list kept to its section, and the list beside it.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { KEEP_LINE } from './PortalSections.tsx'
import { PortalPage } from './PortalPage.tsx'

const portal = (id: string, name: string) => ({
  id,
  name,
  description: `${name}, an invented portal.`,
  devOnly: false,
  widget: true,
  glyph: 'lamp',
  on: true,
  running: true,
})

const master = (id: string, name: string) => ({
  id,
  name,
  wants: [{ field: 'goal', describe: `${name} goal`, value: 3, kind: 'number' }],
  may: [{ action: `${id}.poke`, may: 'ask', mutates: true }],
  nudges: [{ name: `${id}.checkin`, title: `${name} check-in`, on: false, share: null }],
  memory: false,
  catalog: [],
})

const nudge = (name: string, title: string, portal: string) => ({
  name,
  title,
  description: 'A synthetic nudge.',
  portal,
  on: false,
  share: null,
  lock: { on: false, room: null },
  lockStep: false,
  voiceStep: false,
  saying: null,
  startsAtGoal: true,
  next: null,
  nextStart: null,
})

const automation = (id: string, owner: string, title: string) => ({
  n: 1,
  id,
  owner,
  source: 'default',
  title,
  description: '',
  spec: { trigger: { event: `${owner}.rang` }, conditions: [], params: {} },
  params: {},
  values: {},
  on: false,
  gone: false,
  running: false,
  skips: { condition: 0, cooldown: 0, hourly: 0, global: 0, running: 0 },
  lastSkipAt: null,
  lastSkipReason: null,
  warnings: [],
  summary: 'When it rings: an invented action',
  available: true,
  reason: null,
  lastRun: null,
  choicesFrom: {},
})

function fakeCore(failing: string | null = null, kept?: string[]) {
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const routes: Record<string, unknown> = {
    '/v1/plugins/switches': {
      plugins: [
        { ...portal('zorb-lamp', 'Example Lamp'), experimental: 'It uses an invented API.' },
        portal('zorb-jar', 'Example Jar'),
        { ...portal('zorb-off', 'Example Off'), on: false, running: false },
        { ...portal('zorb-soon', 'Example Soon'), on: true, running: false },
      ],
      restarting: false,
    },
    '/v1/layout': {
      widgets: [{ widget: 'zorb-lamp', cluster: 'home' }],
      monitors: null,
      defaultClusters: { 'zorb-jar': 'mind' },
      // #700: the scene with its kept bodies, when a test keeps some.
      ...(kept === undefined ? {} : { scene: keptScene(kept) }),
    },
    '/v1/portals/status': {
      portals: [
        {
          id: 'zorb-lamp',
          name: 'Example Lamp',
          status: { state: 'needs-setup', step: 'Pair the lamp.' },
        },
        { id: 'zorb-jar', name: 'Example Jar', status: { state: 'ready' } },
      ],
    },
    '/v1/masters': {
      masters: [master('zorb-lamp', 'Example Lamp'), master('zorb-jar', 'Example Jar')],
    },
    '/v1/automations': {
      automations: [
        automation('a1', 'zorb-lamp', 'Lamp at dusk'),
        automation('a2', 'zorb-jar', 'Jar at noon'),
      ],
    },
    '/v1/nudges': {
      nudges: [
        nudge('zorb-lamp.dusk', 'Lamp at dusk nudge', 'zorb-lamp'),
        nudge('zorb-jar.noon', 'Jar at noon nudge', 'zorb-jar'),
      ],
      settings: {
        daily: 5,
        perPortal: 2,
        snoozeMinutes: 30,
        cueOn: false,
        cueAction: 'zorb-lamp.cue',
        cueRoom: null,
        lockAction: 'zorb-lamp.lock',
        unlockAction: 'zorb-lamp.unlock',
        unlockAllAction: 'zorb-lamp.unlockAll',
        sayAction: 'zorb-jar.say',
        fadeMinutes: 10,
        colour: '#ff0000',
      },
    },
    '/v1/portals/zorb-lamp/glance': {
      portal: 'zorb-lamp',
      glance: [{ id: 'now', label: 'Lamp now', shape: 'line' }],
    },
  }
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body })
    if (path === failing) return Promise.resolve(json({ error: 'boom', message: 'It broke.' }, 409))
    if (method === 'PATCH' && (body as { wants?: { goal?: unknown } }).wants?.goal === 99) {
      // Core refuses a want out of its range (synthetic).
      return Promise.resolve(json({ error: 'invalid_input', message: 'goal: too big' }, 400))
    }
    if (method === 'PATCH' && path.startsWith('/v1/masters/')) {
      onMasters?.()
      return Promise.resolve(json(master('zorb-lamp', 'Example Lamp')))
    }
    if (method === 'PATCH' && path === '/v1/layout/zorb-lamp/kept' && kept !== undefined) {
      const on = (body as { kept: boolean }).kept
      const ids = on ? [...kept, 'zorb-lamp'] : kept.filter((k) => k !== 'zorb-lamp')
      kept.splice(0, kept.length, ...ids)
      routes['/v1/layout'] = { ...(routes['/v1/layout'] as object), scene: keptScene(kept) }
      return Promise.resolve(json({ kept: { ids } }))
    }
    if (method === 'PATCH' && path.startsWith('/v1/layout/zorb-lamp/')) {
      const compact = { default: 'off', widgets: {} }
      return Promise.resolve(json(path.endsWith('/cluster') ? { cluster: 'body' } : { compact }))
    }
    if (method === 'GET' && path in routes) return Promise.resolve(json(routes[path]))
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  let onMasters: (() => void) | undefined
  return {
    client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }),
    calls,
    /** What a PATCH /v1/masters/<id> changes in core besides the master. */
    afterMasters: (run: () => void) => {
      onMasters = run
    },
    /** The lamp's goal as core now holds it, as when Telegram or `cli masters set` changed it. */
    setGoal: (value: number) => {
      const lamp = master('zorb-lamp', 'Example Lamp')
      routes['/v1/masters'] = {
        masters: [
          { ...lamp, wants: lamp.wants.map((w) => ({ ...w, value })) },
          master('zorb-jar', 'Example Jar'),
        ],
      }
    },
    setNudgeNext: (name: string, next: { day: string; time: string }) => {
      const view = routes['/v1/nudges'] as { nudges: { name: string; next: unknown }[] }
      routes['/v1/nudges'] = {
        ...view,
        nudges: view.nudges.map((n) => (n.name === name ? { ...n, next } : n)),
      }
    },
  }
}

/** A scene with these portals kept open (#700); synthetic ids only. */
const keptScene = (ids: string[]) => ({
  gate: { monitor: 'primary' },
  belt: { order: [] },
  slots: { count: 0, views: [] },
  kept: { ids: [...ids] },
})

function show(id = 'zorb-lamp', failing: string | null = null, kept?: string[]) {
  const core = fakeCore(failing, kept)
  const queryClient = createQueryClient()
  render(
    <CoreProvider client={core.client} queryClient={queryClient}>
      <PortalPage id={id} />
    </CoreProvider>,
  )
  return { ...core, queryClient }
}

const SECTION_TITLES = [
  'Goals and times',
  'Nudges',
  'Automations',
  'What Silas may do',
  'On the desktop',
]

afterEach(() => {
  cleanup()
  location.hash = ''
})

describe('a portal’s page', () => {
  it('has the portal’s head, its setup band, and the five sections in order', async () => {
    show()
    expect(await screen.findByRole('heading', { level: 1, name: 'Example Lamp' })).toBeTruthy()
    expect(screen.getByText('Example Lamp, an invented portal.')).toBeTruthy()
    expect(await screen.findByRole('group', { name: 'Set up' })).toBeTruthy()
    expect(screen.getByText('Pair the lamp.')).toBeTruthy()
    expect(screen.getByText('Experimental: It uses an invented API.')).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Example Lamp portal' })).toBeTruthy()
    const article = screen.getByRole('article')
    const titles = within(article)
      .getAllByRole('heading', { level: 2 })
      .map((h) => h.textContent)
    expect(titles).toEqual(SECTION_TITLES)
  })

  it('shows only this portal’s wants, check-ins, automations and actions, and no slot views (ADR-0040)', async () => {
    show()
    await screen.findByRole('heading', { level: 1, name: 'Example Lamp' })
    const region = (name: string) => within(screen.getByRole('region', { name }))
    expect(await region('Goals and times').findByLabelText('Example Lamp goal')).toBeTruthy()
    expect(region('Goals and times').queryByLabelText('Example Jar goal')).toBeNull()
    expect(
      await region('Nudges').findByRole('switch', { name: 'Example Lamp check-in' }),
    ).toBeTruthy()
    expect(region('Nudges').queryByText('Example Jar check-in')).toBeNull()
    expect(region('Nudges').getByRole('group', { name: 'Lamp at dusk nudge' })).toBeTruthy()
    expect(region('Nudges').queryByRole('group', { name: 'Jar at noon nudge' })).toBeNull()
    expect(await region('Automations').findByText('Lamp at dusk')).toBeTruthy()
    expect(region('Automations').queryByText('Jar at noon')).toBeNull()
    expect(region('What Silas may do').getByTitle('zorb-lamp.poke').textContent).toBe('Poke')
    expect(region('What Silas may do').queryByTitle('zorb-jar.poke')).toBeNull()
    // The table on the Desktop page is the one place a glance is chosen.
    expect(screen.queryByRole('region', { name: 'Slot views' })).toBeNull()
  })

  it('saves goals, check-ins and what Silas may do with today’s PATCH /v1/masters bodies', async () => {
    const core = show()
    const goal = await screen.findByLabelText('Example Lamp goal')
    fireEvent.change(goal, { target: { value: '5' } })
    fireEvent.blur(goal)
    const may = within(screen.getByRole('region', { name: 'What Silas may do' }))
    fireEvent.change(may.getByRole('combobox'), { target: { value: 'never' } })
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH')).toHaveLength(2)
    })
    fireEvent.click(await screen.findByRole('switch', { name: 'Example Lamp check-in' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH')).toHaveLength(3)
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Remember things about Example Lamp' }))
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/v1/masters/zorb-lamp', body: { wants: { goal: 5 } } },
        {
          method: 'PATCH',
          path: '/v1/masters/zorb-lamp',
          body: { may: { 'zorb-lamp.poke': 'never' } },
        },
        {
          method: 'PATCH',
          path: '/v1/masters/zorb-lamp',
          body: { nudges: { 'zorb-lamp.checkin': { on: true } } },
        },
        { method: 'PATCH', path: '/v1/masters/zorb-lamp', body: { memory: true } },
      ])
    })
  })

  it('reads the nudges again after a goal is saved, so a nudge says its new start time', async () => {
    const core = show()
    const nudges = within(await screen.findByRole('region', { name: 'Nudges' }))
    expect(await nudges.findByText(/^No time set/)).toBeTruthy()
    // Core starts the nudge at the want's time: once the goal is saved, /v1/nudges says so.
    core.afterMasters(() => {
      core.setNudgeNext('zorb-lamp.dusk', { day: '2030-01-02', time: '08:30' })
    })
    const goal = await screen.findByLabelText('Example Lamp goal')
    fireEvent.change(goal, { target: { value: '5' } })
    fireEvent.blur(goal)
    expect(await nudges.findByText(/^Starts at 08:30/)).toBeTruthy()
  })

  it('shows the saved goal again after a refusal, and never sends a number the browser can’t read', async () => {
    const core = show()
    const goal = await screen.findByLabelText<HTMLInputElement>('Example Lamp goal')
    fireEvent.change(goal, { target: { value: '99' } })
    fireEvent.blur(goal)
    expect(await screen.findByText('Not saved: goal: too big')).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Example Lamp goal').value).toBe('3')
    })
    // A lone "-": the browser's value is empty and its validity says the input is bad.
    const again = screen.getByLabelText<HTMLInputElement>('Example Lamp goal')
    await waitFor(() => {
      expect(again.disabled).toBe(false)
    })
    Object.defineProperty(again, 'validity', { value: { badInput: true }, configurable: true })
    fireEvent.change(again, { target: { value: '' } })
    fireEvent.blur(again)
    expect(again.value).toBe('3')
    expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { wants: { goal: 99 } },
    ])
  })

  it('shows a goal changed elsewhere and never saves the old one back', async () => {
    const core = show()
    core.afterMasters(() => {
      core.setGoal(5)
    })
    const goal = await screen.findByLabelText<HTMLInputElement>('Example Lamp goal')
    fireEvent.change(goal, { target: { value: '5' } })
    fireEvent.blur(goal)
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Example Lamp goal').disabled).toBe(false)
    })
    // Telegram moves the goal to 7; the hub reads the masters again.
    core.setGoal(7)
    await core.queryClient.invalidateQueries()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Example Lamp goal').value).toBe('7')
    })
    fireEvent.blur(screen.getByLabelText('Example Lamp goal'))
    expect(core.calls.filter((c) => c.method === 'PATCH').map((c) => c.body)).toEqual([
      { wants: { goal: 5 } },
    ])
  })

  it('keeps the cluster and "Keep open on the desktop", with no belt or compact choice (ADR-0039)', async () => {
    // The scene as a core from before ADR-0039 answers it: a belt, and compact at the top.
    const core = show('zorb-lamp', null, [])
    const region = await screen.findByRole('region', { name: 'On the desktop' })
    const desk = within(region)
    expect(await desk.findByRole('switch', { name: 'Keep open on the desktop' })).toBeTruthy()
    expect(desk.queryByRole('switch', { name: 'On the belt' })).toBeNull()
    expect(desk.queryByRole('group', { name: /^Compact/ })).toBeNull()
    expect(region.textContent).not.toMatch(/belt|compact|tidy/i)
    // Only the cluster and the switch: no other control in the section.
    expect(desk.getAllByRole('combobox')).toHaveLength(1)
    expect(desk.getAllByRole('switch')).toHaveLength(1)
    expect(desk.queryAllByRole('button')).toEqual([])
    fireEvent.change(desk.getByRole('combobox'), { target: { value: 'mind' } })
    await waitFor(() => {
      expect(core.calls.filter((c) => c.method === 'PATCH')).toEqual([
        { method: 'PATCH', path: '/v1/layout/zorb-lamp/cluster', body: { cluster: 'mind' } },
      ])
    })
  })

  it('keeps the body open on the desktop and lets it go, one id at a time (#700)', async () => {
    const core = show('zorb-lamp', null, ['zorb-jar'])
    const desk = within(await screen.findByRole('region', { name: 'On the desktop' }))
    const keep = await desk.findByRole('switch', { name: 'Keep open on the desktop' })
    expect(desk.getByText(KEEP_LINE)).toBeTruthy()
    expect(keep.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(keep)
    await waitFor(() => {
      expect(keep.getAttribute('aria-checked')).toBe('true')
    })
    fireEvent.click(keep)
    await waitFor(() => {
      expect(keep.getAttribute('aria-checked')).toBe('false')
    })
    expect(core.calls.filter((c) => c.path.endsWith('/kept'))).toEqual([
      { method: 'PATCH', path: '/v1/layout/zorb-lamp/kept', body: { kept: true } },
      { method: 'PATCH', path: '/v1/layout/zorb-lamp/kept', body: { kept: false } },
    ])
  })

  it('says when six are already kept, and keeps the switch from a seventh (#700, ADR-0040)', async () => {
    show('zorb-lamp', null, ['zorb-a', 'zorb-b', 'zorb-c', 'zorb-d', 'zorb-e', 'zorb-f'])
    const desk = within(await screen.findByRole('region', { name: 'On the desktop' }))
    const keep = await desk.findByRole('switch', { name: 'Keep open on the desktop' })
    expect(desk.getByText(/Six are already kept open/)).toBeTruthy()
    expect((keep as HTMLButtonElement).disabled).toBe(true)
  })

  it('keeps a failing list to its own section while the others render', async () => {
    show('zorb-lamp', '/v1/automations')
    const autos = within(await screen.findByRole('region', { name: 'Automations' }))
    expect(await autos.findByText(/It broke/)).toBeTruthy()
    expect(await screen.findByLabelText('Example Lamp goal')).toBeTruthy()
    expect(
      within(screen.getByRole('region', { name: 'What Silas may do' })).getByTitle(
        'zorb-lamp.poke',
      ),
    ).toBeTruthy()
  })

  it('lists every portal beside it, by cluster, and marks the current one', async () => {
    show('zorb-jar')
    const list = within(await screen.findByRole('navigation', { name: 'All portals' }))
    const lamp = await list.findByRole('link', { name: /^Example Lamp/ })
    expect(lamp.getAttribute('href')).toBe('#/portals/zorb-lamp')
    expect(lamp.getAttribute('aria-current')).toBeNull()
    const jar = list.getByRole('link', { name: /^Example Jar/ })
    expect(jar.getAttribute('aria-current')).toBe('page')
    expect(list.getByRole('link', { name: /All portals/ }).getAttribute('href')).toBe('#/portals')
    expect(
      within(list.getByRole('region', { name: 'Home' })).getByText('Example Lamp'),
    ).toBeTruthy()
    expect(
      within(list.getByRole('region', { name: 'Mind & tools' })).getByText('Example Jar'),
    ).toBeTruthy()
  })

  it('says plainly what an off portal has while it is off', async () => {
    show('zorb-off')
    expect(await screen.findByRole('heading', { level: 1, name: 'Example Off' })).toBeTruthy()
    expect(
      await screen.findByText('Example Off is off: switch it on to set its goals.'),
    ).toBeTruthy()
    expect(screen.getByText('Example Off is off: switch it on to set its nudges.')).toBeTruthy()
    expect(
      screen.getByRole('switch', { name: 'Example Off portal' }).getAttribute('aria-checked'),
    ).toBe('false')
  })

  it('says a portal switched on is on after the restart, not off', async () => {
    show('zorb-soon')
    expect(
      await screen.findByText('Example Soon is on after the restart: its goals can be set then.'),
    ).toBeTruthy()
    expect(screen.queryByText(/Example Soon is off/)).toBeNull()
  })

  it('keeps the check-ins from /v1/masters when /v1/nudges fails', async () => {
    show('zorb-lamp', '/v1/nudges')
    const nudges = within(await screen.findByRole('region', { name: 'Nudges' }))
    expect(await nudges.findByText(/It broke/)).toBeTruthy()
    expect(await nudges.findByRole('switch', { name: 'Example Lamp check-in' })).toBeTruthy()
  })

  it('lands an unknown id on the Portals page', async () => {
    location.hash = '#/portals/nope?scene=1'
    show('nope')
    expect(await screen.findByRole('heading', { level: 1, name: 'Portals' })).toBeTruthy()
    expect(location.hash).toBe('#/portals?scene=1')
  })
})
