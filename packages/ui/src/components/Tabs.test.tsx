// @vitest-environment jsdom
// The shared tabs (#1246): the arrow keys move the choice, the last tab is kept per key, a window
// with no storage still works, and another window's change to the key is followed.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useId } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Tabs, useRememberedTab, type TabItem } from './Tabs.tsx'

type Id = 'one' | 'two' | 'three'
const IDS: readonly Id[] = ['one', 'two', 'three']
const KEY = 'silas.example.tab'
const ITEMS: TabItem<Id>[] = [
  { id: 'one', parts: [{ word: 'One', count: 2 }], label: 'One, 2 here', hint: '1' },
  { id: 'two', parts: [{ word: 'Two', mark: true }], label: 'Two, waits for you' },
  { id: 'three', parts: [{ word: 'Three' }], label: 'Three' },
]

function Example() {
  const ids = useId()
  const [tab, setTab] = useRememberedTab(KEY, IDS, 'one')
  return (
    <>
      <Tabs items={ITEMS} tab={tab} onTab={setTab} label="Example" ids={ids} markTestId="mark" />
      <p data-testid="shown">{tab}</p>
    </>
  )
}

const shown = () => screen.getByTestId('shown').textContent

beforeEach(() => {
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Tabs', () => {
  it('shows each tab with its count, hint and mark, and the keys move the choice', () => {
    render(<Example />)
    const list = screen.getByRole('tablist', { name: 'Example' })
    const one = screen.getByRole('tab', { name: 'One, 2 here' })
    expect(one.getAttribute('aria-selected')).toBe('true')
    expect(one.textContent).toBe('1One2')
    expect(one.getAttribute('aria-keyshortcuts')).toBe('1')
    expect(screen.getByTestId('mark').closest('[role="tab"]')?.getAttribute('aria-label')).toBe(
      'Two, waits for you',
    )
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(shown()).toBe('two')
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Two, waits for you' }))
    fireEvent.keyDown(list, { key: 'End' })
    expect(shown()).toBe('three')
    fireEvent.keyDown(list, { key: 'ArrowRight' })
    expect(shown()).toBe('one')
    fireEvent.keyDown(list, { key: 'ArrowLeft' })
    expect(shown()).toBe('three')
    fireEvent.keyDown(list, { key: 'Home' })
    expect(shown()).toBe('one')
  })

  it('remembers the last tab per key, and opens on the fallback without storage', () => {
    render(<Example />)
    fireEvent.click(screen.getByRole('tab', { name: 'Three' }))
    expect(localStorage.getItem(KEY)).toBe('three')
    cleanup()
    render(<Example />)
    expect(shown()).toBe('three')
    cleanup()
    // A kept value that isn't one of the tabs is the fallback.
    localStorage.setItem(KEY, 'four')
    render(<Example />)
    expect(shown()).toBe('one')
    cleanup()
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('No storage here.')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('No storage here.')
    })
    render(<Example />)
    expect(shown()).toBe('one')
    fireEvent.click(screen.getByRole('tab', { name: 'Three' }))
    expect(shown()).toBe('three')
  })

  it('follows another window’s change to the key', () => {
    render(<Example />)
    expect(shown()).toBe('one')
    act(() => {
      localStorage.setItem(KEY, 'two')
      window.dispatchEvent(new StorageEvent('storage', { key: KEY, newValue: 'two' }))
    })
    expect(shown()).toBe('two')
    // Another key leaves it alone.
    act(() => {
      localStorage.setItem(KEY, 'three')
      window.dispatchEvent(new StorageEvent('storage', { key: 'silas.other', newValue: 'x' }))
    })
    expect(shown()).toBe('two')
  })
})
