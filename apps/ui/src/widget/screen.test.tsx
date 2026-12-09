// @vitest-environment jsdom
// A portal's page on a screen (#99): the bar back to the portals and the portal's name, only on a
// screen; the console's focus view keeps its own chrome. An invented portal.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { ScreenProvider } from '../Booted.tsx'
import { FocusView } from './screen.tsx'

afterEach(cleanup)

function client() {
  const fetch: typeof globalThis.fetch = (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    return Promise.resolve(
      path === '/v1/plugins'
        ? Response.json({ plugins: [{ id: 'zorbulon', name: 'Zorbulon', widget: true }] })
        : Response.json({ error: 'not_found' }, { status: 404 }),
    )
  }
  return new CoreClient({ baseUrl: 'http://core.test', token: null, fetch })
}

function renderView(onScreen: boolean) {
  const root = document.createElement('div')
  document.body.append(root)
  render(
    <CoreProvider client={client()}>
      <ScreenProvider value={onScreen}>
        <FocusView plugin="zorbulon" root={root} place="pane">
          <section>
            <h1>Zorbulon</h1>
          </section>
        </FocusView>
      </ScreenProvider>
    </CoreProvider>,
  )
}

describe('a portal’s page on a screen (#99)', () => {
  it('has a bar back to the portals with the portal’s name', async () => {
    renderView(true)
    const bar = screen.getByRole('navigation', { name: 'This screen' })
    expect(screen.getByRole('link', { name: /Portals/ }).getAttribute('href')).toBe('/hub.html')
    await screen.findByText('Zorbulon', { selector: 'nav span' })
    expect(bar.textContent).toContain('Zorbulon')
  })

  it('keeps the console’s focus view as it was, with no bar', () => {
    renderView(false)
    expect(screen.queryByRole('navigation', { name: 'This screen' })).toBeNull()
    expect(document.querySelector('[data-place="pane"]')).not.toBeNull()
  })
})
