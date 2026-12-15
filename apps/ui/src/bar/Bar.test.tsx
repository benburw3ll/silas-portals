// @vitest-environment jsdom
// The prompt (#974, #504's command bar), the chat that stays open above it (#1001) and Silas's
// plan pinned in it (#976) against a mock core: invented portals and words only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clock, GONE_LINE, LEFT_OUT, OUTSIDE_MARK, RESULT_MARKS, TILE_MARKS } from './Plan.tsx'
import {
  ABOVE_EDGE,
  Bar,
  BRIEF_LABEL,
  CHAT_MIN,
  LINE_H,
  matching,
  MAX_LINES,
  NEW_CHAT_ASK,
  NEW_CHAT_LINE,
  NO_MATCH,
  OFFLINE,
  PLACEHOLDER,
  ROW_H,
  WORKING,
  type BarRoom,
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
  /** What `/v1/commands/plan` answers; a Response to fail it, or one that waits. */
  plan?: () => Response | Promise<Response>
  /** What `/v1/commands/plan/progress` answers while a turn runs. */
  progress?: { running: boolean; portals: string[] }
  /** What core remembers of the desktop chat: its turns and its open plan. */
  chat?: { turns: { who: string; at: string; text: string }[]; plan: unknown }
  /** What a plan's run answers. */
  run?: () => Response
  /** What a plan's cancel answers; by default that it is cancelled. One that waits, too. */
  cancel?: () => Response | Promise<Response>
  /** What a command's run answers, instead of the glowing reply; one that waits, too. */
  command?: () => Response | Promise<Response>
  /** The last weekly report (#147); none by default. Its read marks it read here. */
  brief?: { unread: boolean; at: string | null; text: string | null }
  /** What the brief's mark answers instead, a failure that marks nothing; undefined to mark it. */
  briefRead?: () => Response | undefined
  /** While set, the brief's ask waits for it, then answers what `brief` says by then. */
  briefHeld?: Promise<void>
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function mockCore(mock: Mock = {}) {
  const calls: { path: string; body: unknown }[] = []
  /** How often the brief was asked for: a test waits on an ask before it says nothing opened. */
  let briefAsks = 0
  const fetch: typeof globalThis.fetch = (input, init) => {
    if (mock.down === true) return Promise.reject(new TypeError('fetch failed'))
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
    if (path === '/v1/commands') return Promise.resolve(json({ commands: COMMANDS }))
    // The chat's read when the window opens: what core remembers, by default nothing.
    if (path === '/v1/commands/plan/progress') {
      return Promise.resolve(json(mock.progress ?? { running: false, portals: [] }))
    }
    if (path === '/v1/commands/chat') {
      return Promise.resolve(json(mock.chat ?? { turns: [], plan: null }))
    }
    if (path === '/v1/commands/brief') {
      briefAsks += 1
      const answer = () => json(mock.brief ?? { unread: false, at: null, text: null })
      return mock.briefHeld === undefined ? Promise.resolve(answer()) : mock.briefHeld.then(answer)
    }
    calls.push({ path, body })
    if (path === '/v1/commands/chat/reset') {
      return Promise.resolve(json({ cleared: true, cancelled: true }))
    }
    if (path === '/v1/commands/brief/read') {
      const failed = mock.briefRead?.()
      if (failed !== undefined) return Promise.resolve(failed)
      if (mock.brief !== undefined) mock.brief = { ...mock.brief, unread: false }
      return Promise.resolve(json({ read: true }))
    }
    if (path === '/v1/commands/run') {
      const answered = mock.command?.()
      if (answered !== undefined) return Promise.resolve(answered)
      const { arg } = body as { arg: string }
      return Promise.resolve(
        json({
          text: `**Glowing** ${arg}\n- \`one\`\n<b>raw</b>`,
          buttons: [[{ text: 'Dim', command: '/glow dim 2' }]],
          photo: null,
        }),
      )
    }
    if (path.endsWith('/cancel')) {
      return Promise.resolve(mock.cancel?.() ?? json({ cancelled: true }))
    }
    if (path.endsWith('/run')) {
      const { keep } = body as { keep: number[] }
      const all = { results: keep.map((n) => ({ n, ok: true, message: 'Done' })) }
      return Promise.resolve(mock.run?.() ?? json(all))
    }
    return Promise.resolve(
      mock.plan?.() ?? json({ text: 'Purple, mostly.', usd: 0.0021, plan: null }),
    )
  }
  return {
    client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }),
    calls,
    briefAsks: () => briefAsks,
  }
}

function show(mock: Mock = {}) {
  const core = mockCore(mock)
  const asked: (BarRoom | null | 'close')[] = []
  const shell: BarShell = {
    grow: (room) => asked.push(room),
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

/**
 * What the shell tells the page of the console, as bar.rs sets `--prompt-hole` (#1028): whether
 * it is open, and the room the upper part can get. The page hears it as the shell's script lands.
 */
const shellSays = async ({ open, room }: { open: string; room: string }) => {
  await act(async () => {
    document.documentElement.style.setProperty('--prompt-open', open)
    document.documentElement.style.setProperty('--prompt-room', room)
    await Promise.resolve()
  })
}

/** The row's own status beside the field: the thread has one of its own while Silas works. */
const rowStatus = (field: HTMLElement) =>
  within(field.parentElement ?? document.body).getByRole('status')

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
  document.documentElement.removeAttribute('style')
})

