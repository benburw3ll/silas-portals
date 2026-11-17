// @vitest-environment jsdom
// The hub's Design page (#587): the gallery is a developer's page, so only the dev hub lists it;
// a built hub (DEV false) has no Design link and sends #/gallery to the first page.
import { CoreClient } from '@silas/sdk/client'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Core answers nothing the nav needs; the pages' own reads may fail quietly.
const fetch: typeof globalThis.fetch = () => Promise.resolve(new Response('{}', { status: 404 }))
const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })

async function renderHub(dev: boolean) {
  vi.stubEnv('DEV', dev)
  vi.resetModules()
  // After the reset, the provider must come from the same module graph as the hub's hooks.
  const { Hub } = await import('./Hub.tsx')
  const { CoreProvider } = await import('@silas/sdk/react')
  location.hash = '#/gallery'
  render(
    <CoreProvider client={client}>
      <Hub />
    </CoreProvider>,
  )
  return within(screen.getByRole('navigation', { name: 'Hub pages' }))
}

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  location.hash = ''
})

describe('the hub Design page', () => {
  it('is not in a built hub, and #/gallery opens the first page', async () => {
    const nav = await renderHub(false)
    expect(nav.queryByRole('link', { name: 'Design' })).toBeNull()
    expect(nav.getByRole('link', { name: 'Widgets' }).getAttribute('aria-current')).toBe('page')
  })

  it('is in the dev hub', async () => {
    const nav = await renderHub(true)
    expect(nav.getByRole('link', { name: 'Design' }).getAttribute('aria-current')).toBe('page')
    // The lazy gallery loads behind its Suspense.
    expect(await screen.findByRole('heading', { name: 'Silas Portals design system' })).toBeTruthy()
  })
})
