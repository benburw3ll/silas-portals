// @vitest-environment jsdom
// The finding box (#505) on a fake shell: Enter hands the trimmed line over once, Escape closes,
// an empty line does nothing, and a refusal keeps the words with the shell's reason.
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FindingBox, type FindingShell } from './FindingBox.tsx'

function fakeShell(refuse?: string) {
  const saved: string[] = []
  let closed = 0
  const shell: FindingShell = {
    save: (text) => {
      saved.push(text)
      return refuse === undefined ? Promise.resolve() : Promise.reject(new Error(refuse))
    },
    close: () => {
      closed++
    },
  }
  return { shell, saved, closed: () => closed }
}

afterEach(cleanup)

describe('the finding box', () => {
  it('sends the line on Enter, ignores an empty one, and closes on Escape', async () => {
    const s = fakeShell()
    render(<FindingBox shell={s.shell} />)
    const field = screen.getByRole('textbox', { name: 'Save a finding' })
    expect(document.activeElement).toBe(field)
    fireEvent.keyDown(field, { key: 'Enter' })
    expect(s.saved).toEqual([])
    fireEvent.change(field, { target: { value: '  Zorbulon orb hides the gate  ' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    await waitFor(() => {
      expect(s.saved).toEqual(['Zorbulon orb hides the gate'])
    })
    // Until the shell closes the box it says it took the line (#882).
    expect(screen.getByText('Saving…')).toBeTruthy()
    // Saved: a second Enter before the shell closes the box saves nothing more.
    fireEvent.keyDown(field, { key: 'Enter' })
    await Promise.resolve()
    expect(s.saved).toHaveLength(1)
    expect(document.activeElement).toBe(field)
    fireEvent.keyDown(field, { key: 'Escape' })
    expect(s.closed()).toBe(1)
  })

  it('leaves the Enter and Escape of an input method composition to it (UG-4)', () => {
    const s = fakeShell()
    render(<FindingBox shell={s.shell} />)
    const field = screen.getByRole('textbox', { name: 'Save a finding' })
    fireEvent.change(field, { target: { value: 'Zorbulon half-typed' } })
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true })
    expect(s.saved).toEqual([])
    expect(s.closed()).toBe(0)
    expect(screen.queryByText('Saving…')).toBeNull()
  })

  it('keeps the words and says why when the shell refuses', async () => {
    const s = fakeShell('Core is not running.')
    render(<FindingBox shell={s.shell} />)
    const field = screen.getByRole('textbox', { name: 'Save a finding' })
    fireEvent.change(field, { target: { value: 'Example Portal felt slow' } })
    fireEvent.keyDown(field, { key: 'Enter' })
    expect((await screen.findByRole('alert')).textContent).toBe('Not saved: Core is not running.')
    expect((field as HTMLInputElement).value).toBe('Example Portal felt slow')
    expect(s.closed()).toBe(0)
  })
})
