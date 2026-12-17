// @vitest-environment jsdom
// The hub's Nudges card (#490) against an in-memory core: the rows save through
// PATCH /v1/masters/<id>, the settings through PATCH /v1/nudges/settings, Release every lock runs
// the settings' release-all action, and each row shows its last 14 days from GET
// /v1/nudges/stats (#146). Synthetic rooms, counts and an invented time only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { NudgeSettings, NudgeView } from './api.ts'
import hubStyles from './Hub.module.css'
import { NudgeRows, NudgesCard } from './NudgesCard.tsx'

const nudge = (name: string, title: string, portal: string): NudgeView => ({
  name,
  title,
  description: 'A synthetic nudge.',
  portal,
  on: false,
  share: null,
  lock: { on: false, room: null },
  lockStep: true,
  voiceStep: false,
  saying: null,
  startsAtGoal: true,
  next: null,
  nextStart: null,
})

const SETTINGS: NudgeSettings = {
  daily: 5,
  perPortal: 2,
  snoozeMinutes: 30,
  cueOn: false,
  cueAction: 'hue.cue',
  cueRoom: null,
  lockAction: 'hue.lock',
  unlockAction: 'hue.unlock',
  unlockAllAction: 'hue.unlockAll',
  sayAction: 'echo.say',
  fadeMinutes: 10,
  colour: '#ff0000',
}

/**
 * The routes the card uses, in memory; `lights` says whether the lights portal runs; `voice` adds
 * a nudge with a voice step (#495), with the say portal's switch and `echo.say`'s may; `more`
 * adds nudges of its own; `lightsState` is the lights portal's status, which an older core,
 * with no status to read, leaves out.
 */
