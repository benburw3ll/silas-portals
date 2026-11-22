// @vitest-environment jsdom
// The prompt (#974, #504's command bar) and Silas's plan under it (#976) against a mock core:
// invented portals and words only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clock, GONE_LINE, LEFT_OUT, TILE_MARKS } from './Plan.tsx'
import {
  Bar,
  LINE_H,
  matching,
  MAX_LINES,
  NO_MATCH,
  OFFLINE,
  PLACEHOLDER,
  ROW_H,
  type BarShell,
  type Command,
} from './Bar.tsx'

const COMMANDS: Command[] = [
  {
    command: 'glow',
    description: 'Glows the zorbulon.',
    portal: 'zorb',
    portalName: 'Example Portal',
  },
  { command: 'zap', description: 'Glows nothing, zaps.', portal: 'zap', portalName: 'Example Lab' },
  { command: 'aglow', description: 'Says hello.', portal: 'zap', portalName: 'Example Lab' },
]

interface Mock {
  /** Core is away: every request fails before it is answered. */
  down?: boolean
  /** What `/v1/commands/plan` answers; a Response to fail it. */
  plan?: () => Response
  /** What a plan's run answers. */
  run?: () => Response
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function mockCore(mock: Mock = {}) {
  const calls: { path: string; body: unknown }[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (mock.down === true) return Promise.reject(new TypeError('fetch failed'))
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (path === '/v1/commands') return Promise.resolve(json({ commands: COMMANDS }))
    calls.push({ path, body })
    if (path === '/v1/commands/run') {
      const { arg } = body as { arg: string }
      return Promise.resolve(
        json({
          text: `**Glowing** ${arg}\n- \`one\`\n<b>raw</b>`,
          buttons: [[{ text: 'Dim', command: '/glow dim 2' }]],
          photo: null,
        }),
      )
    }
    if (path.endsWith('/cancel')) return Promise.resolve(json({ cancelled: true }))
    if (path.endsWith('/run')) {
      const { keep } = body as { keep: number[] }
      const all = { results: keep.map((n) => ({ n, ok: true, message: 'Done' })) }
      return Promise.resolve(mock.run?.() ?? json(all))
    }
    return Promise.resolve(
      mock.plan?.() ?? json({ text: 'Purple, mostly.', usd: 0.0021, plan: null }),
    )
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), calls }
}

function show(mock: Mock = {}) {
  const core = mockCore(mock)
  const asked: (number | null | 'close')[] = []
  const shell: BarShell = {
    grow: (height) => asked.push(height),
    close: () => asked.push('close'),
  }
  render(
    <CoreProvider client={core.client}>
      <Bar shell={shell} />
    </CoreProvider>,
  )
  const field = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Prompt' })
  return { ...core, asked, field }
}

const type = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } })
}

// jsdom lays nothing out: a text area's content is as tall as its lines, and a result as its
// text's lines, so the heights the page asks for can be told apart.
beforeEach(() => {
  vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLTextAreaElement,
  ) {
    return this.value.split('\n').length * LINE_H + 10
  })
  vi.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get').mockReturnValue(100)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('matching', () => {
  it('ranks name prefix, name substring, description prefix, then description substring', () => {
    expect(matching(COMMANDS, '/glo').map((c) => c.command)).toEqual(['glow', 'aglow', 'zap'])
    expect(matching(COMMANDS, '/says hi').map((c) => c.command)).toEqual(['aglow'])
    expect(matching(COMMANDS, '  ')).toEqual([])
    expect(matching(COMMANDS, '/')).toEqual(COMMANDS)
  })
})

