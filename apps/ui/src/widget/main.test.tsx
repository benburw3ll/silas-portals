// @vitest-environment jsdom
// The widget page with no `view=focus` (#727, ADR-0039): the body draws plainly, with no window
// chrome. Booted is replaced by a mock core, so the page renders the example portal's real body.
import { cleanup, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../Booted.tsx', async () => {
  const { createElement } = await import('react')
  const { CoreProvider } = await import('@silas/sdk/react')
  const { MockCore } = await import('@silas/sdk/testing')
  return {
    Booted: ({ plugin, children }: { plugin: string; children: ReactNode }) =>
      createElement(CoreProvider, { client: new MockCore().client({ plugin }), children }),
  }
})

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
    const body = await screen.findByRole('region', { name: 'Example' })
    // The example declares a compact line; with no compact context its frame is full size.
    expect(screen.getByLabelText('Text to echo')).toBeTruthy()
    expect(body.querySelector('[data-wb-compact]')).toBeNull()
    expect(document.querySelector('[data-wb-drag-handle], [data-testid="arranging"]')).toBeNull()
    expect(screen.queryByRole('button', { name: /Pinned|Unlocked|Lock|Unlock/ })).toBeNull()
    // No focus view's controls either: it is not one.
    expect(
      screen.queryByRole('button', { name: /^Close |Open the full page|Keep open/ }),
    ).toBeNull()
    vi.unstubAllGlobals()
  })
})
