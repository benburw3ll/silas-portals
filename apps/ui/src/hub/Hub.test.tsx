// @vitest-environment jsdom
// The hub's rail and its nine pages (#613, #937, #152; docs/design/v1-screens.md, section 7): the pages
// in order, Design only in a dev build (#587), the old pages' redirects, the waiting stud, and
// each card of the design's inventory table on its new page.
import { CoreClient } from '@silas/sdk/client'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { hubRoute, OWNER_PAGE_IDS, pageHref, portalHref } from './route.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A synthetic proposal waiting for the owner's yes. */
const proposal = (id: number) => ({
  id,
  kind: 'rule',
  portal: null,
  from: 'silas',
  title: `Example proposal ${String(id)}`,
  why: 'An invented reason.',
  change: 'An invented change.',
  payload: {},
  state: 'pending',
  created: '2026-01-01T00:00:00.000Z',
  expires: '2026-01-08T00:00:00.000Z',
  decidedAt: null,
  decidedWhere: null,
  reason: null,
  replaces: null,
})

let inboxReads = 0

/** Core answers the inbox with `waiting` proposals; every other read fails quietly. */
function client(waiting = 0) {
  const fetch: typeof globalThis.fetch = (input) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (path === '/v1/proposals') {
      inboxReads += 1
      const pending = Array.from({ length: waiting }, (_, i) => proposal(i + 1))
      return Promise.resolve(json({ pending, history: [] }))
    }
    if (path === '/v1/plugins') {
      return Promise.resolve(
        json({ plugins: [{ id: 'zorbulon', name: 'Zorbulon', widget: true }] }),
      )
    }
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  return new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
}

// The hub's pages and the dev hub's lazy gallery are transformed once, here, with room: on a
// loaded CI runner the first test, which made the hub's first import, took 3.1 s of its 5 s, and
// the gallery's first load outlasted findBy's 1 s. Each test's import after vi.resetModules then
// only runs the transformed code.
beforeAll(async () => {
  await import('./Hub.tsx')
  await import('@silas/ui/gallery')
}, 60_000)

async function renderHub(hash: string, { dev = false, waiting = 0, onScreen = false } = {}) {
  vi.stubEnv('DEV', dev)
  vi.resetModules()
  // After the reset, the provider must come from the same module graph as the hub's hooks.
  const { Hub, sceneFromHash } = await import('./Hub.tsx')
  const { CoreProvider } = await import('@silas/sdk/react')
  const { ScreenProvider } = await import('../Booted.tsx')
  // The dev hub's Design page is lazy: its chunk is loaded into this graph first, so findBy waits
  // only for the page to come out from behind its Suspense, never for the chunk itself.
  if (dev) await import('@silas/ui/gallery')
  location.hash = hash
  render(
    <CoreProvider client={client(waiting)}>
      <ScreenProvider value={onScreen}>
        <Hub scene={sceneFromHash(hash)} />
      </ScreenProvider>
    </CoreProvider>,
  )
  if (onScreen) return within(document.body)
  return within(screen.getByRole('navigation', { name: 'Hub pages' }))
}

const RAIL = [
  'Portals',
  'Alerts',
  'Desktop',
  'Automations',
  'Silas',
  'Memory',
  'Usage',
  'Settings',
  'System',
]

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
  location.hash = ''
})

