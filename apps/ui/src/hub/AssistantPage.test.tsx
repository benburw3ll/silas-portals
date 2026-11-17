// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { AssistantSettings, AssistantView } from './api.ts'
import { SilasPage } from './AssistantPage.tsx'

const SETTINGS: AssistantSettings = {
  name: 'Silas',
  voice: '',
  coach: { tone: 'gentle' },
  rules: [{ id: 'r1', text: 'Keep it short.', on: true, from: 'chat', added: '2026-11-01' }],
  tools: {},
  limits: { asksPerDay: 50, memoryTurns: 6 },
  model: {
    chat: 'claude-haiku-5-5',
    escalation: 'claude-sonnet-5-5',
    effort: 'low',
    maxTokens: 4096,
  },
  escalation: { on: true, words: ['why', 'compare'], longChars: 600, sticky: true },
  aboutMe: false,
}

/** Core's prompt for some settings, the way it lists rules and tools (synthetic). */
const systemFor = (s: AssistantSettings) =>
  [
    `You are ${s.name}, Sam's coach for focus, routines and habits. Your tone is ${s.coach.tone}.`,
    `- Lights: room lights: ${s.tools['lights.set'] === false ? '' : 'lights_set, '}lights_status`,
    '',
    "Sam's own rules:",
    ...s.rules.filter((r) => r.on).map((r) => `- ${r.text}`),
  ].join('\n')

const viewFor = (s: AssistantSettings): AssistantView => ({
  settings: s,
  updatedAt: '2026-11-03T12:00:00.000Z',
  coreRules: ["Sam won't name the portal."],
  groups: [
    {
      key: 'lights',
      name: 'Lights',
      about: 'room lights',
      experimental: 'It uses an unofficial API.',
      tools: [
        {
          action: 'lights.set',
          tool: 'lights_set',
          label: 'Turn lights on or off',
          description: 'Sets a room.',
          on: s.tools['lights.set'] !== false,
        },
        {
          action: 'lights.status',
          tool: 'lights_status',
          label: 'See the lights',
          description: 'Reads them.',
          on: true,
        },
      ],
    },
  ],
  system: systemFor(s),
  tools: [{ name: 'lights_set' }, { name: 'lights_status' }],
  userTurn: '[Tuesday, November 3, 2026 at 12:00 PM]\n<the message>',
})

