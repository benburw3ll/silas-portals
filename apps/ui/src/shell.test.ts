// @vitest-environment jsdom
import { invoke, isTauri } from '@tauri-apps/api/core'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitWindowTo } from './shell.ts'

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

  it('asks the shell to fit the window, in whole pixels, once per size', () => {
    vi.mocked(isTauri).mockReturnValue(true)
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
    expect(invoke).toHaveBeenCalledWith('widget_fit', { width: 301, height: 200 })
    size = [320, 200]
    resize()
    expect(invoke).toHaveBeenLastCalledWith('widget_fit', { width: 320, height: 200 })
  })
})

describe('the window commands (ADR-0039)', () => {
  it('keep the fit and the focus view’s moves, and never lock, drag, fold or watch the layout', async () => {
    const shell: Record<string, unknown> = await import('./shell.ts')
    expect(Object.keys(shell)).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/layout|lock|drag|compact|fold/i)]),
    )
    const source = readFileSync(join(import.meta.dirname, 'shell.ts'), 'utf8')
    expect(new Set(source.match(/'widget_[a-z]+'/g))).toEqual(
      new Set(["'widget_fit'", "'widget_page'", "'widget_keep'"]),
    )
  })
})
