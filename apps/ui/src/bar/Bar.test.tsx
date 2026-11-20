// @vitest-environment jsdom
// The command bar (#504) against a mock core: invented portals and words only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Bar, matching, NO_MATCH, type BarShell, type Command } from './Bar.tsx'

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

function mockCore() {
  const calls: { path: string; body: unknown }[] = []
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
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
    return Promise.resolve(json({ text: 'Purple, mostly.', usd: 0.0021, asks: 0 }))
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), calls }
}

function show() {
  const core = mockCore()
  const asked: string[] = []
  const shell: BarShell = {
    grow: (open) => asked.push(open ? 'open' : 'small'),
    close: () => asked.push('close'),
  }
  render(
    <CoreProvider client={core.client}>
      <Bar shell={shell} />
    </CoreProvider>,
  )
  return { ...core, asked, field: screen.getByRole('textbox', { name: 'Command' }) }
}

const type = (field: HTMLElement, value: string) => {
  fireEvent.change(field, { target: { value } })
}

afterEach(cleanup)

describe('matching', () => {
  it('ranks name prefix, name substring, description prefix, then description substring', () => {
    expect(matching(COMMANDS, '/glo').map((c) => c.command)).toEqual(['glow', 'aglow', 'zap'])
    expect(matching(COMMANDS, 'says hi').map((c) => c.command)).toEqual(['aglow'])
    expect(matching(COMMANDS, '  ')).toEqual([])
    expect(matching(COMMANDS, '/')).toEqual(COMMANDS)
  })
})

describe('the command bar', () => {
  it('lists matches as the owner types and runs the picked one on Enter, with the arg', async () => {
    const t = show()
    expect(t.field.getAttribute('placeholder')).toBe(
      'Type a command, or / to list them. Ctrl+Enter asks Silas',
    )
    type(t.field, 'glo  zorbulon')
    const list = await screen.findByRole('list', { name: 'Matching commands' })
    expect(list.textContent).toContain('Example Portal')
    // A row's description is cut to one line, so the whole of it is the row's tooltip (#882).
    expect(within(list).getAllByRole('listitem')[0]?.title).toBe('Glows the zorbulon.')
    expect(t.asked.at(-1)).toBe('open')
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

    // A reply's button runs its slash line.
    fireEvent.click(screen.getByRole('button', { name: 'Dim' }))
    await waitFor(() => {
      expect(t.calls.at(-1)).toEqual({
        path: '/v1/commands/run',
        body: { command: 'glow', arg: 'dim 2' },
      })
    })
  })

  it('lists every command on a bare slash, runs a clicked row and shows the line that ran (#831)', async () => {
    const t = show()
    type(t.field, '/')
    await screen.findByRole('list', { name: 'Matching commands' })
    // The commands have loaded: Enter on an empty field runs nothing and says nothing.
    type(t.field, '')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(screen.queryByText(NO_MATCH)).toBeNull()
    expect(screen.queryByText(/Loading the commands/)).toBeNull()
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
    expect((t.field as HTMLInputElement).value).toBe('/zap')
  })

  it('runs the line shown again on Enter under a reply, whatever the arrows did there', async () => {
    const t = show()
    type(t.field, 'glow 3')
    await screen.findByRole('list', { name: 'Matching commands' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText('Glowing')).toBeTruthy()
    // The list is hidden under the reply, so the arrows have no row to move to.
    fireEvent.keyDown(t.field, { key: 'ArrowDown' })
    fireEvent.keyDown(t.field, { key: 'Enter' })
    await waitFor(() => {
      expect(t.calls).toHaveLength(2)
    })
    expect(t.calls.map((c) => c.body)).toEqual([
      { command: 'glow', arg: '3' },
      { command: 'glow', arg: '3' },
    ])
  })

  it('asks Silas only on Ctrl+Enter, and Enter with no match says so', async () => {
    const t = show()
    // The list has loaded: a first word in no name or description matches nothing.
    type(t.field, 'glo')
    await screen.findByRole('list', { name: 'Matching commands' })
    type(t.field, 'blorp colour?')
    fireEvent.keyDown(t.field, { key: 'Enter' })
    expect(await screen.findByText(NO_MATCH)).toBeTruthy()
    expect(t.calls).toEqual([])
    fireEvent.keyDown(t.field, { key: 'Enter', ctrlKey: true })
    expect(await screen.findByText('Purple, mostly.')).toBeTruthy()
    expect(screen.getByText('Silas · $0.0021')).toBeTruthy()
    expect(t.calls).toEqual([{ path: '/v1/commands/ask', body: { text: 'blorp colour?' } }])
    fireEvent.keyDown(t.field, { key: 'Escape' })
    expect(t.asked.at(-1)).toBe('close')
  })
})