describe('the hub rail', () => {
  it('lists the nine pages in order, with no Design page in a built hub', async () => {
    const nav = await renderHub('#/gallery')
    expect(nav.getAllByRole('link').map((a) => a.textContent)).toEqual(RAIL)
    // #/gallery is unknown to a built hub: it lands on Portals.
    expect(nav.getByRole('link', { name: 'Portals' }).getAttribute('aria-current')).toBe('page')
  })

  it('has Design last in the dev hub', async () => {
    const nav = await renderHub('#/gallery', { dev: true })
    expect(nav.getAllByRole('link').map((a) => a.textContent)).toEqual([...RAIL, 'Design'])
    expect(nav.getByRole('link', { name: 'Design' }).getAttribute('aria-current')).toBe('page')
    // The lazy gallery loads behind its Suspense. React keeps a fallback up at least 300 ms before
    // it shows what loaded (React 19's FALLBACK_THROTTLE_MS), which left a loaded runner 0.7 s of
    // findBy's 1 s default to draw the gallery: 3 s, in a test given 15 s.
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Silas Portals design system' },
        { timeout: 3000 },
      ),
    ).toBeTruthy()
  }, 15_000)

  it('shows the waiting count on the Automations link, and none with nothing waiting', async () => {
    let nav = await renderHub('#/usage', { waiting: 2 })
    const automations = () => nav.getByRole('link', { name: /^Automations/ })
    await waitFor(() => {
      expect(automations().textContent).toBe('Automations2 waiting')
    })
    // The number, then "waiting" for a screen reader only.
    expect(within(automations()).getByTitle('2 waiting in the inbox')).toBeTruthy()
    expect(nav.getByRole('link', { name: 'Silas' }).textContent).toBe('Silas')
    cleanup()
    inboxReads = 0
    nav = await renderHub('#/usage')
    // The inbox was read and is empty: the link is its name alone.
    await waitFor(() => {
      expect(inboxReads).toBeGreaterThan(0)
    })
    await new Promise((r) => setTimeout(r, 50))
    expect(automations().textContent).toBe('Automations')
  })
})

describe('the hub routes', () => {
  it('on a screen, is the screen’s home at every address, with no rail (#99)', async () => {
    for (const hash of ['#/settings', '#/portals/zorbulon']) {
      await renderHub(hash, { onScreen: true })
      const link = await screen.findByRole('link', { name: /Zorbulon/ })
      expect(link.getAttribute('href')).toBe('/widget.html#/zorbulon?view=focus')
      expect(screen.queryByRole('navigation', { name: 'Hub pages' })).toBeNull()
      expect(screen.queryByText(/Open this on the hub/)).toBeNull()
      cleanup()
    }
  })

  it('sends #/widgets to Portals and #/assistant to Silas, keeping ?scene=1', () => {
    expect(hubRoute('#/widgets?scene=1', OWNER_PAGE_IDS)).toEqual({
      page: 'portals',
      portal: null,
      redirect: '#/portals?scene=1',
    })
    expect(hubRoute('#/assistant', OWNER_PAGE_IDS)).toEqual({
      page: 'silas',
      portal: null,
      redirect: '#/silas',
    })
  })

  it('opens #/alerts, #/usage, #/automations and #/settings, and anything unknown on Portals', () => {
    for (const page of ['alerts', 'usage', 'automations', 'settings']) {
      expect(hubRoute(`#/${page}?scene=1`, OWNER_PAGE_IDS)).toEqual({
        page,
        portal: null,
        redirect: null,
      })
    }
    for (const hash of ['', '#/', '#/nope', '#/usage/extra', '#/constructor']) {
      expect(hubRoute(hash, OWNER_PAGE_IDS).page).toBe('portals')
    }
  })

  it('builds a link to a page that keeps ?scene=1 only when the page has it (UG-2)', () => {
    expect(pageHref('settings', '#/alerts?scene=1')).toBe('#/settings?scene=1')
    expect(pageHref('settings', '#/alerts')).toBe('#/settings')
    expect(pageHref('memory', '#/settings?scene=10')).toBe('#/memory')
    expect(portalHref('zorbulon', '#/portals?x=1&scene=1')).toBe('#/portals/zorbulon?scene=1')
  })

  it('lands #/portals/<id> on Portals with the id, and refuses an id of other characters', () => {
    expect(hubRoute('#/portals/zorbulon-2?scene=1', OWNER_PAGE_IDS)).toEqual({
      page: 'portals',
      portal: 'zorbulon-2',
      redirect: null,
    })
    expect(hubRoute('#/portals/Zorb_ulon', OWNER_PAGE_IDS).portal).toBeNull()
    expect(hubRoute('#/portals/a/b', OWNER_PAGE_IDS).portal).toBeNull()
  })

  it('rewrites an old page in the address bar and marks its new page in the rail', async () => {
    const nav = await renderHub('#/widgets?scene=1')
    await waitFor(() => {
      expect(location.hash).toBe('#/portals?scene=1')
    })
    expect(nav.getByRole('link', { name: 'Portals' }).getAttribute('aria-current')).toBe('page')
    expect(nav.getByRole('link', { name: 'Silas' }).getAttribute('href')).toBe('#/silas?scene=1')
    cleanup()
    const again = await renderHub('#/portals/zorbulon?scene=1')
    expect(again.getByRole('link', { name: 'Portals' }).getAttribute('aria-current')).toBe('page')
    expect(location.hash).toBe('#/portals/zorbulon?scene=1')
  })
})

