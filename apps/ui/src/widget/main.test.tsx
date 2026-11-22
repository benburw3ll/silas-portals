// @vitest-environment jsdom
// The widget page with no `view=focus` (#727, ADR-0039): the body draws plainly, with no window
// chrome. Booted is replaced by a mock core, so the page renders the example portal's real body.
import { cleanup, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('../Booted.tsx', async () => {
  const { createElement } = await import('react')
  const { CoreProvider } = await import('@silas/sdk/react')
  const { MockCore } = await import('@silas/sdk/testing')
  return {
    Booted: ({ plugin, children }: { plugin: string; children: ReactNode }) =>
      createElement(CoreProvider, { client: new MockCore().client({ plugin }), children }),
  }
})

// The example portal's body is a lazy chunk (widgets.gen.ts). Its first load can outlast findBy's
// 1 s on a loaded CI runner, as the hub's lazy gallery did, so it loads here, with room, into the
// module graph the body test runs in: findBy then waits only for the body to leave its Suspense.
beforeAll(async () => {
  const load = (await import('../widgets.gen.ts')).WIDGETS.example
  if (load === undefined) throw new Error('the generated list has no example portal')
  await load()
}, 60_000)

afterEach(() => {
  cleanup()
  document.body.replaceChildren()
  vi.resetModules()
})

describe('a body with no view=focus (#727)', () => {
  it('draws whole, with no compact line, pin, drag handle or arranging cover', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    location.hash = '#/example'
    const root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    await import('./main.tsx')
    // React keeps the Suspense fallback up at least 300 ms before it shows the body (React 19's
    // FALLBACK_THROTTLE_MS), which leaves a loaded runner 0.7 s of findBy's 1 s default to draw
    // it: 3 s, in a test given 15 s for its first import of the page too.
    const body = await screen.findByRole('region', { name: 'Example' }, { timeout: 3000 })
    // The example declares a compact line; the frame draws the body whole under one header
    // with the title and no fold (#793).
    expect(screen.getByLabelText('Text to echo')).toBeTruthy()
    const headers = body.querySelectorAll(':scope > div > header')
    expect(headers).toHaveLength(1)
    expect(headers[0]?.querySelector(':scope > div > h1')?.textContent).toBe('Example')
    expect(headers[0]?.querySelector(':scope > div > p')?.textContent).toBe(
      'Echoes text through core',
    )
    expect(document.querySelector('[data-wb-drag-handle], [data-testid="arranging"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Pinned|Unlocked|Lock|Unlock/ })).toBeNull()
    // No focus view's controls either: it is not one.
    expect(
      screen.queryByRole('button', { name: /^Close |Open the full page|Keep open/ }),
    ).toBeNull()
    vi.unstubAllGlobals()
  }, 15_000)
})

// Last: it needs no core, and the body test above needs the modules as first loaded.
describe('an id no portal has (#835)', () => {
  it('says so in the screens’ own word, portal', async () => {
    location.hash = '#/zorbulon-that-is-not-there'
    const root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)
    await import('./main.tsx')
    expect((await screen.findByRole('alert')).textContent).toBe(
      'No portal called “zorbulon-that-is-not-there”.',
    )
  })
})