describe('the prompt', () => {
  it('lists the matches of a slash line and runs the picked one on Enter, with the arg', async () => {
    const t = show()
    expect(t.field.getAttribute('placeholder')).toBe(PLACEHOLDER)
    // The row alone: nothing above it, and one line.
    expect(t.asked).toEqual([null])
    type(t.field, '/glo  zorbulon')
    const list = await screen.findByRole('list', { name: 'Matching commands' })
    expect(list.textContent).toContain('Example Portal')
    // A row's description is cut to one line, so the whole of it is the row's tooltip (#882).
    expect(within(list).getAllByRole('listitem')[0]?.title).toBe('Glows the zorbulon.')
    // The list opens upward: the row, a gap and the list's own height.
    expect(t.asked.at(-1)).toBe(ROW_H + 8 + 100)
    // Down twice and Up once picks the second match, aglow.
    fireEvent.keyDown(t.field, { key: 'ArrowDown' })
    fireEvent.keyDown(t.field, { key: 'ArrowDown' })
    fireEvent.keyDown(t.field, { key: 'ArrowUp' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await waitFor(() => {
      expect(t.calls).toEqual([
        { path: '/v1/commands/run', body: { command: 'aglow', arg: 'zorbulon' } },
      ])
    })
    // Light Markdown as text: bold and code drawn, raw HTML shown as written.
    expect((await screen.findByText('Glowing')).tagName).toBe('STRONG')
    expect(screen.getByText('one').tagName).toBe('CODE')
    expect(screen.getByText('<b>raw</b>')).toBeTruthy()
    expect(document.querySelector('b')).toBeNull()
    // The run worked, so the line is gone and the reply stays.
    expect(t.field.value).toBe('')
  })

  it("runs a reply's button and keeps what is typed meanwhile", async () => {
    const t = show()
    type(t.field, '/glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    fireEvent.click(await screen.findByRole('button', { name: 'Dim' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({
        path: '/v1/commands/run',
        body: { command: 'glow', arg: 'dim 2' },
      })
    })
    // An empty field under a reply runs nothing again.
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(t.calls).toHaveLength(2)
  })

  it('lists every command on a bare slash and runs a clicked row (#831)', async () => {
    const t = show()
    type(t.field, '/')
    await screen.findByRole('list', { name: 'Matching commands' })
    // The commands have loaded: Enter on an empty field runs nothing and says nothing.
    type(t.field, '')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(screen.queryByText(NO_MATCH)).toBeNull()
    expect(t.calls).toEqual([])
    type(t.field, '/')
    const list = await screen.findByRole('list', { name: 'Matching commands' })
    const items = within(list).getAllByRole('listitem')
    expect(items).toHaveLength(COMMANDS.length)
    // A row that comes under a still cursor (the arrows scrolled the list) is not picked; a
    // mouse that moves picks the row it is on.
    const second = items[1]
    if (second === undefined) throw new Error('no second row')
    fireEvent.mouseEnter(second)
    fireEvent.mouseOver(second)
    expect(second.getAttribute('aria-current')).toBe('false')
    fireEvent.mouseMove(second)
    expect(second.getAttribute('aria-current')).toBe('true')
    fireEvent.click(within(list).getByText('/zap'))
    await waitFor(() => {
      expect(t.calls).toEqual([{ path: '/v1/commands/run', body: { command: 'zap', arg: '' } }])
    })
    // A slash line no command matches says so, and never reaches Silas.
    type(t.field, '/blorp')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText(NO_MATCH)).toBeTruthy()
    expect(t.calls).toHaveLength(1)
  })

  it('sends a line without a slash to Silas on Enter, and adds a line on Shift+Enter', async () => {
    const t = show()
    // The commands have loaded.
    type(t.field, '/')
    await screen.findByRole('list', { name: 'Matching commands' })
    // "glows" is in two commands' descriptions: without a slash it lists and runs none.
    type(t.field, 'glows the day was fine')
    expect(screen.queryByRole('list', { name: 'Matching commands' })).toBeNull()
    // Shift+Enter is the field's own new line: nothing is sent.
    expect(fireEvent.keyDown(t.field, { key: 'Enter', shiftKey: true })).toBe(true)
    expect(t.calls).toEqual([])
    expect(fireEvent.keyDown(t.field, { key: 'Enter' })).toBe(false)
    // While Silas works the row says so and the field can't be changed.
    expect(screen.getByRole('status').textContent).toBe('Silas is working…')
    expect(t.field.readOnly).toBe(true)
    expect(await screen.findByText('Purple, mostly.')).toBeTruthy()
    expect(screen.getByText('Silas · $0.0021')).toBeTruthy()
    expect(t.calls).toEqual([
      { path: '/v1/commands/plan', body: { text: 'glows the day was fine' } },
    ])
    expect(t.field.value).toBe('')
    expect(t.field.readOnly).toBe(false)
    // Escape closes the answer and gives the keyboard back.
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(screen.queryByText('Purple, mostly.')).toBeNull()
    expect(t.asked.slice(-2)).toEqual(['close', null])
  })

  it('grows from one line to six, then scrolls, and asks its window for the room', () => {
    const t = show()
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${String(i)}`).join('\n')
    expect(t.field.style.height).toBe(`${String(LINE_H + 12)}px`)
    type(t.field, lines(3))
    expect(t.field.style.height).toBe(`${String(3 * LINE_H + 12)}px`)
    expect(t.field.style.overflowY).toBe('hidden')
    // The window grows by the field's two more lines.
    expect(t.asked.at(-1)).toBe(ROW_H + 2 * LINE_H)
    type(t.field, lines(MAX_LINES))
    expect(t.field.style.height).toBe(`${String(MAX_LINES * LINE_H + 12)}px`)
    expect(t.field.style.overflowY).toBe('hidden')
    // A seventh line and a twentieth leave it at six, scrolling.
    for (const n of [MAX_LINES + 1, 20]) {
      type(t.field, lines(n))
      expect(t.field.style.height).toBe(`${String(MAX_LINES * LINE_H + 12)}px`)
      expect(t.field.style.overflowY).toBe('auto')
    }
    expect(t.asked.at(-1)).toBe(ROW_H + (MAX_LINES - 1) * LINE_H)
    type(t.field, '')
    expect(t.asked.at(-1)).toBeNull()
  })

  it('keeps the line after a failure, so nothing typed is lost', async () => {
    const t = show({
      plan: () => json({ error: 'ai_cap_reached', message: 'The daily AI cap is reached.' }, 429),
    })
    type(t.field, 'a long day, typed once')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The daily AI cap is reached.')
    expect(t.field.value).toBe('a long day, typed once')
    expect(t.field.readOnly).toBe(false)
  })

  it('says Offline with no core, and sends nothing', async () => {
    const t = show({ down: true })
    await waitFor(
      () => {
        expect(screen.getByRole('status').textContent).toBe(OFFLINE)
      },
      { timeout: 5000 },
    )
    type(t.field, 'still here')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(t.calls).toEqual([])
    expect(t.field.value).toBe('still here')
  })
})

/** Three entries across two invented portals, as core answers a plan. */
const PLAN = {
  text: 'Three entries are on the list.',
  usd: 0.0123,
  plan: {
    id: 7,
    expires: '2030-01-01T10:10:00.000Z',
    items: [
      {
        n: 1,
        portal: 'zorb',
        portalName: 'Example Portal',
        action: 'zorb.note',
        label: 'Save a note',
        input: { text: 'the quiet zorbulon, '.repeat(12).trim(), slot: 2 },
      },
      {
        n: 2,
        portal: 'lab',
        portalName: 'Example Lab',
        action: 'lab.addMany',
        label: 'Add tasks',
        input: {
          tasks: [{ title: 'Polish the zorbulon', minutes: 25 }, { title: 'Feed the blorp' }],
        },
      },
      {
        n: 3,
        portal: 'zorb',
        portalName: 'Example Portal',
        action: 'zorb.set',
        label: 'Set the glow',
        input: { level: 3, rooms: ['den', 'attic'], dim: false },
      },
    ],
  },
}
const LINE = 'A quiet zorbulon day. Polish it, feed the blorp, glow at three.'

async function planned(mock: Mock = {}) {
  const t = show({ plan: () => json(PLAN), ...mock })
  type(t.field, LINE)
  fireEvent.keyDown(t.field, { key: 'Enter' })
  const plan = await screen.findByRole('region', { name: 'Silas’s plan' })
  const boxes = () => within(plan).getAllByRole<HTMLInputElement>('checkbox')
  const box = (n: number) => {
    const found = boxes()[n]
    if (found === undefined) throw new Error(`no box ${String(n)}`)
    return found
  }
  return { ...t, plan, boxes, box }
}

describe("Silas's plan under the prompt (#976)", () => {
  it('draws three ticked boxes under two portal names, with every input field shown', async () => {
    const t = await planned()
    expect(within(t.plan).getByText('Three entries are on the list.')).toBeTruthy()
    expect(t.boxes().map((b) => b.checked)).toEqual([true, true, true])
    // Grouped under each portal's name, in the order Silas first asked of each.
    const groups = within(t.plan).getAllByRole('group')
    expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual([
      'Example Portal',
      'Example Lab',
    ])
    const [first, second] = groups
    if (first === undefined || second === undefined) throw new Error('no groups')
    expect(within(first).getAllByRole('checkbox')).toHaveLength(2)
    expect(within(first).getByText('Save a note')).toBeTruthy()
    expect(within(first).getByText('Set the glow')).toBeTruthy()
    // Every field of every input, a long value whole, a nested one as rows under its field.
    const input = PLAN.plan.items[0]?.input as { text: string }
    expect(within(first).getByText(input.text)).toBeTruthy()
    expect(within(first).getByText('slot:').nextElementSibling?.textContent).toBe('2')
    expect(within(first).getByText('rooms:').nextElementSibling?.textContent).toBe('den, attic')
    expect(within(first).getByText('dim:').nextElementSibling?.textContent).toBe('false')
    const rows = [...second.querySelectorAll('dl > div')].map((r) => r.textContent)
    expect(rows).toEqual([
      'tasks:',
      '1:',
      'title:Polish the zorbulon',
      'minutes:25',
      '2:',
      'title:Feed the blorp',
    ])
    // The one gold button counts what is ticked; the cost and the time it runs out are beside it.
    expect(screen.getByRole('button', { name: 'Save 3' })).toBeTruthy()
    expect(t.plan.textContent).toContain('Silas · $0.01')
    expect(t.plan.textContent).toContain(`runs out at ${clock(PLAN.plan.expires)}`)
    // Nothing was saved yet, and the line stays until a Save has worked.
    expect(t.calls).toEqual([{ path: '/v1/commands/plan', body: { text: LINE } }])
    expect(t.field.value).toBe(LINE)
    // Enter again on the same line asks nothing more.
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(t.calls).toHaveLength(1)
  })

  it('saves what is left ticked, and shows each item’s result', async () => {
    const t = await planned({
      run: () =>
        json({
          results: [
            { n: 1, ok: true, message: 'Done' },
            { n: 3, ok: false, message: 'The Example Portal portal is off.' },
          ],
        }),
    })
    // The boxes are in the page's order, by portal: the third is the Lab's, item 2.
    fireEvent.click(t.box(2))
    expect(t.boxes().map((b) => b.checked)).toEqual([true, true, false])
    fireEvent.click(screen.getByRole('button', { name: 'Save 2' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1, 3] } })
    })
    expect(await within(t.plan).findByText('Done')).toBeTruthy()
    expect(within(t.plan).getByText('The Example Portal portal is off.').dataset.tone).toBe('bad')
    expect(within(t.plan).getByText(LEFT_OUT)).toBeTruthy()
    expect(within(t.plan).getByRole('status').textContent).toContain(
      'Saved 1 · 1 failed · 1 left out',
    )
    // Saved: the boxes are set, and there is no second Save.
    expect(t.boxes().every((b) => b.disabled)).toBe(true)
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()
    // One kept item failed, so the line stays.
    expect(t.field.value).toBe(LINE)
  })

  it('saves on Ctrl+Enter and clears the line once every kept item ran', async () => {
    const t = await planned()
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1, 2, 3] } })
    })
    expect(await within(t.plan).findAllByText('Done')).toHaveLength(3)
    expect(t.field.value).toBe('')
    expect(t.calls).toHaveLength(2)
  })

  it('turns Save off with nothing ticked, and cancels on Escape with the line kept', async () => {
    const t = await planned()
    for (const b of t.boxes()) fireEvent.click(b)
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save 0' })
    expect(save.disabled).toBe(true)
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    expect(t.calls).toHaveLength(1)
    fireEvent.keyDown(t.field, { key: 'Escape' })
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/cancel', body: {} })
    })
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(t.field.value).toBe(LINE)
    expect(t.asked).toContain('close')
  })

  it('sends a correction typed under a plan to Silas on Ctrl+Enter, and never saves the old plan', async () => {
    const t = await planned()
    type(t.field, 'Make the glow five, not three.')
    // The plan stays while the owner types on.
    expect(screen.getByRole('button', { name: 'Save 3' })).toBeTruthy()
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({
        path: '/v1/commands/plan',
        body: { text: 'Make the glow five, not three.' },
      })
    })
    // The old plan was ended in core, never run.
    expect(t.calls.map((c) => c.path)).toEqual([
      '/v1/commands/plan',
      '/v1/commands/plan/7/cancel',
      '/v1/commands/plan',
    ])
  })

  it('ends an open plan in core when a command takes its place', async () => {
    const t = await planned()
    type(t.field, '/glow 2')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText('Glowing')).toBeTruthy()
    expect(t.calls.map((c) => c.path)).toEqual([
      '/v1/commands/plan',
      '/v1/commands/plan/7/cancel',
      '/v1/commands/run',
    ])
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
  })

  it('offers "Ask again" for a plan that is gone, and shows no item as done', async () => {
    const t = await planned({
      run: () => json({ error: 'not_pending', message: 'That plan was already saved.' }, 409),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save 3' }))
    expect(await within(t.plan).findByText(GONE_LINE)).toBeTruthy()
    expect(within(t.plan).queryByText('Done')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()
    expect(t.boxes().every((b) => b.disabled)).toBe(true)
    // The line goes again as a new turn.
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan', body: { text: LINE } })
    })
    expect(t.calls.filter((c) => c.path === '/v1/commands/plan')).toHaveLength(2)
  })

  it('draws a change of the desktop tiles as the tiles, with "new" and "removed" marks (#977)', async () => {
    const tiles = [
      { portal: 'zorb', view: 'glow' },
      { portal: 'lab', view: 'line' },
    ]
    const t = await planned({
      plan: () =>
        json({
          text: 'The tiles are on the list.',
          usd: 0.004,
          plan: {
            id: 7,
            expires: '2030-01-01T10:10:00.000Z',
            items: [
              {
                n: 1,
                portal: 'assistant',
                portalName: 'Silas',
                action: 'assistant.setTiles',
                label: 'Desktop tiles',
                input: { tiles },
                show: {
                  kind: 'tiles',
                  tiles: [
                    {
                      portal: 'zorb',
                      portalName: 'Example Portal',
                      view: 'glow',
                      viewTitle: 'Glow over time',
                      mark: null,
                    },
                    {
                      portal: 'lab',
                      portalName: 'Example Lab',
                      view: 'line',
                      viewTitle: 'At a glance',
                      mark: 'new',
                    },
                    {
                      portal: 'blorp',
                      portalName: 'Blorp',
                      view: 'line',
                      viewTitle: 'At a glance',
                      mark: 'removed',
                    },
                  ],
                },
              },
            ],
          },
        }),
    })
    expect(within(t.plan).getByRole('group', { name: 'Silas' })).toBeTruthy()
    expect(within(t.plan).getByText('Desktop tiles')).toBeTruthy()
    const rows = within(within(t.plan).getByRole('list')).getAllByRole('listitem')
    expect(rows.map((r) => [r.textContent, r.dataset.mark])).toEqual([
      ['Example PortalGlow over time', 'same'],
      ['Example LabAt a glance' + TILE_MARKS.new, 'new'],
      ['BlorpAt a glance' + TILE_MARKS.removed, 'removed'],
    ])
    // The tiles stand in for the raw rows of ids.
    expect(within(t.plan).queryByText('tiles:')).toBeNull()
    // Save sends the item's number, as for any other.
    fireEvent.click(screen.getByRole('button', { name: 'Save 1' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1] } })
    })
  })
})
