// @vitest-environment jsdom
// The hooks every portal's widget shares (DC-22): moved here from the portals that each wrote
// their own.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { useFocusRing } from './hooks.ts'

afterEach(cleanup)

function Bare() {
  const { ring, focus } = useFocusRing()
  return (
    <button type="button" {...focus} style={{ all: 'unset', ...ring }}>
      Example
    </button>
  )
}

describe('useFocusRing', () => {
  it('shows the ring for keyboard focus and drops it on blur', () => {
    render(<Bare />)
    const button = screen.getByRole('button', { name: 'Example' })
    expect(button.style.boxShadow).toBe('')
    act(() => {
      button.focus()
    })
    expect(button.style.boxShadow).toBe('var(--wb-focus)')
    fireEvent.blur(button)
    expect(button.style.boxShadow).toBe('')
  })
})
