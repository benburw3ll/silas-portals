// @vitest-environment jsdom
import { invoke, isTauri } from '@tauri-apps/api/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitWindowTo, inShell, moveToPage } from './shell.ts'

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(() => false),
  invoke: vi.fn(() => Promise.resolve(null)),
}))

let resize: () => void
beforeEach(() => {
  vi.mocked(isTauri).mockReturnValue(false)
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resize = cb
      }
      observe = vi.fn()
      disconnect = vi.fn()
    },
  )
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

const sized = (width: number, height: number): HTMLElement => {
  const el = document.createElement('div')
  el.getBoundingClientRect = () => ({ width, height }) as DOMRect
  return el
}

describe('fitWindowTo', () => {
  it('does nothing outside the app', () => {
    fitWindowTo(sized(300, 200))
    expect(invoke).not.toHaveBeenCalled()
  })

  it('asks the shell to fit the window, in whole pixels, once per size, with its viewport as it is', () => {
    vi.mocked(isTauri).mockReturnValue(true)
    // A pane 983 device px wide at 150%: the page reports the viewport's CSS width, unrounded.
    let viewport = 655.33
    vi.spyOn(document.documentElement, 'getBoundingClientRect').mockImplementation(
      () => ({ width: viewport, height: 588 }) as DOMRect,
    )
    let size = [0, 0]
    const el = document.createElement('div')
    el.getBoundingClientRect = () => ({ width: size[0], height: size[1] }) as DOMRect
    fitWindowTo(el)

    resize()
    expect(invoke).not.toHaveBeenCalled()
    size = [300.2, 199.5]
    resize()
    resize()
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('widget_fit', { width: 301, height: 200, viewport: 655.33 })
    size = [320, 200]
    resize()
    expect(invoke).toHaveBeenLastCalledWith('widget_fit', {
      width: 320,
      height: 200,
      viewport: 655.33,
    })
    // A body wider than its pane reports its own width, and the narrower viewport it is in.
    size = [1222, 200]
    viewport = 655.33
    resize()
    expect(invoke).toHaveBeenLastCalledWith('widget_fit', {
      width: 1222,
      height: 200,
      viewport: 655.33,
    })
    // The same body in a viewport that changed is told again.
    viewport = 1200
    resize()
    expect(invoke).toHaveBeenCalledTimes(4)
    expect(invoke).toHaveBeenLastCalledWith('widget_fit', {
      width: 1222,
      height: 200,
      viewport: 1200,
    })
  })
})

describe('the window commands (ADR-0039, ADR-0046)', () => {
  it('keep the fit and the focus view’s moves, lock and drag only a kept body, and never fold or watch the layout', async () => {
    const shell: Record<string, unknown> = await import('./shell.ts')
    const names = Object.keys(shell)
    expect(names).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/layout|compact|fold|pin/i)]),
    )
    expect(names.filter((n) => /lock|drag|place/i.test(n)).sort()).toEqual([
      'dragKept',
      'lockKept',
      'unplaceKept',
    ])
    const source = readFileSync(join(import.meta.dirname, 'shell.ts'), 'utf8')
    expect(new Set(source.match(/'widget_[a-z]+'/g))).toEqual(
      new Set([
        "'widget_fit'",
        "'widget_page'",
        "'widget_keep'",
        "'widget_lock'",
        "'widget_drag'",
        "'widget_unplace'",
      ]),
    )
  })

  it('ask the shell to lock, drag and put back a kept body, and do nothing outside it', async () => {
    const { dragKept, lockKept, unplaceKept } = await import('./shell.ts')
    lockKept(false)
    expect(invoke).not.toHaveBeenCalled()
    vi.mocked(isTauri).mockReturnValue(true)
    lockKept(false)
    dragKept()
    unplaceKept()
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['widget_lock', { locked: false }],
      ['widget_drag'],
      ['widget_unplace'],
    ])
  })
})

// Last: a refusal holds for the rest of the page's life.
describe('a shell that refuses the hub’s commands (#99)', () => {
  it('is no shell: the page moves itself, and later calls stay in the page', async () => {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockRejectedValueOnce(new Error('command widget_page not found'))
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const moveSelf = vi.fn()
    moveToPage(true, moveSelf)
    await vi.waitFor(() => {
      expect(moveSelf).toHaveBeenCalledOnce()
    })
    expect(inShell()).toBe(false)
    moveToPage(false, moveSelf)
    expect(moveSelf).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenCalledOnce()
  })
})
