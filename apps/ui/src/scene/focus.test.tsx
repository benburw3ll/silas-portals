// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { FOCUS_CHANNEL } from '../widget/focus.ts'
import { type FocusShell, useFocusView } from './focus.ts'

afterEach(cleanup)

/** Two rows under the hook, and a shell that opens what it is asked to, as scene.rs does. */
function setup() {
  const calls: (string | null | [string, boolean])[] = []
  let setOpen: (id: string | null) => void = () => undefined
  const shell: FocusShell = {
    focus: (plugin, keyboard) => {
      calls.push(keyboard === true && plugin !== null ? [plugin, true] : plugin)
      setOpen(plugin)
    },
  }
  function Rows() {
    const [focusOpen, set] = useState<string | null>(null)
    setOpen = set
    const toggle = useFocusView(focusOpen, shell)
    return (
      <>
        {['zorbulon', 'quaxle'].map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => {
              toggle(id)
            }}
          >
            {id}
          </button>
        ))}
      </>
    )
  }
  render(<Rows />)
  return { calls, row: (id: string) => screen.getByRole('button', { name: id }) }
}

describe('the focus view (#392, #697)', () => {
  it('opens on a click, swaps on another row, and the same row closes it', () => {
    const { calls, row } = setup()
    fireEvent.pointerDown(row('zorbulon'))
    fireEvent.click(row('zorbulon'))
    fireEvent.pointerDown(row('quaxle'))
    fireEvent.click(row('quaxle'))
    fireEvent.click(row('quaxle'))
    expect(calls).toEqual(['zorbulon', 'quaxle', null])
  })

  it('opened by Enter, asks the shell to let the body take the keyboard', () => {
    const { calls, row } = setup()
    fireEvent.keyDown(row('zorbulon'), { key: 'Enter' })
    fireEvent.click(row('zorbulon'))
    fireEvent.pointerDown(row('quaxle'))
    fireEvent.click(row('quaxle'))
    expect(calls).toEqual([['zorbulon', true], 'quaxle'])
  })

  it('closes when the focus page asks for the open portal, and ignores another', async () => {
    const { calls, row } = setup()
    fireEvent.click(row('zorbulon'))
    const page = new BroadcastChannel(FOCUS_CHANNEL)
    try {
      page.postMessage({ close: 'quaxle' })
      await act(() => new Promise((done) => setTimeout(done, 50)))
      expect(calls).toEqual(['zorbulon'])
      page.postMessage({ close: 'zorbulon' })
      await waitFor(() => {
        expect(calls).toEqual(['zorbulon', null])
      })
    } finally {
      page.close()
    }
  })
})
