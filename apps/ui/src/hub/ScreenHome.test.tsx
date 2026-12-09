// @vitest-environment jsdom
// A screen's home (#99): the portals it can open as tiles with their live lines, each a link to
// the portal's page, and a plain line when none is on. Invented portals from the scene's core.
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { sceneCore } from '../scene/testing.ts'
import { ScreenHome } from './ScreenHome.tsx'

afterEach(cleanup)

const renderHome = (opts: Parameters<typeof sceneCore>[0]) => {
  const { client } = sceneCore(opts)
  render(
    <CoreProvider client={client}>
      <ScreenHome />
    </CoreProvider>,
  )
}

describe('a screen’s home (#99)', () => {
  it('shows each portal on as a tile linking its page, with its line and red only for trouble', async () => {
    renderHome({
      count: 3,
      views: true,
      values: { 'portal-b': '3 left' },
      tones: { 'portal-a': 'bad' },
      setup: [],
    })
    const list = await screen.findByRole('list', { name: 'Portals' })
    const links = await within(list).findAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/widget.html#/portal-a?view=focus',
      '/widget.html#/portal-b?view=focus',
      '/widget.html#/portal-c?view=focus',
    ])
    const b = await within(list).findByRole('link', { name: /Portal B/ })
    await within(b).findByText(/left/)
    expect(b.textContent).toContain('3 left')
    const a = within(list).getByRole('link', { name: /Portal A/ })
    await within(a).findByText(/portal-a reading/)
    expect(a.querySelector('[data-tone]')?.getAttribute('data-tone')).toBe('bad')
    expect(b.querySelector('[data-tone]')).toBeNull()
    expect(screen.getByText('Settings live on the hub.')).toBeTruthy()
  })

  it('says so when no portal is on', async () => {
    renderHome({ count: 0 })
    expect((await screen.findByRole('status')).textContent).toMatch(/^No portal is on yet/)
    expect(screen.queryByRole('list', { name: 'Portals' })).toBeNull()
  })
})
