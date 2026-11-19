// @vitest-environment jsdom
// A body kept open beside the console (#700, docs/design/desktop-console.md section 9): the place
// `kept` and the frame's "Keep open" control. Synthetic portal only.
import { WidgetFrame } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as Shell from '../shell.ts'
import { FocusChrome, viewOf, type FocusPlace } from './focus.ts'

const { keepOpen } = vi.hoisted(() => ({ keepOpen: vi.fn() }))
vi.mock('../shell.ts', async (load) => ({
  ...(await load<typeof Shell>()),
  keepOpen,
}))

afterEach(() => {
  cleanup()
  keepOpen.mockReset()
})

function body(place: FocusPlace) {
  const root = document.createElement('div')
  document.body.append(root)
  render(
    <FocusChrome plugin="zorbulon" root={root} place={place}>
      <WidgetFrame family="glass" title="Zorbulon" width={300}>
        <p>Synthetic body</p>
      </WidgetFrame>
    </FocusChrome>,
    { container: root },
  )
  return root
}

describe('a body kept open (#700)', () => {
  it('reads the place from its address', () => {
    expect(viewOf('#/zorbulon?view=focus&place=kept').place).toBe('kept')
  })

  it('offers "Keep open" in the pane, not pressed, with its own glyph, and asks the shell', () => {
    body('pane')
    const keep = screen.getByRole('button', { name: 'Keep open' })
    expect(keep.getAttribute('aria-pressed')).toBe('false')
    // Its own mark, not the lock's pin: no pin control on a body in the pane.
    expect(keep.querySelector('svg')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /lock|pin/i })).toBeNull()
    fireEvent.click(keep)
    expect(keepOpen).toHaveBeenCalledWith(true)
  })

  it('kept, is a console plate with "Let go" pressed, no close and no page', () => {
    const root = body('kept')
    expect(root.querySelector('[data-place]')?.getAttribute('data-place')).toBe('kept')
    expect(root.querySelector('[data-wb-family]')?.getAttribute('data-wb-family')).toBe('console')
    const go = screen.getByRole('button', { name: 'Let go' })
    expect(go.getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('button', { name: /^Close / })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Open the full page' })).toBeNull()
    const posted = vi.spyOn(BroadcastChannel.prototype, 'postMessage')
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' })
    })
    expect(posted).not.toHaveBeenCalled()
    posted.mockRestore()
    fireEvent.click(go)
    expect(keepOpen).toHaveBeenCalledWith(false)
  })

  it('offers nothing on the stage, the page or under a slot', () => {
    for (const place of ['stage', 'page', 'slot'] as const) {
      body(place)
      expect(screen.queryByRole('button', { name: /Keep open|Let go/ })).toBeNull()
      cleanup()
    }
  })
})
