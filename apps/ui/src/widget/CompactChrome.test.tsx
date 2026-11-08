// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { WidgetFrame } from '@silas/ui'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CompactChrome,
  compactPath,
  EXPAND_DELAY_MS,
  FOLD_DELAY_MS,
  useHover,
} from './CompactChrome.tsx'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useHover (#295)', () => {
  it('expands after the enter delay, folds after the leave delay, and a quick leave cancels', () => {
    vi.useFakeTimers()
    const root = document.createElement('div')
    const onEnter = vi.fn()
    const { result, unmount } = renderHook(() => useHover(root, onEnter))
    const fire = (type: string, ms: number) => {
      act(() => {
        root.dispatchEvent(new MouseEvent(type))
        vi.advanceTimersByTime(ms)
      })
    }

    fire('mouseenter', EXPAND_DELAY_MS - 1)
    expect(result.current).toBe(false)
    // The re-read starts as the mouse comes in, before the expand.
    expect(onEnter).toHaveBeenCalledOnce()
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

describe('CompactChrome (#295)', () => {
  it('reads its own setting on mount and on each enter, and keeps it through a refused read', async () => {
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const answers: Response[] = [
      Response.json({ setting: 'off', default: 'on' }),
      Response.json({ setting: 'on', default: 'on' }),
      Response.json({ error: 'forbidden' }, { status: 403 }),
    ]
    const paths: string[] = []
    const fetch: typeof globalThis.fetch = (input) => {
      paths.push(new URL(input instanceof Request ? input.url : String(input)).pathname)
      return Promise.resolve(answers.shift() ?? Response.json({}, { status: 500 }))
    }
    const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
    const root = document.createElement('div')
    const line = () => document.querySelector('[data-wb-compact]')
    render(
      <CoreProvider client={client}>
        <CompactChrome plugin="zorbulon" root={root}>
          <WidgetFrame family="glass" title="Zorbulon" compact={{ value: '42' }}>
            <p>The body</p>
          </WidgetFrame>
        </CompactChrome>
      </CoreProvider>,
    )
    // Before the answer, the defaults: compact.
    expect(line()).not.toBeNull()
    // Saved off: full size.
    await waitFor(() => {
      expect(line()).toBeNull()
    })
    expect(paths).toEqual([compactPath('zorbulon')])

    // Switched on in the hub: the next hover reads it.
    root.dispatchEvent(new MouseEvent('mouseenter'))
    await waitFor(() => {
      expect(line()).not.toBeNull()
    })
    // A refused read keeps the last answer.
    root.dispatchEvent(new MouseEvent('mouseleave'))
    root.dispatchEvent(new MouseEvent('mouseenter'))
    await waitFor(() => {
      expect(paths).toHaveLength(3)
    })
    expect(line()).not.toBeNull()
    expect(screen.getByRole('region', { name: 'Zorbulon' })).toBeTruthy()
    expect(new Set(paths)).toEqual(new Set(['/v1/layout/zorbulon/compact']))
  })
})
