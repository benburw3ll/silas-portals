// @vitest-environment jsdom
import { invoke, isTauri } from '@tauri-apps/api/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fitWindowTo, LAYOUT_EVENT, setLocked, startDrag, watchLayout } from './shell.ts'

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

describe('watchLayout', () => {
  const layoutEvent = (detail: unknown) => new CustomEvent(LAYOUT_EVENT, { detail })

  it('does nothing outside the app', () => {
    const onChange = vi.fn()
    watchLayout(onChange)()
    dispatchEvent(layoutEvent({ editing: true, locked: false }))
    expect(invoke).not.toHaveBeenCalled()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('asks the shell, then follows its changes until stopped', async () => {
    vi.mocked(isTauri).mockReturnValue(true)
    vi.mocked(invoke).mockResolvedValueOnce({ editing: false, locked: true })
    const onChange = vi.fn()
    const stop = watchLayout(onChange)
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledWith({ editing: false, locked: true })
    })
    expect(invoke).toHaveBeenCalledWith('widget_layout')
    dispatchEvent(layoutEvent({ editing: true, locked: true }))
    dispatchEvent(layoutEvent({ editing: 'yes' }))
    stop()
    dispatchEvent(layoutEvent({ editing: false, locked: false }))
    expect(onChange.mock.calls).toEqual([
      [{ editing: false, locked: true }],
      [{ editing: true, locked: true }],
    ])
  })

  it('drops the first answer if the shell sent a change meanwhile', async () => {
    vi.mocked(isTauri).mockReturnValue(true)
    let answer: (v: unknown) => void = () => undefined
    vi.mocked(invoke).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const onChange = vi.fn()
    watchLayout(onChange)
    dispatchEvent(layoutEvent({ editing: true, locked: false }))
    answer({ editing: false, locked: true })
    await Promise.resolve()
    expect(onChange.mock.calls).toEqual([[{ editing: true, locked: false }]])
  })

  it('locks and drags through the shell', () => {
    setLocked(false)
    startDrag()
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['widget_lock', { locked: false }],
      ['widget_drag'],
    ])
  })
})