/** core's routes the page uses, in memory. */
function fakeCore() {
  let settings = structuredClone(SETTINGS)
  const patches: unknown[] = []
  const asks: unknown[] = []
  const presses: unknown[] = []
  const alertPatches: unknown[] = []
  const masterPatches: unknown[] = []
  const master = {
    id: 'lights',
    name: 'Lights',
    experimental: 'It uses an unofficial API.',
    wants: [],
    may: [
      { action: 'lights.set', may: 'ask', mutates: true },
      { action: 'lights.status', may: 'auto', mutates: false },
    ],
    nudges: [],
    memory: false,
    catalog: [],
  }
  const alert = {
    name: 'lights.onTooLong',
    owner: 'lights',
    title: 'Lights on too long',
    description: 'A room has been on for hours.',
    on: true,
    defaultOn: true,
    options: { hours: 3 } as Record<string, number | boolean>,
    schema: { properties: { hours: { type: 'number', minimum: 0, maximum: 24 } } },
    mode: 'write',
    active: 0,
    quiet: 'hold',
  }
  const deliveryPatches: unknown[] = []
  let delivery: Record<string, unknown> = { quietHours: null, perHour: null, expiryMinutes: 30 }
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (url.pathname === '/v1/assistant' && method === 'GET')
      return Promise.resolve(json(viewFor(settings)))
    if (url.pathname === '/v1/assistant' && method === 'PATCH') {
      patches.push(body)
      const patch = body as AssistantSettings
      settings = {
        ...patch,
        // As core does: a new rule gets an id and today's date.
        rules: patch.rules.map((r, i) => ({
          ...r,
          id: r.id || `new${String(i)}`,
          added: r.added || '2026-11-03',
        })),
      }
      return Promise.resolve(json(viewFor(settings)))
    }
    if (url.pathname === '/v1/alerts' && method === 'GET') {
      return Promise.resolve(
        json({ telegram: { on: true, chatSet: true }, delivery, alerts: [alert] }),
      )
    }
    if (url.pathname === '/v1/alerts' && method === 'PATCH') {
      deliveryPatches.push(body)
      delivery = { ...delivery, ...(body as object) }
      return Promise.resolve(json(delivery))
    }
    if (url.pathname === '/v1/alerts/lights.onTooLong' && method === 'PATCH') {
      alertPatches.push(body)
      const patch = body as { on?: boolean; options?: Record<string, number>; quiet?: string }
      if (patch.on !== undefined) alert.on = patch.on
      if (patch.quiet !== undefined) alert.quiet = patch.quiet
      alert.options = { ...alert.options, ...patch.options }
      return Promise.resolve(json(alert))
    }
    if (url.pathname === '/v1/masters' && method === 'GET') {
      return Promise.resolve(json({ masters: [master] }))
    }
    if (url.pathname === '/v1/portals/status' && method === 'GET') {
      const step = 'Store the bridge with `cli secrets set lights.bridge`.'
      return Promise.resolve(
        json({
          portals: [{ id: 'lights', name: 'Lights', status: { state: 'needs-setup', step } }],
        }),
      )
    }
    if (url.pathname === '/v1/masters/lights' && method === 'PATCH') {
      masterPatches.push(body)
      const may = (body as { may: Record<string, string> }).may
      master.may = master.may.map((a) => ({ ...a, may: may[a.action] ?? a.may }))
      return Promise.resolve(json(master))
    }
    if (url.pathname === '/v1/daily' && method === 'GET') {
      const lines = [{ id: 'lights', name: 'Lights', line: 'Two rooms on.', class: null }]
      return Promise.resolve(
        json({
          today: '2026-11-03',
          days: [
            { day: '2026-11-03', live: true, builtAt: null, lines },
            { day: '2026-11-02', live: false, builtAt: null, lines: [] },
          ],
        }),
      )
    }
    if (url.pathname === '/v1/telegram/pair' && method === 'POST') {
      const expires = new Date(Date.now() + 5 * 60_000).toISOString()
      return Promise.resolve(json({ code: 'ZORBUL', expires }, 201))
    }
    if (url.pathname === '/v1/telegram') {
      return Promise.resolve(
        json({
          mode: 'off',
          chatSet: false,
          bot: { key: 'live', client: 'telegram' },
          state: 'off',
          reason: null,
          lastUpdateAt: null,
          lastErrorCode: null,
        }),
      )
    }
    if (url.pathname === '/v1/confirms/7/press') {
      presses.push(body)
      return Promise.resolve(json({ result: '✅ Rule 3 removed' }))
    }
    if (url.pathname === '/v1/actions/assistant.ask') {
      asks.push(body)
      if ((body as { text?: string }).text === 'Forget the haiku rule.') {
        return Promise.resolve(
          json({
            output: {
              text: 'Press Confirm to remove it.',
              tools: ['assistant_rules'],
              rounds: 2,
              usd: 0.001,
              stop: 'answered',
              model: null,
              reason: null,
              confirms: [
                {
                  id: 7,
                  kind: 'rule-change',
                  title: 'Remove rule 3',
                  change: 'remove it',
                  detail: 'Zorbulon answers in haiku.',
                  buttons: [],
                },
              ],
            },
          }),
        )
      }
      return Promise.resolve(
        json({
          output: {
            text: 'The kitchen is on.',
            tools: ['lights_status'],
            rounds: 2,
            usd: 0.0123,
            stop: 'answered',
            model: 'claude-sonnet-5-5',
            reason: 'explicit',
          },
        }),
      )
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, patches, asks, presses, alertPatches, deliveryPatches, masterPatches }
}

afterEach(() => {
  cleanup()
})

function show() {
  const core = fakeCore()
  render(
    <CoreProvider client={core.client}>
      <SilasPage />
    </CoreProvider>,
  )
  return core
}

const prompt = () => screen.getByLabelText('System prompt')

