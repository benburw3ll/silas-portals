// @vitest-environment jsdom
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type FocusShell,
  HOVER_OPEN_MS,
  LEAVE_CLOSE_MS,
  POINTER_POLL_MS,
  useFocusView,
} from './focus.ts'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

/** Two orbs under the hook, and a shell that opens what it is asked to, as scene.rs does. */
function setup(open: 'hover' | 'click', overWindow = { now: false }) {
  const fetch: typeof globalThis.fetch = () =>
    Promise.resolve(Response.json({ scene: { focus: { open } } }))
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  const calls: (string | null | [string, boolean])[] = []
  let setOpen: (id: string | null) => void = () => undefined
  const shell: FocusShell = {
    focus: (plugin, keyboard) => {
      calls.push(keyboard === true && plugin !== null ? [plugin, true] : plugin)
      setOpen(plugin)
    },
    overFocus: () => Promise.resolve(overWindow.now),
  }
  function Orbs() {
    const [focusOpen, set] = useState<string | null>(null)
    setOpen = set
    const toggle = useFocusView(focusOpen, shell)
    return (
      <>
        {['zorbulon', 'quaxle'].map((id) => (
          <button
            key={id}
            type="button"
            data-portal={id}
            onClick={() => {
              toggle(id)
            }}
          >
            {id}
          </button>
        ))}
        <p data-testid="open">{focusOpen ?? 'none'}</p>
      </>
    )
  }
  render(
    <CoreProvider client={client} queryClient={createQueryClient()}>
      <Orbs />
    </CoreProvider>,
  )
  return { calls, orb: (id: string) => screen.getByRole('button', { name: id }) }
}

/** Lets the setting's read land and the timers run. */
async function pass(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

describe('the orbs’ focus view (#392)', () => {
  it('opens on click, closes on the same orb, and swaps on another', async () => {
    vi.useFakeTimers()
    const { calls, orb } = setup('click')
    await pass(0)
    fireEvent.pointerDown(orb('zorbulon'))
    fireEvent.click(orb('zorbulon'))
    fireEvent.click(orb('quaxle'))
    fireEvent.click(orb('quaxle'))
    expect(calls).toEqual(['zorbulon', 'quaxle', null])
  })

  it('under click, the mouse resting on an orb or leaving opens and closes nothing', async () => {
    vi.useFakeTimers()
    const { calls, orb } = setup('click')
    await pass(0)
    fireEvent.mouseOver(orb('zorbulon'))
    await pass(HOVER_OPEN_MS * 2)
    expect(calls).toEqual([])
    fireEvent.click(orb('zorbulon'))
    fireEvent.mouseOut(orb('zorbulon'), { relatedTarget: document.body })
    await pass(LEAVE_CLOSE_MS * 3)
    expect(calls).toEqual(['zorbulon'])
  })

  it('under hover, opens after the rest and closes once the mouse is off the orb and the window', async () => {
    vi.useFakeTimers()
    const overWindow = { now: false }
    const { calls, orb } = setup('hover', overWindow)
    await pass(0)
    fireEvent.mouseOver(orb('zorbulon'))
    await pass(HOVER_OPEN_MS - 1)
    expect(calls).toEqual([])
    await pass(1)
    expect(calls).toEqual(['zorbulon'])

    // Over to the focus window: it stays.
    fireEvent.mouseOut(orb('zorbulon'), { relatedTarget: document.body })
    overWindow.now = true
    await pass(LEAVE_CLOSE_MS * 3)
    expect(calls).toEqual(['zorbulon'])

    // Off both: closed after the delay, not before.
    overWindow.now = false
    await pass(LEAVE_CLOSE_MS - POINTER_POLL_MS)
    expect(calls).toEqual(['zorbulon'])
    await pass(POINTER_POLL_MS * 2)
    expect(calls).toEqual(['zorbulon', null])
  })

  it('opened by Enter, asks for the keyboard and gives it back to its orb on close', async () => {
    vi.useFakeTimers()
    const { calls, orb } = setup('hover')
    await pass(0)
    orb('zorbulon').focus()
    fireEvent.keyDown(orb('zorbulon'), { key: 'Enter' })
    fireEvent.click(orb('zorbulon'))
    expect(calls).toEqual([['zorbulon', true]])
    // Not closed by the mouse being away: the keyboard opened it.
    await pass(LEAVE_CLOSE_MS * 3)
    expect(calls).toHaveLength(1)
    orb('quaxle').focus()
    // Closed (here by its orb again, from another control): the keyboard is back on its orb.
    fireEvent.keyDown(orb('quaxle'), { key: 'Enter' })
    fireEvent.click(orb('zorbulon'))
    expect(calls).toEqual([['zorbulon', true], null])
    expect(document.activeElement).toBe(orb('zorbulon'))
  })
})