describe('matching', () => {
  it('ranks name prefix, name substring, description prefix, then description substring', () => {
    expect(matching(COMMANDS, '/glo').map((c) => c.command)).toEqual(['glow', 'aglow', 'zap'])
    expect(matching(COMMANDS, '/says').map((c) => c.command)).toEqual(['aglow'])
    expect(matching(COMMANDS, '  ')).toEqual([])
    expect(matching(COMMANDS, '/')).toEqual(COMMANDS)
  })

  it('matches by description only while the line is one word, then by name only (#1071)', () => {
    // One word: a description is for browsing.
    expect(matching(COMMANDS, '/zaps').map((c) => c.command)).toEqual(['zap'])
    expect(matching(COMMANDS, ' /says ').map((c) => c.command)).toEqual(['aglow'])
    // A second word: only a name matches, with or without what follows.
    expect(matching(COMMANDS, '/says hi')).toEqual([])
    expect(matching(COMMANDS, '/zaps the attic at six')).toEqual([])
    expect(matching(COMMANDS, '/glo dim 2').map((c) => c.command)).toEqual(['glow', 'aglow'])
    expect(matching(COMMANDS, '/zap twice').map((c) => c.command)).toEqual(['zap'])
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
    // The list opens above the row: the row as it is, and the list's own height on its plate.
    // Where that goes (never over the strip, #1004) is the shell's to say.
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 100 + ABOVE_EDGE })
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

  it('leaves the Escape of an input method composition to it (UG-4)', () => {
    const t = show()
    type(t.field, 'Zorbulon')
    fireEvent.keyDown(t.field, { key: 'Escape', isComposing: true })
    expect(t.asked).not.toContain('close')
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(t.asked).toContain('close')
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
    fireEvent.mouseMove(second, { screenX: 300, screenY: 700 })
    fireEvent.mouseMove(second, { screenX: 301, screenY: 700 })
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

  it('keeps the first match picked when the list opens under a still mouse (#988)', async () => {
    const t = show()
    // A click into the field, and the mouse left where it was.
    fireEvent.mouseDown(t.field, { screenX: 400, screenY: 900 })
    type(t.field, '/glo')
    const list = await screen.findByRole('list', { name: 'Matching commands' })
    const items = within(list).getAllByRole('listitem')
    const [first, , third] = items
    if (first === undefined || third === undefined) throw new Error('no rows')
    // The window grew upward: the browser reports a move over the third row, at the same
    // screen position.
    fireEvent.mouseMove(third, { screenX: 400, screenY: 900, clientX: 40, clientY: 60 })
    expect(first.getAttribute('aria-current')).toBe('true')
    expect(third.getAttribute('aria-current')).toBe('false')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await waitFor(() => {
      expect(t.calls).toEqual([{ path: '/v1/commands/run', body: { command: 'glow', arg: '' } }])
    })
    // A mouse that really moves picks the row it is on.
    type(t.field, '/glo')
    const again = within(await screen.findByRole('list', { name: 'Matching commands' }))
    const row = again.getAllByRole('listitem')[2]
    if (row === undefined) throw new Error('no third row')
    fireEvent.mouseMove(row, { screenX: 404, screenY: 897 })
    expect(row.getAttribute('aria-current')).toBe('true')
  })

  it('runs nothing for a sentence whose first word is only in a description (#1071)', async () => {
    const t = show()
    type(t.field, '/')
    await screen.findByRole('list', { name: 'Matching commands' })
    // "zaps" is in a description and no name: one word lists it, a second word lists nothing.
    type(t.field, '/zaps')
    expect(screen.getByRole('list', { name: 'Matching commands' }).textContent).toContain('/zap')
    type(t.field, '/zaps the attic at six')
    expect(screen.queryByRole('list', { name: 'Matching commands' })).toBeNull()
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText(NO_MATCH)).toBeTruthy()
    expect(t.calls).toEqual([])
    expect(t.field.value).toBe('/zaps the attic at six')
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
    expect(rowStatus(t.field).textContent).toBe('Silas is working…')
    expect(t.field.readOnly).toBe(true)
    expect(await screen.findByText('Purple, mostly.')).toBeTruthy()
    expect(screen.getByText('Silas · $0.0021')).toBeTruthy()
    expect(t.calls).toEqual([
      { path: '/v1/commands/plan', body: { text: 'glows the day was fine' } },
    ])
    expect(t.field.value).toBe('')
    expect(t.field.readOnly).toBe(false)
    // The line and the answer are the thread's first two entries.
    const said = within(screen.getByRole('log')).getAllByRole('article')
    expect(said.map((e) => e.textContent)).toEqual([
      'glows the day was fine',
      'Purple, mostly.Silas · $0.0021',
    ])
    // Escape closes the chat and gives the keyboard back; the thread is kept.
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(screen.queryByText('Purple, mostly.')).toBeNull()
    expect(t.asked.slice(-2)).toEqual(['close', null])
    fireEvent.click(screen.getByRole('button', { name: 'Chat' }))
    expect(screen.getByText('Purple, mostly.')).toBeTruthy()
    expect(t.calls).toHaveLength(1)
  })

  it('names the portals Silas is reading while the turn runs, then shows the answer (#1070)', async () => {
    let answer: (r: Response) => void = () => undefined
    const t = show({
      plan: () => new Promise<Response>((done) => (answer = done)),
      progress: { running: true, portals: ['Example Portal', 'Example Lab'] },
    })
    type(t.field, 'how bright was it')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(rowStatus(t.field).textContent).toBe('Silas is working…')
    await waitFor(() => {
      expect(rowStatus(t.field).textContent).toBe(
        'Silas is working: Example Portal and Example Lab…',
      )
    })
    answer(json({ text: 'Purple, mostly.', usd: 0.0021, plan: null }))
    expect(await screen.findByText('Purple, mostly.')).toBeTruthy()
    expect(screen.queryByRole('status')).toBeNull()
    // The progress reads are never part of what the row sent.
    expect(t.calls).toEqual([{ path: '/v1/commands/plan', body: { text: 'how bright was it' } }])
  })

  it('grows from one line to six, then scrolls, and asks its window for the room', () => {
    const t = show()
    const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${String(i)}`).join('\n')
    expect(t.field.style.height).toBe(`${String(LINE_H + 12)}px`)
    type(t.field, lines(3))
    expect(t.field.style.height).toBe(`${String(3 * LINE_H + 12)}px`)
    expect(t.field.style.overflowY).toBe('hidden')
    // The row grows by the field's two more lines, with nothing above it.
    expect(t.asked.at(-1)).toEqual({ row: ROW_H + 2 * LINE_H, above: 0 })
    type(t.field, lines(MAX_LINES))
    expect(t.field.style.height).toBe(`${String(MAX_LINES * LINE_H + 12)}px`)
    expect(t.field.style.overflowY).toBe('hidden')
    // A seventh line and a twentieth leave it at six, scrolling.
    for (const n of [MAX_LINES + 1, 20]) {
      type(t.field, lines(n))
      expect(t.field.style.height).toBe(`${String(MAX_LINES * LINE_H + 12)}px`)
      expect(t.field.style.overflowY).toBe('auto')
    }
    expect(t.asked.at(-1)).toEqual({ row: ROW_H + (MAX_LINES - 1) * LINE_H, above: 0 })
    type(t.field, '')
    expect(t.asked.at(-1)).toBeNull()
  })

  it("closes a command's reply, note and error with the mouse, and leaves the line (#991)", async () => {
    const close = () => {
      const button = screen.getByRole('button', { name: 'Close' })
      expect(button.title).toBe('Close (Esc)')
      fireEvent.click(button)
    }
    // A reply: the run worked, so the line was already gone.
    const t = show()
    type(t.field, '/glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await screen.findByText('Glowing')
    close()
    expect(screen.queryByText('Glowing')).toBeNull()
    expect(t.field.value).toBe('')
    // A note: the line no command matches stays as typed.
    type(t.field, '/blorp')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await screen.findByText(NO_MATCH)
    close()
    expect(screen.queryByText(NO_MATCH)).toBeNull()
    expect(t.field.value).toBe('/blorp')
    // The mouse gives the keyboard nowhere: only Escape asks the shell to.
    expect(t.asked).not.toContain('close')
    cleanup()
    // An error: the failed line stays.
    const e = show({
      command: () => json({ error: 'off', message: 'The Example Portal portal is off.' }, 409),
    })
    type(e.field, '/glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(e.field, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toBe('The Example Portal portal is off.')
    close()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(e.field.value).toBe('/glow 3')
    expect(e.asked).not.toContain('close')
  })

  it('folds a three-line draft to one line without the keyboard, and opens it again (#991)', () => {
    const t = show()
    type(t.field, 'one\ntwo\nthree')
    expect(t.asked.at(-1)).toEqual({ row: ROW_H + 2 * LINE_H, above: 0 })
    // The owner went to another app: one line, the row alone, and nothing typed is lost.
    fireEvent.blur(window)
    expect(t.asked.at(-1)).toBeNull()
    expect(t.field.style.height).toBe(`${String(LINE_H + 12)}px`)
    expect(t.field.value).toBe('one\ntwo\nthree')
    // Back with the keyboard: its full height again.
    fireEvent.focus(window)
    expect(t.asked.at(-1)).toEqual({ row: ROW_H + 2 * LINE_H, above: 0 })
    expect(t.field.style.height).toBe(`${String(3 * LINE_H + 12)}px`)
    // A one-line draft has nothing to fold.
    type(t.field, 'one line')
    fireEvent.blur(window)
    expect(t.field.style.height).toBe(`${String(LINE_H + 12)}px`)
  })

  it('empties the field as the line joins the thread, while the turn still runs (#1350)', async () => {
    let answer: (r: Response) => void = () => undefined
    const t = show({ plan: () => new Promise<Response>((done) => (answer = done)) })
    type(t.field, 'add milk to the list')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    // The line went up into the thread: the field is empty, and held until the answer.
    const said = () => within(screen.getByRole('log')).getAllByRole('article')
    expect(said().map((e) => e.textContent)).toEqual(['add milk to the list'])
    expect(t.field.value).toBe('')
    expect(t.field.readOnly).toBe(true)
    answer(json({ text: 'Milk is on the list.', usd: 0.001, plan: null }))
    expect(await screen.findByText('Milk is on the list.')).toBeTruthy()
    expect(t.field.value).toBe('')
    expect(t.field.readOnly).toBe(false)
    expect(said()).toHaveLength(2)
  })

  it('puts the line back in the field after a failure and takes it out of the thread (#1350)', async () => {
    let answer: (r: Response) => void = () => undefined
    const t = show({ plan: () => new Promise<Response>((done) => (answer = done)) })
    type(t.field, 'a long day, typed once')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(t.field.value).toBe('')
    expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(1)
    answer(json({ error: 'ai_cap_reached', message: 'The daily AI cap is reached.' }, 429))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('The daily AI cap is reached.')
    // The same line is back in the field, so nothing typed is lost, and the field is free again.
    expect(t.field.value).toBe('a long day, typed once')
    expect(t.field.readOnly).toBe(false)
    // The thread never keeps a turn that did not happen.
    expect(within(screen.getByRole('log')).queryAllByRole('article')).toEqual([])
  })

  it("keeps a slash command's line in the field until the command worked (#1350)", async () => {
    let answer: (r: Response) => void = () => undefined
    const t = show({ command: () => new Promise<Response>((done) => (answer = done)) })
    type(t.field, '/glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    // While the command runs its line stays, held, and nothing joins a thread.
    expect(t.field.value).toBe('/glow 3')
    expect(t.field.readOnly).toBe(true)
    expect(screen.queryByRole('log')).toBeNull()
    answer(json({ text: 'Glowing at three.', buttons: [], photo: null }))
    expect(await screen.findByText('Glowing at three.')).toBeTruthy()
    expect(t.field.value).toBe('')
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

  it('lays its row out at any width the console has, open or grown: none is fixed (#1295)', async () => {
    // The shell sizes the window to the console's width, three columns open and more grown; the
    // page never assumes one. The field takes what is left beside the status and the Chat
    // control, which keep their own size.
    const css = await readFile(join(import.meta.dirname, 'Bar.module.css'), 'utf8')
    const rule = (name: string) => new RegExp(`\\n\\.${name} \\{([^}]*)\\}`).exec(css)?.[1] ?? ''
    for (const name of ['bar', 'row', 'field', 'status', 'above']) {
      expect(rule(name), name).not.toBe('')
      expect(rule(name), name).not.toMatch(/(^|[\s;])(max-)?width:/)
    }
    expect(rule('field')).toMatch(/\bflex: 1;/)
    expect(rule('field')).toMatch(/\bmin-width: 0;/)
    expect(rule('status')).toMatch(/\bflex: none;/)
    const page = await readFile(join(import.meta.dirname, '..', '..', 'bar.html'), 'utf8')
    expect(page).not.toMatch(/\bwidth:/)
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

describe("Silas's plan in the chat (#976, #1001)", () => {
  it('draws three ticked boxes under two portal names, with every input field shown', async () => {
    const t = await planned()
    // The read-back is Silas's answer in the thread; the panel is the list alone.
    expect(within(screen.getByRole('log')).getByText('Three entries are on the list.')).toBeTruthy()
    expect(within(t.plan).queryByText('Three entries are on the list.')).toBeNull()
    // Each item shows its number on the list, so "the second one" names something.
    expect(
      [...t.plan.querySelectorAll('label > span:first-of-type')].map((n) => n.textContent),
    ).toEqual(['1', '3', '2'])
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
    // One blue Save, plainly named while every box is ticked, last in the row after Cancel; what
    // stands and until when is beside them. The turn's cost is under Silas's answer, not here.
    const save = screen.getByRole('button', { name: 'Save' })
    expect(save.title).toBe('Save (Ctrl+Enter)')
    expect(save.previousElementSibling?.textContent).toBe('Cancel')
    expect(t.plan.textContent).toContain(
      `Nothing is saved yet · waits until ${clock(PLAN.plan.expires)}`,
    )
    expect(t.plan.textContent).not.toContain('$')
    expect(within(screen.getByRole('log')).getByText('Silas · $0.01')).toBeTruthy()
    // Nothing was saved yet. The line is in the thread now, so the field is free for the next.
    expect(t.calls).toEqual([{ path: '/v1/commands/plan', body: { text: LINE } }])
    expect(t.field.value).toBe('')
    // Enter on the empty field asks nothing more.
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
    // With one left out the button says how many of the list it saves.
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 of 3' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1, 3] } })
    })
    // Its results show in the thread, and the pinned panel goes.
    const saved = await screen.findByRole('region', { name: 'What was saved' })
    expect(screen.getByRole('log').contains(saved)).toBe(true)
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(within(saved).getByText('Done')).toBeTruthy()
    expect(within(saved).getByText('The Example Portal portal is off.').dataset.tone).toBe('bad')
    expect(within(saved).getByText(LEFT_OUT)).toBeTruthy()
    expect(within(saved).getByRole('status').textContent).toBe('Saved 1 · 1 failed · 1 left out')
    // Saved: each box gives way to a mark for how its item went, and there is no second Save.
    expect(within(saved).queryAllByRole('checkbox')).toEqual([])
    expect(
      [...saved.querySelectorAll('label > span:first-of-type')].map((m) => [
        m.textContent,
        (m as HTMLElement).dataset.tone,
      ]),
    ).toEqual([
      [RESULT_MARKS.done, 'done'],
      [RESULT_MARKS.bad, 'bad'],
      [RESULT_MARKS.left, 'left'],
    ])
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()
  })

  it('saves on Ctrl+Enter while the field is empty', async () => {
    const t = await planned()
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1, 2, 3] } })
    })
    const saved = await screen.findByRole('region', { name: 'What was saved' })
    expect(within(saved).getAllByText('Done')).toHaveLength(3)
    // Everything saved: one word, no count.
    expect(within(saved).getByRole('status').textContent).toBe('Saved')
    expect(t.calls).toHaveLength(2)
  })

  it('turns Save off with nothing ticked, keeps the plan on Escape, and ends it on Cancel', async () => {
    const t = await planned()
    for (const b of t.boxes()) fireEvent.click(b)
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save' })
    expect(save.disabled).toBe(true)
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    expect(t.calls).toHaveLength(1)
    // Escape closes the chat and cancels nothing: the plan waits in core, and on the row.
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(t.asked).toContain('close')
    expect(t.calls).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Chat · 3 to save' }))
    // It comes back as it was left: nothing ticked.
    const plan = screen.getByRole('region', { name: 'Silas’s plan' })
    expect(
      within(plan)
        .getAllByRole<HTMLInputElement>('checkbox')
        .map((b) => b.checked),
    ).toEqual([false, false, false])
    // Cancel is the way to end it: core is told, and the thread says so.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/cancel', body: {} })
    })
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(screen.getByText('Cancelled. Nothing was saved.')).toBeTruthy()
  })

  it('keeps the plan, saying so, when core did not cancel it (UG-3)', async () => {
    const t = await planned({
      cancel: () => json({ error: 'internal', message: 'Core had a problem.' }, 500),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await within(t.plan).findByRole('alert')).toHaveProperty(
      'textContent',
      'Not cancelled: Core had a problem.',
    )
    expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/cancel', body: {} })
    expect(screen.getByRole('region', { name: 'Silas’s plan' })).toBe(t.plan)
    expect(t.boxes().map((b) => b.checked)).toEqual([true, true, true])
    expect(screen.queryByText('Cancelled. Nothing was saved.')).toBeNull()
  })

  it('saves nothing while a Cancel waits on core', async () => {
    let answer: (res: Response) => void = () => undefined
    const t = await planned({ cancel: () => new Promise<Response>((done) => (answer = done)) })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/cancel', body: {} })
    })
    const sent = t.calls.length
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    fireEvent.click(within(t.plan).getByRole('button', { name: 'Save' }))
    expect(t.calls).toHaveLength(sent)
    answer(json({ cancelled: true }))
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    })
  })

  it('sends a correction typed under a plan to Silas on Ctrl+Enter, and never saves the old plan', async () => {
    const t = await planned()
    type(t.field, 'Make the glow five, not three.')
    // The plan stays while the owner types on.
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    // The field is empty while Silas answers (#1350): a second Ctrl+Enter meanwhile saves nothing.
    expect(t.field.value).toBe('')
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({
        path: '/v1/commands/plan',
        body: { text: 'Make the glow five, not three.' },
      })
    })
    // The plan was neither run nor ended: core answers the list as it stands after the turn.
    expect(t.calls.map((c) => c.path)).toEqual(['/v1/commands/plan', '/v1/commands/plan'])
  })

  it('shows a command’s reply in the chat’s place, and keeps the chat and its plan', async () => {
    const t = await planned()
    type(t.field, '/glow 2')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText('Glowing')).toBeTruthy()
    // The plan is not ended, and the reply is no part of the thread.
    expect(t.calls.map((c) => c.path)).toEqual(['/v1/commands/plan', '/v1/commands/run'])
    expect(screen.queryByRole('log')).toBeNull()
    // Typing on puts the reply away, and the chat is back with its plan.
    type(t.field, 'and')
    expect(screen.queryByText('Glowing')).toBeNull()
    expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
  })

  it('says so for a plan that is gone, shows no item as done, and lets it be closed', async () => {
    const t = await planned({
      run: () => json({ error: 'not_pending', message: 'That plan was already saved.' }, 409),
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await within(t.plan).findByText(GONE_LINE)).toBeTruthy()
    expect(within(t.plan).queryByText('Done')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Save/ })).toBeNull()
    expect(t.boxes().every((b) => b.disabled)).toBe(true)
    // Closing it takes the panel off; the thread stays, and nothing more is asked of core.
    fireEvent.click(within(t.plan).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(2)
    expect(t.calls.filter((c) => c.path === '/v1/commands/plan')).toHaveLength(1)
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
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/7/run', body: { keep: [1] } })
    })
  })

  it('sends a ticked "Without asking" box in the Save’s ok, and only then (#1353)', async () => {
    const need =
      'Saved switched off: "Set the glow" is set to ask. Set it to Auto on the Example Portal page in the hub.'
    const t = await planned({
      plan: () =>
        json({
          text: 'It is on the list.',
          usd: 0.004,
          plan: {
            id: 7,
            expires: '2030-01-01T10:10:00.000Z',
            items: [
              {
                n: 1,
                portal: 'assistant',
                portalName: 'Silas',
                action: 'assistant.automations',
                label: 'See, switch and make automations',
                input: { action: 'save', title: 'Glow by itself', spec: '{}' },
                show: {
                  title: 'New automation: Glow by itself',
                  whole: true,
                  lines: [
                    'When: a synthetic room’s glow goes on or off',
                    'Then: set the glow',
                    need,
                  ],
                  okBox: {
                    text: 'Without asking: this automation may set the glow by itself.',
                    hides: [need],
                  },
                },
              },
            ],
          },
        }),
    })
    const box = within(t.plan).getByRole('checkbox', { name: /Without asking/ })
    // Never ticked for the owner; ticking it hides the line it makes untrue.
    expect((box as HTMLInputElement).checked).toBe(false)
    expect(within(t.plan).getByText(need)).toBeTruthy()
    fireEvent.click(box)
    expect(within(t.plan).queryByText(need)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({
        path: '/v1/commands/plan/7/run',
        body: { keep: [1], ok: [1] },
      })
    })
  })

  it('says in words what an item changes, above the input that runs (#992, #293, #1054)', async () => {
    const item = (n: number, more: object) => ({
      n,
      portal: 'assistant',
      portalName: 'Silas',
      action: 'assistant.example',
      label: `Change ${String(n)}`,
      ...more,
    })
    const t = await planned({
      plan: () =>
        json({
          text: 'Three are on the list.',
          usd: 0.004,
          plan: {
            id: 8,
            expires: '2030-01-01T10:10:00.000Z',
            items: [
              // A portal's own line for an input that is only an id.
              item(1, { input: { id: 'g1' }, line: 'Feed the blorp' }),
              // Core's words for a rule's change.
              item(2, {
                input: { action: 'edit', id: '2', text: 'Keep it bright.' },
                show: { lines: ['Change rule 2: Keep it dim. → Keep it bright.'] },
              }),
              // And for an automation that can't be saved as it stands.
              item(3, {
                input: { action: 'save', title: 'Glow at dawn', spec: '{}' },
                show: { lines: [], problem: 'Can’t be saved: spec.trigger: Required' },
              }),
              // A line that says all its input holds stands alone (#1117).
              item(4, { input: { item: 'Food A' }, line: 'Tick Food A', covers: true }),
              // One that may come from text the owner didn't type (#306): marked, rows shown,
              // and an invisible "tag" letter in its input written out.
              item(5, {
                input: { item: 'Food B\u{E0041}' },
                line: 'Tick Food B',
                covers: true,
                outside: true,
              }),
            ],
          },
        }),
    })
    const [first, second, third, fourth, fifth] = within(t.plan)
      .getAllByRole('checkbox')
      .flatMap((box): HTMLElement[] => {
        const row = box.closest('div')
        return row === null ? [] : [row]
      })
    // The line comes before the rows, and the rows stay: they are what runs.
    expect(first?.textContent).toMatch(/Feed the blorp.*id:.*g1/)
    expect(second?.textContent).toMatch(/Change rule 2: Keep it dim\. → Keep it bright\..*text:/)
    expect(third?.textContent).toContain('Glow at dawn')
    expect(fourth?.textContent).toContain('Tick Food A')
    expect(fourth?.textContent).not.toContain('item:')
    expect(fourth?.textContent).not.toContain(OUTSIDE_MARK)
    expect(fifth?.textContent).toMatch(/Tick Food B.*may come from text you didn't type.*item:/)
    expect(fifth?.textContent).toContain(String.raw`Food B\u{e0041}`)
    expect(within(third ?? t.plan).getByRole('alert').textContent).toBe(
      'Can’t be saved: spec.trigger: Required',
    )
  })
})

/** A plan as core answers it, with these items of PLAN's. */
const listOf = (id: number, ...ns: number[]) => ({
  id,
  expires: '2030-01-01T10:10:00.000Z',
  items: ns.map((n) => {
    const item = PLAN.plan.items[n - 1] ?? PLAN.plan.items[0]
    return { ...item, n }
  }),
})

describe('the chat above the prompt (#1001)', () => {
  it('shows three turns as six entries in order, and scrolls a new answer into view', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollTop', 'set')
    const answers = ['One.', 'Two.', 'Three.']
    const t = show({ plan: () => json({ text: answers.shift(), usd: 0.001, plan: null }) })
    for (const [i, said] of ['first', 'second', 'third'].entries()) {
      const before = scrolled.mock.calls.length
      type(t.field, said)
      fireEvent.keyDown(t.field, { key: 'Enter' })
      // The line is in the thread at once, while Silas works.
      expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(2 * i + 1)
      await screen.findByText(['One.', 'Two.', 'Three.'][i] ?? '')
      // The newest entry is brought into view: the thread scrolls to its end.
      expect(scrolled.mock.calls.length).toBeGreaterThan(before)
      expect(scrolled.mock.calls.at(-1)).toEqual([100])
    }
    const entries = within(screen.getByRole('log')).getAllByRole('article')
    expect(entries.map((e) => [e.getAttribute('aria-label'), e.textContent])).toEqual([
      ['You', 'first'],
      ['Silas', 'One.Silas · $0.0010'],
      ['You', 'second'],
      ['Silas', 'Two.Silas · $0.0010'],
      ['You', 'third'],
      ['Silas', 'Three.Silas · $0.0010'],
    ])
    // The chat stays open while the owner types the next line, and when the window loses the
    // focus: only its close control and Escape close it.
    type(t.field, 'and a fourth')
    fireEvent.blur(t.field)
    fireEvent.blur(window)
    expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(6)
  })

  it('keeps the open plan pinned across two turns, as core answers it after each', async () => {
    const turns = [
      { text: 'Three are on the list.', usd: 0.01, plan: listOf(7, 1, 2, 3) },
      // The second was taken out by talking, and a fourth asked for: a new list, a new id.
      { text: 'Two is off, and a fourth is on.', usd: 0.02, plan: listOf(8, 1, 3, 4) },
    ]
    const t = show({ plan: () => json(turns.shift()) })
    type(t.field, LINE)
    fireEvent.keyDown(t.field, { key: 'Enter' })
    const pinned = () => screen.getByRole('region', { name: 'Silas’s plan' })
    await screen.findByRole('region', { name: 'Silas’s plan' })
    const numbers = () =>
      [...pinned().querySelectorAll('label')].map((l) => [
        l.querySelector('span')?.textContent,
        l.querySelector('input')?.checked,
      ])
    expect(numbers()).toEqual([
      ['1', true],
      ['3', true],
      ['2', true],
    ])
    // The owner leaves the third out by hand, then talks on.
    const third = within(pinned()).getAllByRole('checkbox')[1]
    if (third === undefined) throw new Error('no third box')
    fireEvent.click(third)
    type(t.field, 'Leave the second one out, and add a fourth.')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await screen.findByText('Two is off, and a fourth is on.')
    // Still one panel, under the thread: the list as core holds it now. What was unticked stays
    // unticked, and the new item starts ticked.
    expect(screen.getAllByRole('region', { name: 'Silas’s plan' })).toHaveLength(1)
    expect(numbers()).toEqual([
      ['1', true],
      ['3', false],
      ['4', true],
    ])
    expect(within(screen.getByRole('log')).getAllByRole('article')).toHaveLength(4)
    // One Save for the list that stands, which says what it leaves out.
    fireEvent.click(screen.getByRole('button', { name: 'Save 2 of 3' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/plan/8/run', body: { keep: [1, 4] } })
    })
  })

  it('reads the thread from core, so closing, opening and reloading show the same', async () => {
    const chat = {
      turns: [
        { who: 'owner', at: '2030-01-01T09:40:00.000Z', text: 'The zorbulon hummed all morning.' },
        { who: 'silas', at: '2030-01-01T09:40:00.000Z', text: 'A quiet morning, then.' },
        { who: 'core', at: '2030-01-01T09:41:00.000Z', text: 'Saved: Save a note: saved' },
        { who: 'owner', at: '2030-01-01T09:42:00.000Z', text: 'Glow at three.' },
        { who: 'silas', at: '2030-01-01T09:42:00.000Z', text: 'Glow at three is on the list.' },
      ],
      plan: listOf(9, 3),
    }
    const texts = () =>
      within(screen.getByRole('log'))
        .getAllByRole('article')
        .map((e) => e.textContent)
    const open = async () => {
      // The window opens as the row alone, with the chat one press away.
      fireEvent.click(await screen.findByRole('button', { name: 'Chat · 1 to save' }))
      return texts()
    }
    const t = show({ chat })
    expect(screen.queryByRole('log')).toBeNull()
    const first = await open()
    expect(first).toEqual(chat.turns.map((e) => e.text))
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    // The close control closes it with the mouse alone, and takes the keyboard nowhere.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('log')).toBeNull()
    expect(t.asked).not.toContain('close')
    expect(await open()).toEqual(first)
    // A reload: the page kept nothing, and core answers the same thread and plan.
    cleanup()
    show({ chat })
    expect(await open()).toEqual(first)
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    expect(window.localStorage.length + window.sessionStorage.length).toBe(0)
    expect(t.calls).toEqual([])
  })

  it('shows "Silas is working…" at the thread’s foot while a turn runs, until the answer (#1069)', async () => {
    let answer: (r: Response) => void = () => undefined
    const t = show({ plan: () => new Promise<Response>((done) => (answer = done)) })
    type(t.field, 'add milk to the list')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    // Under the owner's line, the thread's last; the row keeps its own status.
    const log = screen.getByRole('log')
    const working = within(log).getByRole('status')
    expect(working.textContent).toBe(WORKING)
    expect(log.lastElementChild).toBe(working)
    expect(working.previousElementSibling?.textContent).toBe('add milk to the list')
    expect(rowStatus(t.field).textContent).toBe(WORKING)
    // The answer takes its place.
    answer(json({ text: 'Milk is on the list.', usd: 0.001, plan: null }))
    expect(await within(log).findByText('Milk is on the list.')).toBeTruthy()
    expect(within(log).queryByRole('status')).toBeNull()
    expect(log.lastElementChild?.getAttribute('aria-label')).toBe('Silas')
  })

  it('keeps the chat open and empty on "New chat", after one confirm when a plan is open (#1069)', async () => {
    const t = await planned()
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    // A list waits: nothing is forgotten until the owner says so.
    expect(screen.getByText(NEW_CHAT_ASK)).toBeTruthy()
    expect(t.calls).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }))
    expect(screen.queryByText(NEW_CHAT_ASK)).toBeNull()
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    const yes = screen.getByRole('button', { name: 'Yes, new chat' })
    yes.focus()
    fireEvent.click(yes)
    // Core forgets the chat and cancels the plan in one call.
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({ path: '/v1/commands/chat/reset', body: {} })
    })
    // The chat is still shown, empty but for one quiet line, and the keyboard is in the field.
    const log = await within(screen.getByRole('region', { name: 'Chat with Silas' })).findByRole(
      'log',
    )
    await within(log).findByText(NEW_CHAT_LINE)
    expect(within(log).queryAllByRole('article')).toEqual([])
    expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    expect(document.activeElement).toBe(t.field)
    // The empty chat keeps its place above the row (#1028), and has nothing to forget.
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: CHAT_MIN })
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'New chat' }).disabled).toBe(true)
    // The next line lands in that same thread, in place of the quiet line.
    type(t.field, 'a new day')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(screen.getByRole('log')).toBe(log)
    expect(
      within(log)
        .getAllByRole('article')
        .map((e) => e.textContent),
    ).toEqual(['a new day'])
    expect(within(log).queryByText(NEW_CHAT_LINE)).toBeNull()
    // With no plan waiting it asks nothing first.
    await screen.findByRole('region', { name: 'Silas’s plan' })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    // The plan goes once core has cancelled it (UG-3).
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Silas’s plan' })).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.queryByText(NEW_CHAT_ASK)).toBeNull()
    await waitFor(() => {
      expect(t.calls.filter((c) => c.path === '/v1/commands/chat/reset')).toHaveLength(2)
    })
    await within(log).findByText(NEW_CHAT_LINE)
    // Closing an empty chat leaves the row alone, with no Chat control.
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(screen.queryByRole('log')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Chat/ })).toBeNull()
  })

  it('has a place: at least its set height, and the whole room while the console is open (#1028)', async () => {
    const t = show()
    type(t.field, 'one line')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    // A chat of one line, while Silas works and once he answered: its set height, not its text's.
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: CHAT_MIN })
    await screen.findByText('Purple, mostly.')
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: CHAT_MIN })
    // The shell says the console is open, and how much room the pane has: the chat takes it all.
    await shellSays({ open: '1', room: '588px' })
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 588 })
    // The command list keeps its content's height there.
    type(t.field, '/gl')
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 100 + ABOVE_EDGE })
    type(t.field, '')
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 588 })
    // Closed again, a thread taller than the set height grows with it, up to the room there is.
    vi.spyOn(HTMLDivElement.prototype, 'scrollHeight', 'get').mockReturnValue(400)
    await shellSays({ open: '0', room: '900px' })
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 400 + ABOVE_EDGE })
    await shellSays({ open: '0', room: '300px' })
    expect(t.asked.at(-1)).toEqual({ row: ROW_H, above: 300 })
  })
})

describe('the weekly report in the chat (#147)', () => {
  const BRIEF = 'A zorbulon week, in brief.'
  const turn = { who: 'owner', at: '2030-01-05T10:00:00.000Z', text: 'The blorp glowed.' }
  const articles = () =>
    within(screen.getByRole('log'))
      .getAllByRole('article')
      .map((e) => e.textContent)
  const focusWindow = () => {
    fireEvent(window, new FocusEvent('focus'))
  }

  it('says "Chat · weekly report" while unread, opens the chat when the window gets the keyboard, and marks it read', async () => {
    const brief = { unread: true, at: '2030-01-06T18:00:00.000Z', text: BRIEF }
    const t = show({ chat: { turns: [turn], plan: null }, brief })
    await screen.findByRole('button', { name: BRIEF_LABEL })
    // Its coming alone opens nothing and marks nothing.
    expect(screen.queryByRole('log')).toBeNull()
    expect(t.calls).toEqual([])
    // The strip's ticker gives the window the keyboard: the chat opens, the brief at its foot.
    focusWindow()
    await screen.findByRole('log')
    expect(articles()).toEqual([turn.text, BRIEF])
    await waitFor(() => {
      expect(t.calls).toEqual([{ path: '/v1/commands/brief/read', body: {} }])
    })
    // Read: the row says Chat again, and the keyboard alone opens nothing, also once the ask
    // it starts has come back.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await screen.findByRole('button', { name: 'Chat' })
    const asked = t.briefAsks()
    focusWindow()
    await waitFor(() => {
      expect(t.briefAsks()).toBeGreaterThan(asked)
    })
    await new Promise((settled) => setTimeout(settled, 50))
    expect(screen.queryByRole('log')).toBeNull()
    expect(t.calls).toHaveLength(1)
  })

  it('opens a brief that came since the last minute’s ask when the window gets the keyboard', async () => {
    const mock: Mock = {
      chat: { turns: [turn], plan: null },
      brief: { unread: false, at: null, text: null },
    }
    show(mock)
    await screen.findByRole('button', { name: 'Chat' })
    // The brief comes between two of the row's asks; the strip's control gives the keyboard.
    mock.brief = { unread: true, at: '2030-01-06T18:00:00.000Z', text: BRIEF }
    focusWindow()
    await screen.findByRole('log')
    await waitFor(() => {
      expect(articles()).toEqual([turn.text, BRIEF])
    })
  })

  it('marks the brief read again on the next read that still says unread, after a mark failed', async () => {
    const brief = { unread: true, at: '2030-01-06T18:00:00.000Z', text: BRIEF }
    let fails = 1
    const t = show({
      chat: { turns: [turn], plan: null },
      brief,
      briefRead: () => (fails-- > 0 ? json({ error: 'Core is restarting.' }, 500) : undefined),
    })
    fireEvent.click(await screen.findByRole('button', { name: BRIEF_LABEL }))
    const mark = { path: '/v1/commands/brief/read', body: {} }
    await waitFor(() => {
      expect(t.calls).toEqual([mark])
    })
    // The chat stays open; the next read of the brief still says unread, so it is marked again.
    focusWindow()
    await waitFor(() => {
      expect(t.calls).toEqual([mark, mark])
    })
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    await screen.findByRole('button', { name: 'Chat' })
  })

  it('keeps a command’s reply that came while the focus’s ask for the brief was on its way', async () => {
    const mock: Mock = {
      chat: { turns: [turn], plan: null },
      brief: { unread: false, at: null, text: null },
    }
    const t = show(mock)
    await screen.findByRole('button', { name: 'Chat' })
    // The window gets the keyboard and asks for the brief, which is slow to answer.
    let answer: () => void = () => undefined
    mock.briefHeld = new Promise((done) => {
      answer = done
    })
    mock.brief = { unread: true, at: '2030-01-06T18:00:00.000Z', text: BRIEF }
    const asked = t.briefAsks()
    focusWindow()
    await waitFor(() => {
      expect(t.briefAsks()).toBeGreaterThan(asked)
    })
    // Meanwhile the owner runs a command and sees its reply.
    type(t.field, '/glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await screen.findByText('Glowing')
    // The brief answers unread after it: the reply stays, and the chat waits for the row.
    await act(async () => {
      answer()
      await new Promise((settled) => setTimeout(settled, 50))
    })
    expect(screen.getByText('Glowing')).toBeTruthy()
    expect(screen.queryByRole('log')).toBeNull()
  })

  it('shows a brief core already remembered once, and opens it from the row', async () => {
    const brief = { unread: true, at: '2030-01-06T18:00:00.000Z', text: BRIEF }
    const silas = { who: 'silas', at: brief.at, text: BRIEF }
    const t = show({ chat: { turns: [turn, silas], plan: null }, brief })
    fireEvent.click(await screen.findByRole('button', { name: BRIEF_LABEL }))
    expect(articles()).toEqual([turn.text, BRIEF])
    await waitFor(() => {
      expect(t.calls).toEqual([{ path: '/v1/commands/brief/read', body: {} }])
    })
  })
})
