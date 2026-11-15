// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CARD_NOTE, GlanceSlotsCard, STILL_NOTE } from './GlanceSlotsCard.tsx'

afterEach(cleanup)

type View = { portal: string; view: string } | null

/** A fake core with one synthetic portal and two views; it keeps the slots it's sent. */
function fakeCore() {
  const slots: { count: number; views: View[] } = { count: 3, views: [null, null, null] }
  const plugins = [{ id: 'zorbulon', name: 'Example Portal', widget: true }]
  const patches: unknown[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname
    const method = init?.method ?? 'GET'
    if (path === '/v1/plugins') return Promise.resolve(json({ plugins }))
    if (path === '/v1/layout') {
      const scene = {
        mode: 'scene',
        gate: { monitor: 'primary', corner: 'bottom-left', idleSize: 620, entryScale: 1.11 },
        belt: { limit: 6, order: [] },
        slots,
        focus: { open: 'click' },
      }
      const dock = { monitor: 'primary', edge: 'right', gap: 0 }
      return Promise.resolve(
        json({ widgets: [], dock, monitors: null, defaultClusters: {}, scene }),
      )
    }
    if (path.endsWith('/glance')) {
      const glance = [
        { id: 'next', label: 'Next chore', shape: 'due' },
        { id: 'picture', label: 'An invented picture', shape: 'still' },
        { id: 'switches', label: 'Zorbulon switches', shape: 'card' },
      ]
      return Promise.resolve(json({ portal: path.split('/')[3], glyph: 'generic', glance }))
    }
    if (path === '/v1/portals/zorbulon/glance/next') {
      const payload = { title: 'Polish the Zorbulon', at: null, state: 'Due' }
      const updatedAt = '2026-01-01T12:00:00.000Z'
      return Promise.resolve(
        json({
          shape: 'due',
          portal: 'zorbulon',
          view: 'next',
          state: 'ready',
          updatedAt,
          payload,
        }),
      )
    }
    if (path === '/v1/portals/zorbulon/glance/switches') {
      const answer = { shape: 'card', portal: 'zorbulon', view: 'switches', state: 'ready' }
      return Promise.resolve(
        json({ ...answer, updatedAt: '2026-01-01T12:00:00.000Z', payload: null }),
      )
    }
    if (path === '/v1/layout/scene/slots' && method === 'PATCH') {
      const body = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        views?: View[]
        count?: number
      }
      patches.push(body)
      if (body.views !== undefined) slots.views = body.views
      return Promise.resolve(json({ slots }))
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return { client, slots, plugins, patches }
}

function show(core: ReturnType<typeof fakeCore>) {
  render(
    <CoreProvider client={core.client}>
      <GlanceSlotsCard />
    </CoreProvider>,
  )
}
const row = (n: number) => screen.getByRole('listitem', { name: `Slot ${String(n)}` })

describe('the Glance slots card', () => {
  it('picks a view for slot 1 with its preview, and applies it', async () => {
    const core = fakeCore()
    show(core)
    await screen.findByRole('listitem', { name: 'Slot 3' })
    fireEvent.click(within(row(1)).getByRole('button', { name: 'Change' }))
    const picker = screen.getByRole('group', { name: 'Choose a view' })
    await within(picker).findByRole('option', { name: 'Example Portal' })
    fireEvent.change(within(picker).getByLabelText('Portal'), { target: { value: 'zorbulon' } })
    await within(picker).findByRole('option', { name: 'An invented picture' })
    fireEvent.change(within(picker).getByLabelText('View'), { target: { value: 'picture' } })
    expect(picker.textContent).toContain(STILL_NOTE)
    fireEvent.change(within(picker).getByLabelText('View'), { target: { value: 'next' } })
    const preview = await within(picker).findByRole('region', { name: 'Example Portal: Ready' })
    expect(preview.textContent).toContain('Polish the Zorbulon')
    expect(preview.style.width).toBe('356px')
    fireEvent.click(within(picker).getByRole('button', { name: 'Apply' }))
    await waitFor(() => {
      expect(row(1).textContent).toContain('Example Portal · Next chore')
    })
    expect(core.patches).toEqual([{ views: [{ portal: 'zorbulon', view: 'next' }, null, null] }])
    expect(screen.getByRole('status').textContent).toBe('Saved')
  })

  it('lists a card with its note, and previews it as a placeholder (ADR-0032)', async () => {
    show(fakeCore())
    await screen.findByRole('listitem', { name: 'Slot 3' })
    fireEvent.click(within(row(1)).getByRole('button', { name: 'Change' }))
    const picker = screen.getByRole('group', { name: 'Choose a view' })
    await within(picker).findByRole('option', { name: 'Example Portal' })
    fireEvent.change(within(picker).getByLabelText('Portal'), { target: { value: 'zorbulon' } })
    await within(picker).findByRole('option', { name: 'Zorbulon switches' })
    fireEvent.change(within(picker).getByLabelText('View'), { target: { value: 'switches' } })
    const preview = await within(picker).findByRole('region', { name: 'Example Portal: Ready' })
    expect(preview.textContent).toContain(CARD_NOTE)
    expect(preview.querySelector('button')).toBeNull()
  })

  it('reorders and clears, writing the whole list', async () => {
    const core = fakeCore()
    core.slots.views = [{ portal: 'zorbulon', view: 'next' }, null, null]
    show(core)
    await waitFor(() => {
      expect(row(1).textContent).toContain('Next chore')
    })
    fireEvent.click(screen.getByRole('button', { name: 'Move slot 1 down' }))
    await waitFor(() => {
      expect(row(2).textContent).toContain('Next chore')
    })
    fireEvent.click(within(row(2)).getByRole('button', { name: 'Clear' }))
    await waitFor(() => {
      expect(row(2).textContent).toContain('Empty')
    })
    expect(core.patches).toEqual([
      { views: [null, { portal: 'zorbulon', view: 'next' }, null] },
      { views: [null, null, null] },
    ])
  })

  it('a portal added to the plugin list changes no slot', async () => {
    const core = fakeCore()
    core.plugins.push({ id: 'quibble', name: 'Invented Portal', widget: true })
    show(core)
    await screen.findByRole('listitem', { name: 'Slot 3' })
    for (const n of [1, 2, 3]) expect(row(n).textContent).toContain('Empty')
    expect(core.patches).toEqual([])
  })
})
