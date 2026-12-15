// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AssistantSettings, AssistantView } from './api.ts'
import { SilasPage } from './AssistantPage.tsx'

const SETTINGS: AssistantSettings = {
  name: 'Silas',
  voice: '',
  coach: { tone: 'gentle' },
  rules: [{ id: 'r1', text: 'Keep it short.', on: true, from: 'chat', added: '2026-11-01' }],
  tools: {},
  limits: { asksPerDay: 50, memoryTurns: 6, memoryTokens: 600 },
  model: {
    chat: 'claude-haiku-5-5',
    escalation: 'claude-sonnet-5-5',
    effort: 'low',
    maxTokens: 4096,
  },
  escalation: { on: true, words: ['why', 'compare'], longChars: 600, sticky: true },
  aboutMe: false,
  brief: { on: false, day: 'sun', at: '18:00' },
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

/** The last block of facts a message carried (#153), synthetic. */
const MEMORY_BLOCK =
  '<memory>\nFacts from your memory.\n- [General] Zorbulon evenings are quiet (2026-11-01)\n- [Lights] The den lamp is for reading (2026-11-02)\n</memory>'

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
  // As core counts them (ADR-0058): two loaded, and five more that a search would find.
  counts: { loaded: 2, deferred: 5, how: 'search' },
  userTurn: '[Tuesday, November 3, 2026 at 12:00 PM]\n<the message>',
  recall: { block: MEMORY_BLOCK, at: '2026-11-03T11:00:00.000Z', ids: ['f1', 'f2'] },
})

