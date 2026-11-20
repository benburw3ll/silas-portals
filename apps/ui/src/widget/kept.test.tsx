// @vitest-environment jsdom
// A body kept open beside the console (#700, docs/design/desktop-console.md section 9): the place
// `kept` and the frame's "Keep open" control. Synthetic portal only.
import { WidgetFrame } from '@silas/ui'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as Shell from '../shell.ts'
import { FocusChrome, viewOf, type FocusPlace } from './focus.ts'

const { keepOpen, lockKept, dragKept, unplaceKept } = vi.hoisted(() => ({
  keepOpen: vi.fn(),
  lockKept: vi.fn(),
  dragKept: vi.fn(),
  unplaceKept: vi.fn(),
}))
vi.mock('../shell.ts', async (load) => ({
  ...(await load<typeof Shell>()),
  keepOpen,
  lockKept,
  dragKept,
  unplaceKept,
}))

afterEach(() => {
  cleanup()
  for (const call of [keepOpen, lockKept, dragKept, unplaceKept]) call.mockReset()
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

describe('a kept body’s lock (ADR-0046)', () => {
  const lockOf = () => screen.queryByRole('button', { name: /Unlock to move|Lock in place/ })

  it('is on a kept body only', () => {
    for (const place of ['stage', 'page', 'slot', 'pane'] as const) {
      body(place)
      expect(lockOf(), place).toBeNull()
      cleanup()
    }
    // Nor in a plain widget, outside the focus view.
    render(
      <WidgetFrame family="glass" title="Zorbulon">
        <p>Synthetic body</p>
      </WidgetFrame>,
    )
    expect(lockOf()).toBeNull()
  })

  it('starts locked; unlocked, shows Put back and drags from the header; locks again', () => {
    const root = body('kept')
    const lock = screen.getByRole('button', { name: 'Unlock to move' })
    expect(lock.getAttribute('aria-pressed')).toBe('false')
    expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull()
    const header = root.querySelector('header')
    if (header === null) throw new Error('the frame has a header')
    fireEvent.pointerDown(header, { button: 0, isPrimary: true })
    expect(dragKept).not.toHaveBeenCalled()

    fireEvent.click(lock)
    expect(lockKept).toHaveBeenLastCalledWith(false)
    const open = screen.getByRole('button', { name: 'Lock in place' })
    expect(open.getAttribute('aria-pressed')).toBe('true')
    // A press on the header drags; one on a control, or with another button, doesn't.
    fireEvent.pointerDown(header, { button: 0, isPrimary: true })
    fireEvent.pointerDown(open, { button: 0, isPrimary: true })
    fireEvent.pointerDown(header, { button: 2, isPrimary: true })
    expect(dragKept).toHaveBeenCalledTimes(1)
    fireEvent.click(open)
    expect(lockKept).toHaveBeenLastCalledWith(true)
    expect(screen.getByRole('button', { name: 'Unlock to move' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull()

    // Put back forgets the place and locks, in the shell and on the page (ADR-0046).
    fireEvent.click(screen.getByRole('button', { name: 'Unlock to move' }))
    fireEvent.click(screen.getByRole('button', { name: 'Put back' }))
    expect(unplaceKept).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Unlock to move' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Put back' })).toBeNull()
  })
})
