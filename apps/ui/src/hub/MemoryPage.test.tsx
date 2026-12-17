// @vitest-environment jsdom
// The Memory page (#152): facts by portal with their source, confidence, pin and stale badge;
// each write is the route's own call; the filters go to core as the list's query; export and
// forget-all; and "Turn about me into facts" saves only the pieces the owner keeps. Synthetic
// facts only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MemoryFact } from './memoryApi.ts'
import { ABOUT_ME_LINE, ABOUT_ME_SWITCH } from './aboutMe.ts'
import { aboutMePieces, MemoryPage } from './MemoryPage.tsx'

const AT = '2030-01-01T00:00:00.000Z'
/** The export's instant: late on the screen's own 1 January, whatever its zone. */
const EXPORTED_AT = new Date(2030, 0, 1, 23, 30).toISOString()
const id = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`

const fact = (over: Partial<MemoryFact>): MemoryFact => ({
  id: id(1),
  text: 'Zorbs are best watered at dawn',
  portal: 'general',
  source: 'owner',
  confidence: 1,
  sensitivity: 'general',
  createdAt: AT,
  lastConfirmedAt: AT,
  updatedAt: AT,
  pinned: false,
  proposal: null,
  finding: null,
  effectiveConfidence: 1,
  stale: false,
  ...over,
})

const FACTS = [
  fact({ pinned: true }),
  fact({
    id: id(2),
    text: 'The zorb lamp is dimmed on quiet evenings',
    portal: 'zorb-lamp',
    source: 'chat',
    effectiveConfidence: 0.2,
    stale: true,
    proposal: 7,
  }),
]

interface Opts {
  facts?: MemoryFact[]
  aboutMe?: string
  converted?: boolean
  /** Core refuses any new fact holding this word, as it refuses a secret. */
  refuse?: string
  /** Core answers a new fact only once this settles: a save held open. */
  hold?: Promise<void>
}

function fakeCore(opts: Opts = {}) {
  let facts = structuredClone(opts.facts ?? FACTS)
  const calls: { method: string; path: string; body: unknown }[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    const path = url.pathname
    calls.push({ method, path: path + url.search, body })
    const q = url.searchParams
    if (path === '/v1/memory' && method === 'GET') {
      const kept = facts.filter(
        (f) =>
          (!q.has('portal') || f.portal === q.get('portal')) &&
          (!q.has('source') || f.source === q.get('source')) &&
          (!q.has('pinned') || String(f.pinned) === q.get('pinned')) &&
          (!q.has('stale') || String(f.stale) === q.get('stale')) &&
          (!q.has('q') || f.text.toLowerCase().includes((q.get('q') ?? '').toLowerCase())),
      )
      return Promise.resolve(json({ facts: kept }))
    }
    if (path === '/v1/memory' && method === 'POST') {
      const b = body as { text: string; portal: string; pinned?: boolean; sensitivity?: string }
      if (opts.refuse !== undefined && b.text.includes(opts.refuse)) {
        const message = 'A fact never holds a secret: this looks like a key.'
        return Promise.resolve(json({ error: 'secret', message }, 400))
      }
      const made = fact({ id: id(100 + facts.length), ...b, pinned: b.pinned ?? false })
      facts.push(made)
      const answer = json({ fact: made }, 201)
      return opts.hold === undefined ? Promise.resolve(answer) : opts.hold.then(() => answer)
    }
    if (path === '/v1/memory/export') {
      return Promise.resolve(json({ exportedAt: EXPORTED_AT, count: facts.length, facts }))
    }
    if (path === '/v1/memory/forget-all' && method === 'POST') {
      const n = facts.length
      facts = []
      return Promise.resolve(json({ forgot: n }))
    }
    const m = /^\/v1\/memory\/([^/]+)(?:\/(pin|unpin|confirm))?$/.exec(path)
    const f = facts.find((x) => x.id === m?.[1])
    if (f !== undefined && method === 'PATCH') {
      Object.assign(f, body)
      return Promise.resolve(json({ fact: f }))
    }
    if (f !== undefined && method === 'POST') {
      if (m?.[2] === 'pin' || m?.[2] === 'unpin') f.pinned = m[2] === 'pin'
      return Promise.resolve(json({ fact: f }))
    }
    if (f !== undefined && method === 'DELETE') {
      facts = facts.filter((x) => x !== f)
      return Promise.resolve(json({ forgot: 1 }))
    }
    if (path === '/v1/plugins') {
      return Promise.resolve(
        json({ plugins: [{ id: 'zorb-lamp', name: 'Zorb Lamp', widget: true }] }),
      )
    }
    if (path === '/v1/profile') {
      const units = { weight: 'kg', length: 'cm', temperature: 'c' }
      const profile = { name: '', timeZone: 'UTC', units, aboutMe: opts.aboutMe ?? '' }
      return Promise.resolve(json({ profile: { ...profile, location: null }, updatedAt: null }))
    }
    if (path === '/v1/assistant' && method === 'GET') {
      const settings = { name: 'Silas', aboutMe: true, aboutMeConverted: opts.converted }
      return Promise.resolve(json({ settings }))
    }
    if (path === '/v1/assistant' && method === 'PATCH') {
      return Promise.resolve(json({ settings: body }))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  /** The writes sent, as `METHOD path` and body. */
  const writes = () =>
    calls.filter((c) => c.method !== 'GET').map((c) => [`${c.method} ${c.path}`, c.body])
  return { client, calls, writes }
}

function show(opts: Opts = {}, save = vi.fn()) {
  const core = fakeCore(opts)
  render(
    <CoreProvider client={core.client}>
      <MemoryPage save={save} />
    </CoreProvider>,
  )
  return { ...core, save }
}

afterEach(() => {
  cleanup()
})

const row = (text: string) => screen.findByRole('listitem', { name: text })

/** The list's item at `i`, which the test needs to be there. */
function nth(list: HTMLElement[], i: number): HTMLElement {
  const el = list[i]
  if (el === undefined) throw new Error(`no item ${String(i)}`)
  return el
}

describe('the Memory page', () => {
  it('lists facts by portal with their source, confidence, pin and stale badge', async () => {
    show()
    const general = await screen.findByRole('region', { name: 'General' })
    const pinned = within(general).getByRole('listitem', { name: 'Zorbs are best watered at dawn' })
    expect(within(pinned).getByText('Pinned')).toBeTruthy()
    expect(within(pinned).getByText('Added by you')).toBeTruthy()
    expect(pinned.textContent).toContain('100% sure')
    const lamp = screen.getByRole('region', { name: 'Zorb Lamp' })
    const stale = within(lamp).getByRole('listitem')
    expect(within(stale).getByText('Stale')).toBeTruthy()
    expect(within(stale).getByText('Told in a chat')).toBeTruthy()
    expect(stale.textContent).toContain('20% sure')
    // A fact from a proposal links to the inbox, on the Automations page.
    const from = within(stale).getByRole('link', { name: 'From a proposal' })
    expect(from.getAttribute('href')).toBe('#/automations')
    expect(screen.getByText(/stay in older backups until those backups rotate out/)).toBeTruthy()
  })

  it('edits, moves, reclasses, pins, confirms and forgets a fact with its own call', async () => {
    const core = show()
    const lamp = await row('The zorb lamp is dimmed on quiet evenings')
    fireEvent.click(within(lamp).getByRole('button', { name: 'Edit' }))
    const form = within(lamp).getByRole('form', { name: 'Edit the fact' })
    fireEvent.change(within(form).getByLabelText('Words'), {
      target: { value: 'The zorb lamp is dimmed after nine' },
    })
    fireEvent.change(within(form).getByLabelText('Portal'), { target: { value: 'general' } })
    fireEvent.change(within(form).getByLabelText('Class'), { target: { value: 'media' } })
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }))
    const moved = await row('The zorb lamp is dimmed after nine')
    fireEvent.click(within(moved).getByRole('button', { name: 'Pin' }))
    await waitFor(() => {
      expect(core.writes()).toHaveLength(2)
    })
    fireEvent.click(within(moved).getByRole('button', { name: 'Still true' }))
    await waitFor(() => {
      expect(core.writes()).toHaveLength(3)
    })
    fireEvent.click(within(moved).getByRole('button', { name: 'Forget' }))
    fireEvent.click(within(moved).getByRole('button', { name: 'Forget it' }))
    await waitFor(() => {
      expect(screen.queryByRole('listitem', { name: 'The zorb lamp is dimmed after nine' })).toBe(
        null,
      )
    })
    const at = `/v1/memory/${id(2)}`
    expect(core.writes()).toEqual([
      [
        `PATCH ${at}`,
        { text: 'The zorb lamp is dimmed after nine', portal: 'general', sensitivity: 'media' },
      ],
      [`POST ${at}/pin`, undefined],
      [`POST ${at}/confirm`, undefined],
      [`DELETE ${at}`, undefined],
    ])
  })

  it("adds the owner's fact, and shows core's refusal in its words", async () => {
    const core = show({ refuse: 'sk-' })
    const add = await screen.findByRole('form', { name: 'Add a fact' })
    const words = within(add).getByLabelText('A fact for Silas to keep')
    fireEvent.change(words, { target: { value: 'The zorb key is sk-zorbzorbzorb' } })
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }))
    expect((await within(add).findByRole('alert')).textContent).toBe(
      'Not added: A fact never holds a secret: this looks like a key.',
    )
    fireEvent.change(words, { target: { value: 'Zorb walks are best before lunch' } })
    await within(add).findByRole('option', { name: 'Zorb Lamp' })
    fireEvent.change(within(add).getByLabelText('Portal'), { target: { value: 'zorb-lamp' } })
    fireEvent.click(within(add).getByRole('switch', { name: 'Pin' }))
    fireEvent.click(within(add).getByRole('button', { name: 'Add' }))
    await row('Zorb walks are best before lunch')
    expect(core.writes()[1]).toEqual([
      'POST /v1/memory',
      {
        text: 'Zorb walks are best before lunch',
        portal: 'zorb-lamp',
        sensitivity: 'general',
        pinned: true,
      },
    ])
  })

  it("sends the filters and the search as the list's query", async () => {
    const core = show()
    const filters = screen.getByRole('group', { name: 'Filter facts' })
    await within(filters).findByRole('option', { name: 'Zorb Lamp' })
    fireEvent.change(within(filters).getByLabelText('Portal'), { target: { value: 'zorb-lamp' } })
    fireEvent.change(within(filters).getByLabelText('From'), { target: { value: 'chat' } })
    fireEvent.change(within(filters).getByLabelText('Show'), { target: { value: 'stale' } })
    fireEvent.change(within(filters).getByLabelText('Search'), { target: { value: 'dimmed' } })
    await waitFor(() => {
      expect(core.calls.map((c) => c.path)).toContain(
        '/v1/memory?portal=zorb-lamp&source=chat&stale=true&q=dimmed',
      )
    })
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'General' })).toBeNull()
    })
    expect(await row('The zorb lamp is dimmed on quiet evenings')).toBeTruthy()
  })

  it('with nothing kept, shows no filters or Forget and has nothing to export', async () => {
    show({ facts: [] })
    expect(await screen.findByText(/^Nothing kept yet/)).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Filter facts' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Forget everything…' })).toBeNull()
    const exportButton = screen.getByRole('button', { name: 'Export as JSON' })
    expect((exportButton as HTMLButtonElement).disabled).toBe(true)
  })

  it('downloads every fact as JSON, and forgets them all only once typed', async () => {
    const { save, writes } = show()
    fireEvent.click(await screen.findByRole('button', { name: 'Export as JSON' }))
    await screen.findByText('Downloaded 2 facts.')
    expect(save).toHaveBeenCalledTimes(1)
    const [name, text] = save.mock.calls[0] as [string, string]
    expect(name).toBe('silas-memory-2030-01-01.json')
    expect((JSON.parse(text) as { facts: unknown[] }).facts).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Forget everything…' }))
    const forget = screen.getByRole('button', { name: 'Forget every fact' })
    expect((forget as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Type “forget all” to forget every fact'), {
      target: { value: 'Forget all' },
    })
    fireEvent.click(forget)
    await screen.findByText('Forgot 2 facts.')
    expect(writes()).toEqual([['POST /v1/memory/forget-all', {}]])
  })
})

describe('turn about me into facts', () => {
  const ABOUT = 'Keeps a zorb named Pip. Waters it at dawn!\n- Reads zorb comics before bed'

  it('splits the text into lines and sentences, with list marks taken off', () => {
    expect(aboutMePieces(ABOUT)).toEqual([
      'Keeps a zorb named Pip.',
      'Waters it at dawn!',
      'Reads zorb comics before bed',
    ])
  })

  it('saves only the pieces kept, pinned as picked, then has Silas send the pinned facts', async () => {
    const core = show({ aboutMe: ABOUT, converted: false })
    fireEvent.click(await screen.findByRole('button', { name: 'Turn about me into facts' }))
    const card = screen.getByRole('region', { name: 'About me' })
    fireEvent.change(within(card).getByLabelText('Piece 1'), {
      target: { value: 'Keeps a zorb named Pip the Second.' },
    })
    fireEvent.click(nth(within(card).getAllByRole('button', { name: 'Drop' }), 1))
    fireEvent.click(nth(within(card).getAllByRole('switch', { name: 'Pin' }), 2))
    // Nothing changes until Save.
    expect(core.writes()).toEqual([])
    fireEvent.click(within(card).getByRole('button', { name: 'Save 2 facts' }))
    await screen.findByText(/Saved 2 facts from about me/)
    expect(core.writes()).toEqual([
      [
        'POST /v1/memory',
        { text: 'Keeps a zorb named Pip the Second.', portal: 'general', pinned: true },
      ],
      [
        'POST /v1/memory',
        { text: 'Reads zorb comics before bed', portal: 'general', pinned: false },
      ],
      ['PATCH /v1/assistant', { aboutMeConverted: true }],
    ])
  })

  it('locks the pieces while they save, so no edit is lost (UG-7)', async () => {
    let release: () => void = () => undefined
    const hold = new Promise<void>((resolve) => {
      release = resolve
    })
    show({ aboutMe: ABOUT, converted: false, hold })
    fireEvent.click(await screen.findByRole('button', { name: 'Turn about me into facts' }))
    const card = screen.getByRole('region', { name: 'About me' })
    fireEvent.click(within(card).getByRole('button', { name: 'Save 3 facts' }))
    await waitFor(() => {
      expect(within(card).getByLabelText('Piece 2')).toHaveProperty('disabled', true)
    })
    expect(nth(within(card).getAllByRole('switch', { name: 'Pin' }), 1)).toHaveProperty(
      'disabled',
      true,
    )
    expect(nth(within(card).getAllByRole('button', { name: 'Drop' }), 1)).toHaveProperty(
      'disabled',
      true,
    )
    release()
    await screen.findByText(/Saved 3 facts from about me/)
  })

  it('keeps a refused piece with its reason and leaves the setting alone; no pin past the limit', async () => {
    const full = Array.from({ length: 29 }, (_, i) =>
      fact({ id: id(10 + i), text: `Zorb fact ${String(i)}`, pinned: true }),
    )
    const core = show({ aboutMe: 'Likes zorbs. Key sk-zorb', facts: full, refuse: 'sk-' })
    fireEvent.click(await screen.findByRole('button', { name: 'Turn about me into facts' }))
    const card = screen.getByRole('region', { name: 'About me' })
    // 29 pinned already: two more pins would pass the store's 30.
    expect((await within(card).findByRole('alert')).textContent).toContain(
      'At most 30 facts can be pinned: pin at most 1 of these.',
    )
    const save = within(card).getByRole('button', { name: 'Save 2 facts' })
    expect((save as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(nth(within(card).getAllByRole('switch', { name: 'Pin' }), 1))
    fireEvent.click(save)
    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Not saved: A fact never holds a secret: this looks like a key.',
    )
    expect(within(card).getByLabelText('Piece 1')).toHaveProperty('value', 'Key sk-zorb')
    expect(core.writes().map(([call]) => call)).toEqual(['POST /v1/memory', 'POST /v1/memory'])
  })

  it('says the one About me sentence, and its switch saves at once beside it (#1440)', async () => {
    const core = show({ aboutMe: ABOUT, converted: false })
    const card = await screen.findByRole('region', { name: 'About me' })
    expect(within(card).getByText(ABOUT_ME_LINE)).toBeTruthy()
    const send = await within(card).findByRole('switch', { name: ABOUT_ME_SWITCH })
    await waitFor(() => {
      expect(send.getAttribute('aria-checked')).toBe('true')
    })
    fireEvent.click(send)
    await waitFor(() => {
      expect(core.writes()).toEqual([['PATCH /v1/assistant', { aboutMe: false }]])
    })
  })

  it('is not offered once converted, or with no about-me text', async () => {
    for (const opts of [
      { aboutMe: ABOUT, converted: true },
      { aboutMe: '  ', converted: false },
    ]) {
      const core = show(opts)
      await waitFor(() => {
        const read = core.calls.map((c) => c.path)
        expect(read).toContain('/v1/assistant')
        expect(read).toContain('/v1/profile')
      })
      await row('Zorbs are best watered at dawn')
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(screen.queryByRole('button', { name: 'Turn about me into facts' })).toBeNull()
      cleanup()
    }
  })
})