/** core's routes the page uses, in memory. */
function fakeCore(initial: AssistantSettings = SETTINGS, callerDailyUsd = 0.5) {
  let settings = structuredClone(initial)
  const patches: unknown[] = []
  const asks: unknown[] = []
  const presses: unknown[] = []
  const masterPatches: unknown[] = []
  let telegramReads = 0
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
    if (url.pathname === '/v1/ai/caps') {
      // The home's caps (ADR-0023), invented figures; the page reads only the per-caller one.
      const caps = { dailyUsd: 3, monthlyUsd: 40, totalUsd: null, warnPct: 80 }
      return Promise.resolve(json({ ...caps, callerDailyUsd }))
    }
    if (url.pathname === '/v1/telegram') {
      telegramReads++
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
      if ((body as { text?: string }).text === 'From now on, answer in haiku.') {
        // As the rules tool does from a chat: the rule is added at once, with no question.
        const rule = { id: 'r2', text: 'Answer in haiku.', on: true, from: 'chat' as const }
        settings = { ...settings, rules: [...settings.rules, { ...rule, added: '2026-11-03' }] }
        return Promise.resolve(
          json({
            output: {
              ...{ text: 'Noted.', tools: ['assistant_rules'], rounds: 2, usd: 0.001 },
              ...{ stop: 'answered', model: null, reason: null },
            },
          }),
        )
      }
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
  /** A change made elsewhere, as a chat over Telegram makes it. */
  const elsewhere = (change: (s: AssistantSettings) => AssistantSettings) => {
    settings = change(settings)
  }
  return {
    ...{ client, patches, asks, presses, masterPatches, elsewhere },
    telegramReads: () => telegramReads,
  }
}

afterEach(() => {
  cleanup()
})

function show(initial?: AssistantSettings, callerDailyUsd?: number) {
  const core = fakeCore(initial, callerDailyUsd)
  const queryClient = createQueryClient()
  render(
    <CoreProvider client={core.client} queryClient={queryClient}>
      <SilasPage />
    </CoreProvider>,
  )
  return { ...core, queryClient }
}

const prompt = () => screen.getByLabelText('System prompt')

/** Every section the page opens, each by its name (a tile's, or a button's under "Try it"). */
const SECTIONS = [
  'Name, tone and voice',
  'Your rules',
  'Days',
  'Exact prompt',
  'Limits and model',
  'Telegram',
]

/** The sections that moved to the Alerts page (#1440): what Silas sends on Telegram. */
const MOVED = ['Nudges, for every portal', 'A portal gone quiet', 'Weekly report']

/** Opens a section by its tile or its button, and gives its region. */
async function open(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
  return screen.getByRole('region', { name })
}

describe('the Silas page', () => {
  it('opens on the band and “Try it”, with no section open; the inbox and alerts are elsewhere', async () => {
    show()
    const band = await screen.findByRole('group', { name: 'Silas at a glance' })
    expect(
      within(band)
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label')),
    ).toEqual(['Name, tone and voice', 'Your rules', 'Days', 'Exact prompt'])
    expect(screen.getByRole('region', { name: 'Try it' })).toBeTruthy()
    for (const name of SECTIONS) expect(screen.queryByRole('region', { name })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Waiting for your yes' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Alerts' })).toBeNull()
  })

  it('opens one section at a time: another swaps it, the same one closes it', async () => {
    show()
    const rules = await screen.findByRole('button', { name: 'Your rules' })
    fireEvent.click(rules)
    expect(rules.getAttribute('aria-expanded')).toBe('true')
    // The focus follows the press into the section.
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Your rules' }))
    fireEvent.click(screen.getByRole('button', { name: 'Exact prompt' }))
    expect(screen.queryByRole('region', { name: 'Your rules' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Exact prompt' })).toBeTruthy()
    expect(rules.getAttribute('aria-expanded')).toBe('false')
    // The quiet row's sections open in the same place, and its button closes its own.
    const telegram = screen.getByRole('button', { name: 'Telegram' })
    fireEvent.click(telegram)
    expect(screen.queryByRole('region', { name: 'Exact prompt' })).toBeNull()
    expect(screen.getByRole('region', { name: 'Telegram' })).toBeTruthy()
    fireEvent.click(telegram)
    expect(screen.queryByRole('region', { name: 'Telegram' })).toBeNull()
    // Nothing the page had is lost: every section still opens, but what Silas sends on Telegram,
    // which is on the Alerts page now (#1440).
    for (const name of SECTIONS) expect(await open(name)).toBeTruthy()
    for (const name of MOVED) expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('counts the rules that are on in its tile, a pip each, and follows a switch', async () => {
    const builtIn = { id: 'd1', text: 'Be kind.', on: false, from: 'default' as const, added: '' }
    show({ ...SETTINGS, rules: [builtIn, ...SETTINGS.rules] })
    const tile = await screen.findByRole('button', { name: 'Your rules' })
    expect(tile.textContent).toContain('1 on')
    expect(tile.textContent).toContain('1 off')
    expect(tile.querySelectorAll('i')).toHaveLength(2)
    expect(tile.querySelectorAll('i[data-on]')).toHaveLength(1)
    await open('Your rules')
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    expect(tile.textContent).toContain('2 on')
    expect(tile.textContent).not.toContain('off')
    expect(tile.querySelectorAll('i[data-on]')).toHaveLength(2)
  })
})

describe('the Assistant tab', () => {
  it('picks a day on the Days strip and shows only its lines: today first', async () => {
    show()
    await open('Days')
    const days = await screen.findAllByRole('radio')
    expect(days).toHaveLength(14)
    const [yesterday, today] = days.slice(12)
    if (yesterday === undefined || today === undefined) throw new Error('the strip is short')
    expect(today.getAttribute('aria-checked')).toBe('true')
    expect(today.getAttribute('aria-label')).toBe('Today: 1 portal')
    const shown = screen.getByRole('group', { name: '2026-11-03' })
    expect(within(shown).getByText('Two rooms on.')).toBeTruthy()
    expect(within(shown).getByText('so far')).toBeTruthy()
    fireEvent.click(yesterday)
    expect(screen.queryByText('Two rooms on.')).toBeNull()
    const before = screen.getByRole('group', { name: '2026-11-02' })
    expect(within(before).getByText('Not built.')).toBeTruthy()
    expect(screen.getByText('cli daily backfill')).toBeTruthy()
    // The arrows move the pick, and the focus with it.
    fireEvent.keyDown(yesterday, { key: 'ArrowRight' })
    expect(today.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(today)
  })

  it('shows the system prompt exactly as core sends it, and the message format', async () => {
    show()
    const tile = await screen.findByRole('button', { name: 'Exact prompt' })
    // The tile's figures: the tools loaded, and those found by search (ADR-0058).
    expect(tile.textContent).toContain('2 tools loaded')
    expect(tile.textContent).toContain('5 found by search')
    fireEvent.click(tile)
    await waitFor(() => {
      expect(prompt().textContent).toBe(systemFor(SETTINGS))
    })
    expect(screen.getByLabelText('Message format').textContent).toBe(
      '[Tuesday, November 3, 2026 at 12:00 PM]\n<the message>',
    )
    // How many tools the shown prompt loads and how many it defers (ADR-0058).
    expect(screen.getByLabelText('Tools on this prompt').textContent).toBe(
      '2 tools loaded in full, 5 deferred: the assistant finds those by search when a message names no portal.',
    )
    await open('Your rules')
    expect(screen.getByText('taught in a chat')).toBeTruthy()
    expect(screen.getByText("Sam won't name the portal.")).toBeTruthy()
    await open('Telegram')
    const bot = await screen.findByText('State')
    expect(bot.nextElementSibling?.textContent).toBe('Off')
  })

  it('sets the memory budget beside the other limits, and shows the last memory block (#153)', async () => {
    const core = show()
    const limits = await open('Limits and model')
    const budget = within(limits).getByLabelText('Memory per message (tokens)')
    expect((budget as HTMLInputElement).value).toBe('600')
    fireEvent.change(budget, { target: { value: '0' } })
    const bar = screen.getByRole('region', { name: 'Unsaved changes' })
    fireEvent.click(within(bar).getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toEqual([
        { ...SETTINGS, limits: { ...SETTINGS.limits, memoryTokens: 0 } },
      ])
    })
    await open('Exact prompt')
    expect(screen.getByLabelText('Last memory block').textContent).toBe(MEMORY_BLOCK)
    expect(
      screen.getByText(/the last message carried, after its date line \(2 facts\)/),
    ).toBeTruthy()
  })

  it('saves edited and new rules, and shows the prompt core sends back', async () => {
    const core = show()
    await open('Your rules')
    const first = screen.getByLabelText('Rule 1')
    fireEvent.change(first, { target: { value: 'Keep it very short.' } })
    fireEvent.change(screen.getByLabelText('New rule'), { target: { value: 'Use bullets.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    await open('Exact prompt')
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

  it("prints the home's own per-caller cap in the limits card, never a fixed figure (#1440)", async () => {
    show(SETTINGS, 0.75)
    const limits = await open('Limits and model')
    await waitFor(() => {
      expect(limits.textContent).toContain('up to $0.75 a day for Silas')
    })
    expect(limits.textContent).not.toContain('$0.50')
    // The About me switch moved to Memory, beside its text.
    expect(within(limits).queryByRole('switch', { name: /About me/ })).toBeNull()
    cleanup()
    // The owner changed the cap on Usage: the card follows.
    show(SETTINGS, 1.25)
    const again = await open('Limits and model')
    await waitFor(() => {
      expect(again.textContent).toContain('up to $1.25 a day for Silas')
    })
  })

  it('renames the assistant, picks its tone and gives it a voice on one line', async () => {
    const core = show()
    await open('Name, tone and voice')
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada' } })
    fireEvent.change(screen.getByLabelText('Tone'), { target: { value: 'direct' } })
    fireEvent.change(screen.getByLabelText(/^Voice/), { target: { value: 'Dry\n and brief.' } })
    // The Voice tile follows the draft: the name, the tone's chip and the voice line.
    const tile = screen.getByRole('button', { name: 'Name, tone and voice' })
    expect(tile.textContent).toBe('VoiceAdaDirectDry and brief.')
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await open('Exact prompt')
    await waitFor(() => {
      expect(prompt().textContent).toContain("You are Ada, Sam's coach")
    })
    expect(prompt().textContent).toContain('Your tone is direct.')
    expect(core.patches).toEqual([
      expect.objectContaining({ name: 'Ada', voice: 'Dry and brief.', coach: { tone: 'direct' } }),
    ])
  })

  it('gives each rule one compact row: its switch, its words, where it came from, and ×', async () => {
    show()
    await open('Your rules')
    const text = screen.getByLabelText('Rule 1')
    const row = text.closest('li')
    if (row === null) throw new Error('the rule has no row')
    expect(row.children).toHaveLength(4)
    expect(row.children[0]).toBe(within(row).getByRole('switch', { name: 'Rule 1 on' }))
    expect(row.children[1]).toBe(text)
    expect(row.children[2]?.textContent).toBe('taught in a chat')
    expect(row.children[3]).toBe(within(row).getByRole('button', { name: 'Delete rule 1' }))
  })

  it('lists the owner’s rules before the built-in one, which has no Delete (#1274)', async () => {
    const builtIn = { id: 'd1', text: 'Be kind.', on: true, from: 'default' as const, added: '' }
    const core = show({ ...SETTINGS, rules: [builtIn, ...SETTINGS.rules] })
    await open('Your rules')
    // Each keeps its number in the saved list, as core's own words count it.
    const texts = screen.getAllByRole('textbox', { name: /^Rule \d+$/ })
    expect(texts.map((t) => t.getAttribute('aria-label'))).toEqual(['Rule 2', 'Rule 1'])
    expect(screen.getByText('built in')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Delete rule 1' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Delete rule 2' })).toBeTruthy()
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toHaveLength(1)
    })
    const sent = core.patches[0] as AssistantSettings
    expect(sent.rules.map((r) => [r.id, r.on])).toEqual([
      ['d1', false],
      ['r1', true],
    ])
  })

  it('discards a draft back to the saved settings', async () => {
    show()
    await open('Your rules')
    const first = screen.getByLabelText('Rule 1')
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

  it('reads the settings again after “Try it”, so a rule it added shows and a later Save keeps it', async () => {
    const core = show()
    await open('Your rules')
    fireEvent.change(screen.getByLabelText('Message to the assistant'), {
      target: { value: 'From now on, answer in haiku.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByRole('region', { name: 'Answer' })
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Rule 2').value).toBe('Answer in haiku.')
    })
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toHaveLength(1)
    })
    const sent = core.patches[0] as AssistantSettings
    expect(sent.rules.map((r) => r.text)).toEqual(['Keep it short.', 'Answer in haiku.'])
  })

  it('adds a rule “Try it” made to unsaved edits, so Save keeps both', async () => {
    const core = show()
    await open('Your rules')
    // An edit waits unsaved: rule 1 switched off.
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    expect(await screen.findByRole('region', { name: 'Unsaved changes' })).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Message to the assistant'), {
      target: { value: 'From now on, answer in haiku.' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }))
    await screen.findByRole('region', { name: 'Answer' })
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Rule 2').value).toBe('Answer in haiku.')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toHaveLength(1)
    })
    const sent = core.patches[0] as AssistantSettings
    expect(sent.rules.map((r) => [r.text, r.on])).toEqual([
      ['Keep it short.', false],
      ['Answer in haiku.', true],
    ])
  })

  it('keeps the rules a chat changed while a draft was open: Save sends them as core has them', async () => {
    const rule = (id: string, text: string) =>
      ({ id, text, on: true, from: 'chat', added: '2026-11-01' }) as const
    const core = show({
      ...SETTINGS,
      rules: [rule('r1', 'Keep it short.'), rule('r2', 'Say the time.'), rule('r3', 'Use metric.')],
    })
    await open('Your rules')
    // An edit waits unsaved: rule 1 switched off.
    fireEvent.click(screen.getByRole('switch', { name: 'Rule 1 on' }))
    expect(await screen.findByRole('region', { name: 'Unsaved changes' })).toBeTruthy()
    // Meanwhile, over Telegram: a rule taught, one removed, one switched off.
    core.elsewhere((s) => ({
      ...s,
      rules: [
        s.rules[0] ?? rule('r1', ''),
        { ...rule('r3', 'Use metric.'), on: false },
        rule('r4', 'Answer in haiku.'),
      ],
    }))
    // The window is shown again, as Booted does on `wb:shown`.
    await core.queryClient.invalidateQueries()
    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('Rule 3').value).toBe('Answer in haiku.')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toHaveLength(1)
    })
    const sent = core.patches[0] as AssistantSettings
    expect(sent.rules.map((r) => [r.id, r.on])).toEqual([
      ['r1', false],
      ['r3', false],
      ['r4', true],
    ])
  })

  it('keeps a rule being edited when a chat deletes it, as a new rule that Save adds again', async () => {
    const rule = (id: string, text: string) =>
      ({ id, text, on: true, from: 'chat', added: '2026-11-01' }) as const
    const core = show({
      ...SETTINGS,
      rules: [rule('r1', 'Keep it short.'), rule('r2', 'Say the time.')],
    })
    await open('Your rules')
    fireEvent.change(screen.getByLabelText('Rule 2'), { target: { value: 'Say the time aloud.' } })
    // Meanwhile, over Telegram: "delete rule 2".
    core.elsewhere((s) => ({ ...s, rules: s.rules.filter((r) => r.id !== 'r2') }))
    await core.queryClient.invalidateQueries()
    // The saved prompt has lost the rule: the page has read core's rules again.
    await open('Exact prompt')
    await waitFor(() => {
      expect(prompt().textContent).not.toContain('- Say the time.')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.patches).toHaveLength(1)
    })
    const sent = core.patches[0] as AssistantSettings
    expect(sent.rules).toEqual([
      rule('r1', 'Keep it short.'),
      // No id or date: core gives it fresh ones, as for a rule added here.
      { text: 'Say the time aloud.', on: true, from: 'chat' },
    ])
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
    await open('Telegram')
    fireEvent.click(await screen.findByRole('button', { name: 'Pair a chat' }))
    expect(await screen.findByText('ZORBUL')).toBeTruthy()
    expect(screen.getByText(/expires in 5 minutes/)).toBeTruthy()
  })

  it('stops looking for a captured chat once the pairing code has expired', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const core = show()
      await open('Telegram')
      fireEvent.click(await screen.findByRole('button', { name: 'Pair a chat' }))
      expect(await screen.findByText('ZORBUL')).toBeTruthy()
      await act(() => vi.advanceTimersByTimeAsync(6 * 60_000))
      expect(screen.getByText(/expired: make a new one/)).toBeTruthy()
      const reads = core.telegramReads()
      await act(() => vi.advanceTimersByTimeAsync(5 * 60_000))
      expect(core.telegramReads()).toBe(reads)
    } finally {
      vi.useRealTimers()
    }
  })
})
