// @vitest-environment jsdom
// A portal page's sections (#1498) against an in-memory core: "What Silas may do" lists the writes
// and folds the reads under their count, each still with its select, and a portal with no widget
// says so in the desktop section's one line. Invented portal and action names only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { DesktopSection, MaySection, type SectionProps } from './PortalSections.tsx'

afterEach(cleanup)

const PORTAL: SectionProps = {
  id: 'zorb-lamp',
  name: 'Example Lamp',
  running: true,
  on: true,
  widget: true,
  query: '',
}

const MASTER = {
  id: 'zorb-lamp',
  name: 'Example Lamp',
  wants: [],
  may: [
    { action: 'zorb-lamp.poke', may: 'ask', mutates: true, label: 'Poke the lamp' },
    { action: 'zorb-lamp.glow', may: 'auto', mutates: false, label: 'See the glow' },
    { action: 'zorb-lamp.history', may: 'auto', mutates: false, label: 'Lamp history' },
  ],
  nudges: [],
  memory: false,
  catalog: [],
}

function show(section: ReactNode) {
  const patches: unknown[] = []
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (init?.method === 'PATCH' && typeof init.body === 'string') {
      patches.push(JSON.parse(init.body))
      return Promise.resolve(Response.json(MASTER))
    }
    if (path === '/v1/masters') return Promise.resolve(Response.json({ masters: [MASTER] }))
    return Promise.resolve(Response.json({ error: 'not_found' }, { status: 404 }))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  render(<CoreProvider client={client}>{section}</CoreProvider>)
  return patches
}

describe("a portal page's sections", () => {
  it('lists the writes Silas may do and folds the reads, closed, under their count', async () => {
    const patches = show(<MaySection {...PORTAL} />)
    const may = await screen.findByRole('region', { name: 'What Silas may do' })
    const write = await within(may).findByTitle('zorb-lamp.poke')
    expect(write.closest('details')).toBeNull()
    const fold = within(may).getByTitle('zorb-lamp.glow').closest('details')
    if (fold === null) throw new Error('no fold for the reads')
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')?.textContent).toBe('2 reads')
    expect(within(may).getByTitle('zorb-lamp.history').closest('details')).toBe(fold)
    // A read keeps its select, and saves as before.
    const [glow, ...rest] = within(fold).getAllByRole('combobox')
    expect(rest).toHaveLength(1)
    if (glow === undefined) throw new Error('no select for a read')
    fireEvent.change(glow, { target: { value: 'never' } })
    await waitFor(() => {
      expect(patches).toEqual([{ may: { 'zorb-lamp.glow': 'never' } }])
    })
  })

  it('folds a portal with no widget to one line, "Not on the desktop"', () => {
    show(<DesktopSection {...PORTAL} widget={false} />)
    const desk = screen.getByRole('region', { name: 'On the desktop' })
    expect(desk.hasAttribute('data-folded')).toBe(true)
    expect(desk.textContent).toBe('On the desktopNot on the desktop: it works in the background')
  })
})