describe('the Silas page', () => {
  it('has the Assistant tab’s cards, and the inbox is on Automations now (#613)', async () => {
    show()
    await screen.findByRole('region', { name: 'Name, tone and voice' })
    for (const name of [
      'Your rules',
      'Always follows',
      'Limits and model',
      'Telegram',
      'Alerts',
      'Nudges',
      'Portal masters',
      'Days',
      'Exact prompt',
      'Try it',
    ]) {
      expect(screen.getByRole('region', { name })).toBeTruthy()
    }
    expect(screen.queryByRole('region', { name: 'Waiting for your yes' })).toBeNull()
  })
})

describe('the Assistant tab', () => {
  it('shows the last days in the Days card: today so far, and a day not built yet', async () => {
    show()
    const today = await screen.findByRole('group', { name: '2026-11-03' })
    expect(within(today).getByText('Two rooms on.')).toBeTruthy()
    expect(within(today).getByText('so far')).toBeTruthy()
    const before = screen.getByRole('group', { name: '2026-11-02' })
    expect(within(before).getByText('Not built.')).toBeTruthy()
    expect(screen.getByText('cli daily backfill')).toBeTruthy()
  })

  it('switches an alert and changes its options, saving each change at once', async () => {
    const core = show()
    const toggle = await screen.findByRole('switch', { name: 'Lights on too long' })
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(core.alertPatches).toEqual([{ on: false }])
    })
    const hours = await screen.findByLabelText('hours')
    fireEvent.change(hours, { target: { value: '1.5' } })
    fireEvent.keyDown(hours, { key: 'Enter' })
    await waitFor(() => {
      expect(core.alertPatches).toEqual([{ on: false }, { options: { hours: 1.5 } }])
    })
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
  })

  it('sets quiet hours, the hourly limit and what an alert does in quiet hours (#257)', async () => {
    const core = show()
    fireEvent.click(await screen.findByRole('switch', { name: 'Quiet hours' }))
    await waitFor(() => {
      expect(core.deliveryPatches).toEqual([{ quietHours: { start: '22:00', end: '07:00' } }])
    })
    const to = await screen.findByLabelText('To')
    fireEvent.change(to, { target: { value: '06:30' } })
    fireEvent.blur(to)
    const limit = screen.getByLabelText('Most alerts an hour')
    fireEvent.change(limit, { target: { value: '5' } })
    fireEvent.keyDown(limit, { key: 'Enter' })
    await waitFor(() => {
      expect(core.deliveryPatches.slice(1)).toEqual([
        { quietHours: { start: '22:00', end: '06:30' } },
        { perHour: 5 },
      ])
    })
    fireEvent.change(screen.getByLabelText('In quiet hours'), { target: { value: 'drop' } })
    await waitFor(() => {
      expect(core.alertPatches).toEqual([{ quiet: 'drop' }])
    })
  })

  it('shows the system prompt exactly as core sends it, and the message format', async () => {
    show()
    await waitFor(() => {
      expect(prompt().textContent).toBe(systemFor(SETTINGS))
    })
    expect(screen.getByLabelText('Message format').textContent).toBe(
      '[Tuesday, November 3, 2026 at 12:00 PM]\n<the message>',
    )
    expect(screen.getByText('taught in a chat')).toBeTruthy()
    expect(screen.getByText("Sam won't name the portal.")).toBeTruthy()
    expect(await screen.findByText('experimental: It uses an unofficial API.')).toBeTruthy()
    const bot = await screen.findByText('Core’s bot')
    expect(bot.nextElementSibling?.textContent).toBe('Off')
  })

  it('saves edited and new rules, and shows the prompt core sends back', async () => {
    const core = show()
    const first = await screen.findByLabelText('Rule 1')
    fireEvent.change(first, { target: { value: 'Keep it very short.' } })
    fireEvent.change(screen.getByLabelText('New rule'), { target: { value: 'Use bullets.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(
      screen.getByText('This is the saved version. Save to see your changes here.'),
    ).toBeTruthy()
    const bar = screen.getByRole('region', { name: 'Unsaved changes' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(prompt().textContent).toContain('- Use bullets.')
    })
    expect(core.patches).toEqual([
      {
        ...SETTINGS,
        rules: [
          { id: 'r1', text: 'Keep it very short.', on: true, from: 'chat', added: '2026-11-01' },
          // A new rule goes without an id or date; core gives it both.
          { text: 'Use bullets.', on: true, from: 'hub' },
        ],
      },
    ])
    expect(prompt().textContent).toContain('- Keep it very short.')
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).toBeNull()
  })

  it('sets a portal tool to Never in the masters card, saving at once', async () => {
    const core = show()
    const lights = await screen.findByRole('group', { name: 'Lights' })
    // Its state (#206): the step to take while it needs setup.
    expect(
      await within(lights).findByText(/Needs setup: Store the bridge with `cli secrets set/),
    ).toBeTruthy()
    const set = await within(lights).findByLabelText('lights.set')
    expect((set as HTMLSelectElement).value).toBe('ask')
    fireEvent.change(set, { target: { value: 'never' } })
    await waitFor(() => {
      expect(core.masterPatches).toEqual([{ may: { 'lights.set': 'never' } }])
    })
    expect(core.patches).toEqual([])
  })

  it('renames the assistant, picks its tone and gives it a voice on one line', async () => {
    const core = show()
    fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Ada' } })
    fireEvent.change(screen.getByLabelText('Tone'), { target: { value: 'direct' } })
    fireEvent.change(screen.getByLabelText(/^Voice/), { target: { value: 'Dry\n and brief.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(prompt().textContent).toContain("You are Ada, Sam's coach")
    })
    expect(prompt().textContent).toContain('Your tone is direct.')
    expect(core.patches).toEqual([
      expect.objectContaining({ name: 'Ada', voice: 'Dry and brief.', coach: { tone: 'direct' } }),
    ])
  })

  it('discards a draft back to the saved settings', async () => {
    show()
    const first = await screen.findByLabelText('Rule 1')
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }))
    expect(screen.getByRole('switch', { name: 'Rule 1 on' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    expect((first as HTMLInputElement).value).toBe('Keep it short.')
  })

  it('asks the assistant from “Try it”, and shows the answer, model, reason, tools and cost', async () => {
    const core = show()
    fireEvent.change(await screen.findByLabelText('Message to the assistant'), {
      target: { value: 'Kitchen?' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const answer = await screen.findByRole('region', { name: 'Answer' })
    expect(answer.textContent).toContain('The kitchen is on.')
    expect(answer.textContent).toContain('claude-sonnet-5-5 (you picked it)')
    expect(answer.textContent).toContain('Tools: lights_status · 2 rounds · $0.0123')
    fireEvent.change(screen.getByLabelText('Model for this message'), {
      target: { value: 'claude-sonnet-5-5' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await waitFor(() => {
      expect(core.asks).toEqual([
        { text: 'Kitchen?' },
        { text: 'Kitchen?', model: 'claude-sonnet-5-5' },
      ])
    })
  })

  it('shows a rule change the answer left, with Confirm and Cancel, and presses it (#290)', async () => {
    const core = show()
    fireEvent.change(await screen.findByLabelText('Message to the assistant'), {
      target: { value: 'Forget the haiku rule.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    const block = await screen.findByRole('region', { name: 'Remove rule 3' })
    expect(block.textContent).toContain('Change: remove it')
    expect(block.textContent).toContain('Zorbulon answers in haiku.')
    fireEvent.click(within(block).getByRole('button', { name: 'Confirm' }))
    await waitFor(() => {
      expect(block.textContent).toContain('✅ Rule 3 removed')
    })
    expect(core.presses).toEqual([{ button: 'confirm' }])
    expect(within(block).queryByRole('button', { name: 'Cancel' })).toBeNull()
  })

  it('makes a pairing code from the Telegram card while no chat is set (#297)', async () => {
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a chat' }))
    expect(await screen.findByText('ZORBUL')).toBeTruthy()
    expect(screen.getByText(/expires in 5 minutes/)).toBeTruthy()
  })
})