function fakeCore(
  lights = true,
  voice?: { on: boolean; may: 'ask' | 'auto' },
  more: NudgeView[] = [],
  lightsState?: 'ready' | 'needs-setup',
) {
  const nudges = [
    nudge('weight.weighIn', 'Weigh-in', 'weight'),
    {
      ...nudge('gratitude.entry', 'Gratitude entry', 'gratitude'),
      next: { day: '2030-01-02', time: '07:30' },
    },
    ...(voice === undefined
      ? []
      : [{ ...nudge('zorbulon.water', 'Water', 'zorbulon'), lockStep: false, voiceStep: true }]),
    ...more,
  ]
  let settings = { ...SETTINGS }
  const calls: { method: string; path: string; body: unknown }[] = []
  let statsQuery = ''
  /** While set, a refusal waits until the test lets it go. */
  let hold: Promise<void> | null = null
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
    const url = new URL(input instanceof Request ? input.url : String(input))
    const path = url.pathname
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (method !== 'GET') calls.push({ method, path, body })
    if (path === '/v1/nudges') return Promise.resolve(json({ nudges, settings }))
    if (path === '/v1/nudges/stats') {
      statsQuery = url.search
      const outcomes = { acted: 9, snoozed: 1, dismissed: 0, ignored: 2, dodged: 1 }
      const held = { quiet: 1, budget: 0, off: 0, 'no-telegram': 0 }
      return Promise.resolve(json({ nudges: [{ name: 'weight.weighIn', outcomes, held }] }))
    }
    // Core refuses these two values (synthetic), for the refusal tests.
    if (path === '/v1/nudges/settings' && (body as { daily?: number }).daily === 40) {
      const message = 'Nudge setting "daily": too many'
      return Promise.resolve(json({ error: 'invalid_setting', message }, 400))
    }
    const shares = Object.values((body as { nudges?: object } | undefined)?.nudges ?? {})
    if (method === 'PATCH' && shares.some((n) => (n as { share?: number }).share === 0.9)) {
      const refused = json({ error: 'invalid_input', message: 'share: too big' }, 400)
      return hold === null ? Promise.resolve(refused) : hold.then(() => refused)
    }
    if (path === '/v1/nudges/settings') {
      settings = { ...settings, ...(body as object) }
      return Promise.resolve(json(settings))
    }
    if (path === '/v1/plugins/switches') {
      return Promise.resolve(
        json({
          plugins: [
            portal('hue', 'Lights', lights),
            portal('weight', 'Example Portal', true),
            portal('gratitude', 'Example Journal', true),
            ...(voice === undefined ? [] : [portal('echo', 'Echo', voice.on)]),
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
      const echo = {
        ...master,
        id: 'echo',
        name: 'Echo',
        may: [{ action: 'echo.say', may: voice?.may ?? 'ask', mutates: true }],
      }
      return Promise.resolve(json({ masters: voice === undefined ? [master] : [master, echo] }))
    }
    if (path === '/v1/portals/status' && lightsState !== undefined) {
      const status =
        lightsState === 'ready'
          ? { state: 'ready' }
          : { state: 'needs-setup', step: 'Store the bridge with `cli secrets set hue.bridge`.' }
      return Promise.resolve(json({ portals: [{ id: 'hue', name: 'Lights', status }] }))
    }
    if (path === '/v1/actions/hue.rooms') {
      return Promise.resolve(json({ output: { choices: [{ id: '1', label: 'Room A' }] } }))
    }
    if (path === '/v1/actions/echo.sayings') {
      const choices = [{ id: 'sy-aaaaaaaa', label: 'Saying A' }]
      return Promise.resolve(json({ output: { choices, wait: {} } }))
    }
    if (path === '/v1/actions/hue.unlockAll')
      return Promise.resolve(json({ output: { released: 2 } }))
    if (path.startsWith('/v1/masters/') && method === 'PATCH') {
      const id = path.slice('/v1/masters/'.length)
      // The saying a voice nudge's row saves comes back on the next GET /v1/nudges.
      const change = (body as { nudges?: Record<string, { saying?: string | null }> }).nudges
      for (const n of nudges) {
        const saying = change?.[n.name]?.saying
        if (saying !== undefined) n.saying = saying
      }
      return Promise.resolve(
        json({ id, name: id, wants: [], may: [], nudges: [], memory: false, catalog: [] }),
      )
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  const writes = (prefix: string) =>
    calls.filter((c) => c.path.startsWith(prefix)).map(({ path, body }) => ({ path, body }))
  /** Holds the next refusals until the returned function is called. */
  const holdRefusals = () => {
    let release: () => void = () => undefined
    hold = new Promise((resolve) => {
      release = resolve
    })
    return release
  }
  return { client, calls, writes, statsQuery: () => statsQuery, holdRefusals }
}

function show(lights = true, voice?: { on: boolean; may: 'ask' | 'auto' }) {
  const core = fakeCore(lights, voice)
  render(
    <CoreProvider client={core.client}>
      <NudgeRows />
      <NudgesCard />
    </CoreProvider>,
  )
  return core
}

afterEach(cleanup)

describe('the Nudges card', () => {
  it('picks a saying for a nudge with a voice step, and says "Voice off" with the one step that turns it on', async () => {
    const core = show(true, { on: true, may: 'ask' })
    const row = await screen.findByRole('group', { name: 'Water' })
    expect(within(row).getByText('Voice off: pick a saying.')).toBeTruthy()
    expect(within(row).queryByLabelText('Room')).toBeNull()
    // The rows without a voice step have no picker.
    const other = screen.getByRole('group', { name: 'Weigh-in' })
    expect(within(other).queryByLabelText('Saying')).toBeNull()
    await within(row).findByRole('option', { name: 'Saying A' })
    fireEvent.change(within(row).getByLabelText('Saying'), { target: { value: 'sy-aaaaaaaa' } })
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toEqual([
        {
          path: '/v1/masters/zorbulon',
          body: { nudges: { 'zorbulon.water': { saying: 'sy-aaaaaaaa' } } },
        },
      ])
    })
    // Chosen, but echo.say is Ask: the step is to make it Auto on its portal's page.
    expect(await within(row).findByText(/Voice off: make/)).toBeTruthy()
    expect(within(row).getByRole('link').getAttribute('href')).toBe('#/portals/echo')
    expect(within(row).getByText(/“Say”/)).toBeTruthy()
    cleanup()
    show(true, { on: false, may: 'auto' })
    const off = await screen.findByRole('group', { name: 'Water' })
    expect(
      await within(off).findByText('Voice off: switch the Echo portal on (the Portals page).'),
    ).toBeTruthy()
    expect(within(off).getByLabelText<HTMLSelectElement>('Saying').disabled).toBe(true)
  })

  it('says "Voice on" once a saying is chosen and echo.say is Auto', async () => {
    const core = show(true, { on: true, may: 'auto' })
    const row = await screen.findByRole('group', { name: 'Water' })
    await within(row).findByRole('option', { name: 'Saying A' })
    fireEvent.change(within(row).getByLabelText('Saying'), { target: { value: 'sy-aaaaaaaa' } })
    expect(await within(row).findByText('Voice on: the saying is said at its step.')).toBeTruthy()
    expect(core.writes('/v1/masters/')).toHaveLength(1)
  })

  it('shows each nudge’s last 14 days of tracked outcomes, counts only', async () => {
    const core = show()
    const row = await screen.findByRole('group', { name: 'Weigh-in' })
    const line = 'Last 14 days: 9 acted, 1 snoozed, 2 ignored, 1 dodged, 1 held'
    expect(await within(row).findByText(line)).toBeTruthy()
    const other = screen.getByRole('group', { name: 'Gratitude entry' })
    expect(within(other).getByText('Last 14 days: nothing tracked')).toBeTruthy()
    expect(core.statsQuery()).toBe('?days=14')
  })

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
    // The want's time is set on the portal's page; the row only says it.
    const other = screen.getByRole('group', { name: 'Gratitude entry' })
    expect(within(other).getByText(/Starts at 07:30/)).toBeTruthy()
    // The card shows the lock action's `may` and never sets it.
    expect(screen.getByText(/is Ask now/)).toBeTruthy()
    // The lock action's `may` is set on its portal's own page (#616).
    const page = screen.getByRole('link', { name: /^the .+ page$/ })
    expect(page.getAttribute('href')).toBe('#/portals/hue')
    // The hub's link look, never the browser's blue on the dark card.
    expect(page.className.split(/\s+/)).toContain(hubStyles.link)
  })

  it('saves the budget, share, snooze and the rest through PATCH /v1/nudges/settings, with no nudge-free hours', async () => {
    const core = show()
    expect(await screen.findByLabelText('Most nudges a day')).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Nudge-free hours' })).toBeNull()
    expect(screen.queryByLabelText('From')).toBeNull()
    // Each field waits while a save runs, so each change goes once the last one is in.
    const edit = async (label: string, value: string) => {
      const input = await screen.findByLabelText(label)
      await waitFor(() => {
        expect(input.hasAttribute('disabled')).toBe(false)
      })
      fireEvent.change(input, { target: { value } })
      fireEvent.blur(input)
    }
    await edit('Most nudges a day', '3')
    await edit('Most a day per portal', '1')
    await edit('Snooze minutes', '45')
    await edit('Fade minutes', '0')
    // The lock colour is a row of swatches, red (the default) pressed; a click saves it.
    const colours = within(screen.getByRole('group', { name: 'Lock colour' }))
    expect(colours.getByRole('button', { name: 'Red' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.querySelector('input[type="color"]')).toBeNull()
    const green = colours.getByRole('button', { name: 'Green' })
    await waitFor(() => {
      expect(green.hasAttribute('disabled')).toBe(false)
    })
    fireEvent.click(green)
    // The same value again sends nothing.
    await edit('Snooze minutes', '45')
    await waitFor(() => {
      expect(core.writes('/v1/nudges/settings')).toHaveLength(5)
    })
    fireEvent.change(screen.getByLabelText('Lock action'), { target: { value: 'zorb.lock' } })
    fireEvent.change(screen.getByLabelText('Unlock action'), { target: { value: 'zorb.unlock' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save actions' }))
    await waitFor(() => {
      expect(core.writes('/v1/nudges/settings').map((w) => w.body)).toEqual([
        { daily: 3 },
        { perPortal: 1 },
        { snoozeMinutes: 45 },
        { fadeMinutes: 0 },
        { colour: '#00ff40' },
        { lockAction: 'zorb.lock', unlockAction: 'zorb.unlock' },
      ])
    })
    expect(core.writes('/v1/masters/')).toEqual([])
  })

  it('starts over only the refused share: the next row’s keeps its text and focus', async () => {
    const core = show()
    const release = core.holdRefusals()
    const weigh = within(await screen.findByRole('group', { name: 'Weigh-in' }))
    fireEvent.change(weigh.getByLabelText('Budget share (%)'), { target: { value: '90' } })
    fireEvent.blur(weigh.getByLabelText('Budget share (%)'))
    // The owner moves on to the next row's share and types while core answers the first.
    const other = within(screen.getByRole('group', { name: 'Gratitude entry' }))
    const typing = other.getByLabelText<HTMLInputElement>('Budget share (%)')
    typing.focus()
    fireEvent.change(typing, { target: { value: '25' } })
    release()
    expect(await screen.findByText('Not saved: share: too big')).toBeTruthy()
    expect(other.getByLabelText('Budget share (%)')).toBe(typing)
    expect(typing.value).toBe('25')
    expect(document.activeElement).toBe(typing)
  })

  it('puts a refused setting and a refused share back to the saved values', async () => {
    show()
    const daily = await screen.findByLabelText<HTMLInputElement>('Most nudges a day')
    fireEvent.change(daily, { target: { value: '40' } })
    fireEvent.blur(daily)
    expect(await screen.findByText(/^Not saved: Nudge setting/)).toBeTruthy()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLInputElement>('Most nudges a day').value).toBe('5')
    })
    const row = within(await screen.findByRole('group', { name: 'Weigh-in' }))
    fireEvent.change(row.getByLabelText('Budget share (%)'), { target: { value: '90' } })
    fireEvent.blur(row.getByLabelText('Budget share (%)'))
    expect(await screen.findByText('Not saved: share: too big')).toBeTruthy()
    await waitFor(() => {
      expect(row.getByLabelText<HTMLInputElement>('Budget share (%)').value).toBe('')
    })
  })

  it('asks, then releases every lock through the settings’ action and shows the count', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Release every lock' }))
    expect(core.writes('/v1/actions/hue.unlockAll')).toEqual([])
    const ask = screen.getByRole('group', { name: 'Release every lock?' })
    fireEvent.click(within(ask).getByRole('button', { name: 'Yes, release them' }))
    expect((await screen.findByRole('status')).textContent).toBe('Released 2 locks.')
    expect(core.writes('/v1/actions/hue.unlockAll')).toEqual([
      { path: '/v1/actions/hue.unlockAll', body: {} },
    ])
  })

  it('points to Goals and times only for a nudge a goal’s time starts; another says what starts it (#1275)', async () => {
    const own = (name: string, title: string, description: string): NudgeView => ({
      ...nudge(name, title, 'zorbulon'),
      ...{ description, lockStep: false, startsAtGoal: false },
    })
    const core = fakeCore(true, undefined, [
      own('zorbulon.cue', 'Cue', 'A cue when a synthetic timer runs out.'),
      own('zorbulon.quiet', 'Quiet', ''),
    ])
    render(
      <CoreProvider client={core.client}>
        <NudgeRows />
      </CoreProvider>,
    )
    const goal = await screen.findByRole('group', { name: 'Weigh-in' })
    expect(
      within(goal).getByText('No time set: set it under Goals and times on its page.'),
    ).toBeTruthy()
    const cue = screen.getByRole('group', { name: 'Cue' })
    expect(within(cue).getByText('A cue when a synthetic timer runs out.')).toBeTruthy()
    expect(within(cue).queryByText(/Goals and times/)).toBeNull()
    const quiet = screen.getByRole('group', { name: 'Quiet' })
    expect(within(quiet).queryByText(/Goals and times|No time set/)).toBeNull()
  })

  it('reads the rooms only while a shown nudge has a lock step (#1275)', async () => {
    const core = fakeCore(true, undefined, [
      { ...nudge('zorbulon.cue', 'Cue', 'zorbulon'), lockStep: false, startsAtGoal: false },
    ])
    const roomsRead = () => core.calls.some((c) => c.path === '/v1/actions/hue.rooms')
    // The card shows no row, and this portal's one nudge has no lock step: the lights portal
    // runs, but no room is read.
    render(
      <CoreProvider client={core.client}>
        <NudgesCard />
        <NudgeRows portal="zorbulon" />
      </CoreProvider>,
    )
    const release = await screen.findByRole('button', { name: 'Release every lock' })
    await waitFor(() => {
      expect(release.hasAttribute('disabled')).toBe(false)
    })
    expect(await screen.findByText('Last 14 days: nothing tracked')).toBeTruthy()
    expect(roomsRead()).toBe(false)
    cleanup()
    // A portal's page whose nudge has a lock step reads them.
    render(
      <CoreProvider client={core.client}>
        <NudgeRows portal="weight" />
      </CoreProvider>,
    )
    await waitFor(() => {
      expect(roomsRead()).toBe(true)
    })
  })

  it('disables the locks, their rooms and the release while the lights portal is off', async () => {
    const core = show(false)
    expect(await screen.findByText(/Lights portal is off/)).toBeTruthy()
    const row = screen.getByRole('group', { name: 'Weigh-in' })
    expect(
      within(row).getByRole('switch', { name: 'Weigh-in lock' }).hasAttribute('disabled'),
    ).toBe(true)
    expect(within(row).getByLabelText('Room').hasAttribute('disabled')).toBe(true)
    expect(
      screen.getByRole('button', { name: 'Release every lock' }).hasAttribute('disabled'),
    ).toBe(true)
    // The rest works: the nudge's own switch saves.
    fireEvent.click(within(row).getByRole('switch', { name: 'Weigh-in nudge' }))
    await waitFor(() => {
      expect(core.writes('/v1/masters/')).toHaveLength(1)
    })
    expect(core.calls.some((c) => c.path === '/v1/actions/hue.rooms')).toBe(false)
  })

  it('asks no rooms while the lights need setup, and says so in one muted line (#1498)', async () => {
    const core = fakeCore(true, undefined, [], 'needs-setup')
    render(
      <CoreProvider client={core.client}>
        <NudgeRows portal="weight" />
      </CoreProvider>,
    )
    const row = await screen.findByRole('group', { name: 'Weigh-in' })
    const line = await within(row).findByText('Locks need Lights set up.')
    expect(line.className).toBe(hubStyles.muted)
    expect(within(row).queryByLabelText('Room')).toBeNull()
    expect(within(row).queryByRole('switch', { name: 'Weigh-in lock' })).toBeNull()
    expect(screen.queryByText(/Rooms can.t be read/)).toBeNull()
    // Every other read has come back by now.
    expect(await within(row).findByText(/^Last 14 days: 9 acted/)).toBeTruthy()
    expect(core.calls.some((c) => c.path === '/v1/actions/hue.rooms')).toBe(false)
    cleanup()
    // Set up, the lights' rooms are read and the lock comes back.
    const ready = fakeCore(true, undefined, [], 'ready')
    render(
      <CoreProvider client={ready.client}>
        <NudgeRows portal="weight" />
      </CoreProvider>,
    )
    const room = await screen.findByRole('option', { name: 'Room A' })
    expect(room).toBeTruthy()
    expect(screen.queryByText('Locks need Lights set up.')).toBeNull()
  })
})
