// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EXPAND_DELAY_MS, FOLD_DELAY_MS, useHover } from './CompactChrome.tsx'

afterEach(() => {
  vi.useRealTimers()
})

describe('useHover (#295)', () => {
  it('expands after the enter delay, folds after the leave delay, and a quick leave cancels', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    const { result, unmount } = renderHook(() => useHover(root))
    const fire = (type: string, ms: number) => {
      act(() => {
        root.dispatchEvent(new MouseEvent(type))
        vi.advanceTimersByTime(ms)
      })
    }

    fire('mouseenter', EXPAND_DELAY_MS - 1)
    expect(result.current).toBe(false)
    // Out again before the delay ends: the expand never happens.
    fire('mouseleave', FOLD_DELAY_MS + EXPAND_DELAY_MS)
    expect(result.current).toBe(false)

    fire('mouseenter', EXPAND_DELAY_MS)
    expect(result.current).toBe(true)
    fire('mouseleave', FOLD_DELAY_MS - 1)
    expect(result.current).toBe(true)
    fire('mouseenter', FOLD_DELAY_MS)
    expect(result.current).toBe(true)
    fire('mouseleave', FOLD_DELAY_MS)
    expect(result.current).toBe(false)

    // A timer left running at unmount is cleared with it.
    fire('mouseenter', 0)
    unmount()
    expect(vi.getTimerCount()).toBe(0)
  })
})
