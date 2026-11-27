// @vitest-environment jsdom
// The consent grid on the Settings page (#112) against an in-memory core: the grid comes from the
// route's answer, a cell turned off goes at once, one turned on waits for the owner's yes and then
// sends `confirm: true`, and Secrets have no switch.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ConsentCard } from './ConsentCard.tsx'

type Cells = Record<string, Record<string, boolean>>

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A core with four classes, one of them invented, and health switched off for Telegram. */
function fakeCore(opts: { missing?: boolean } = {}) {
  const classes = ['general', 'health', 'media', 'zorbium']
  const destinations = ['ai', 'telegram', 'exports']
  const all = (): Record<string, boolean> => ({ ai: true, telegram: true, exports: true })
  const defaults: Cells = {
    general: all(),
    health: all(),
    media: { ...all(), ai: false },
    zorbium: all(),
  }
  const grid: Cells = structuredClone(defaults)
  grid.health = { ...all(), telegram: false }
  const patches: unknown[] = []
  const view = () => ({ classes, destinations, grid, defaults })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (path !== '/v1/consent' || opts.missing === true) {
      return Promise.resolve(json({ error: 'not_found' }, 404))
    }
    if (init?.method === 'PATCH' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as {
        class: string
        destination: string
        allowed: boolean
        confirm?: boolean
      }
      patches.push(body)
      if (body.allowed && body.confirm !== true) {
        return Promise.resolve(json({ error: 'confirm_needed', message: 'Confirm first.' }, 409))
      }
      grid[body.class] = { ...grid[body.class], [body.destination]: body.allowed }
    }
    return Promise.resolve(json(view()))
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), patches }
}

const renderCard = (core: ReturnType<typeof fakeCore>) =>
  render(
    <CoreProvider client={core.client}>
      <ConsentCard />
    </CoreProvider>,
  )

const cell = (name: string) => screen.getByRole('switch', { name })

afterEach(cleanup)

describe('the consent grid', () => {
  it("draws the route's classes and destinations, marks a changed cell and fixes Secrets", async () => {
    renderCard(fakeCore())
    await screen.findByRole('switch', { name: 'Health to Telegram' })
    for (const col of ["Silas's AI", 'Telegram', 'Export folders']) {
      expect(screen.getByRole('columnheader', { name: col })).toBeTruthy()
    }
    // A class the page has no words for still gets its row, by itself.
    expect(screen.getByRole('rowheader', { name: 'Zorbium' })).toBeTruthy()
    expect(screen.getAllByRole('switch')).toHaveLength(12)
    expect(cell('Health to Telegram').getAttribute('aria-checked')).toBe('false')
    expect(cell('Media to your export folders').getAttribute('aria-checked')).toBe('true')
    // Media to the AI is off as it ships: no dot. Health to Telegram isn't: one dot.
    expect(screen.getAllByRole('img', { name: 'Changed from the default' })).toHaveLength(1)
    const secrets = screen.getByRole('rowheader', { name: /Secrets/ }).closest('tr') as HTMLElement
    expect(within(secrets).queryAllByRole('switch')).toHaveLength(0)
    expect(secrets.textContent).toContain('Never, anywhere')
  })

  it('turns a cell off at once, with one PATCH', async () => {
    const core = fakeCore()
    renderCard(core)
    fireEvent.click(await screen.findByRole('switch', { name: 'General to Telegram' }))
    await waitFor(() => {
      expect(cell('General to Telegram').getAttribute('aria-checked')).toBe('false')
    })
    expect(core.patches).toEqual([{ class: 'general', destination: 'telegram', allowed: false }])
    expect(screen.queryByRole('alertdialog')).toBeNull()
  })

  it('asks before turning a cell on, and sends confirm only on the yes', async () => {
    const core = fakeCore()
    renderCard(core)
    fireEvent.click(await screen.findByRole('switch', { name: 'Health to Telegram' }))
    const ask = screen.getByRole('alertdialog', {
      name: 'Health data will go to Telegram again.',
    })
    expect(core.patches).toEqual([])
    expect(cell('Health to Telegram').getAttribute('aria-checked')).toBe('false')
    fireEvent.click(within(ask).getByRole('button', { name: 'Allow' }))
    await waitFor(() => {
      expect(cell('Health to Telegram').getAttribute('aria-checked')).toBe('true')
    })
    expect(core.patches).toEqual([
      { class: 'health', destination: 'telegram', allowed: true, confirm: true },
    ])
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(screen.queryAllByRole('img', { name: 'Changed from the default' })).toHaveLength(0)
  })

  it('sends nothing when the owner keeps it off', async () => {
    const core = fakeCore()
    renderCard(core)
    fireEvent.click(await screen.findByRole('switch', { name: "Media to Silas's AI" }))
    // Off as it ships, so not "again".
    const ask = screen.getByRole('alertdialog', { name: "Photos and clips will go to Silas's AI." })
    fireEvent.click(within(ask).getByRole('button', { name: 'Keep it off' }))
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(core.patches).toEqual([])
  })

  it('shows nothing on a core from before consent', async () => {
    const core = fakeCore({ missing: true })
    const { container } = renderCard(core)
    await waitFor(() => {
      expect(container.textContent).toBe('')
    })
  })
})