describe('a page change', () => {
  it('opens the new page at its top (#815)', async () => {
    await renderHub('#/silas')
    const wall = screen.getByRole('main').parentElement
    if (wall === null) throw new Error('the page has no wall around it')
    wall.scrollTop = 600
    expect(wall.scrollTop).toBe(600)
    location.hash = '#/system'
    await screen.findByRole('heading', { name: 'System' })
    expect(wall.scrollTop).toBe(0)
  })
})

describe('a page that throws while it draws (#816)', () => {
  it('says so in its place, keeps the rail, and clears on another page', async () => {
    vi.doMock('./UsagePage.tsx', () => ({
      UsagePage: () => {
        throw new Error('an invented failure')
      },
    }))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const nav = await renderHub('#/usage')
      const alert = screen.getByRole('alert')
      expect(alert.textContent).toContain("This page couldn't be shown.")
      expect(within(alert).getByRole('button', { name: 'Try again' })).toBeTruthy()
      expect(nav.getAllByRole('link')).toHaveLength(RAIL.length)
      location.hash = '#/system'
      await screen.findByRole('heading', { name: 'System' })
      expect(screen.queryByRole('alert')).toBeNull()
    } finally {
      logged.mockRestore()
      vi.doUnmock('./UsagePage.tsx')
    }
  })
})

describe('the hub pages', () => {
  it.each([
    ['#/portals', ['Portals']],
    ['#/desktop', ['Screen']],
    ['#/system', ['Scheduled jobs', 'Findings']],
    ['#/automations', ['Waiting for your yes']],
  ])('%s has its cards', async (hash, cards) => {
    await renderHub(hash)
    const main = within(screen.getByRole('main'))
    for (const name of cards) expect(main.getByRole('region', { name })).toBeTruthy()
  })

  it('moved the cards off their old pages', async () => {
    await renderHub('#/settings')
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Findings' })).toBeNull()
    // The placeholder for connections went once every portal had its own page (#820).
    expect(screen.queryByRole('region', { name: 'Connections' })).toBeNull()
    cleanup()
    await renderHub('#/portals')
    expect(screen.queryByRole('region', { name: 'Loaded' })).toBeNull()
    cleanup()
    // The System page's Loaded card went (#1441): `cli doctor` lists what loaded.
    await renderHub('#/system')
    expect(screen.queryByRole('region', { name: 'Loaded' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Screen' })).toBeNull()
  })
})

describe('the fall back’s line (ADR-0039, decision 5)', () => {
  const LINES = {
    window: 'its window could not be made',
    ready: 'its page never got ready',
    renderer: 'its renderer or browser process failed twice in a minute',
  }

  it.each(Object.entries(LINES))(
    'shows the line for desktop=%s above the page',
    async (code, why) => {
      await renderHub(`#/portals?desktop=${code}`)
      const line = screen.getByText(
        `The desktop couldn't start (${why}). It tries again at the next start.`,
      )
      expect(line.tagName).toBe('P')
      // Above the page, not in it.
      expect(screen.getByRole('main').contains(line)).toBe(false)
    },
  )

  it.each(['#/portals?desktop=zorbulon', '#/portals?desktop=', '#/portals', '#/desktop?scene=1'])(
    'shows nothing for %s',
    async (hash) => {
      await renderHub(hash)
      expect(screen.queryByText(/couldn't start/)).toBeNull()
    },
  )
})
