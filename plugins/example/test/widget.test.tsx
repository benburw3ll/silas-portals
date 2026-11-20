// @vitest-environment jsdom
// The example widget on the portal's page (#468): the pattern for reading useWidgetPage(). A test
// puts a widget on the page place by wrapping it in WidgetPageContext with `page: true`.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { SlotCardContext, WidgetPageContext, type WidgetPage } from '@silas/ui'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { addNote, listNotes } from '../contract.ts'
import Widget, { cards } from '../ui/index.tsx'

afterEach(() => {
  cleanup()
})

function show(page: WidgetPage) {
  const client = new MockCore().client({ plugin: 'example' })
  const widget = createElement(WidgetPageContext.Provider, { value: page }, createElement(Widget))
  return render(createElement(CoreProvider, { client, children: widget }))
}

describe('the example widget on its page', () => {
  it('takes the full width and sets its cards in a row on the page', () => {
    const { container } = show({ page: true, popIn: () => undefined })
    expect(container.querySelector('[data-wb-page="wide"]')).not.toBeNull()
    expect(screen.getByTestId('example-cards').style.gridTemplateColumns).toBe('1fr 1fr')
    expect(screen.getByRole('button', { name: 'Back to the console' })).toBeTruthy()
  })

  it('keeps its column and offers the pop-out in the ring', () => {
    const { container } = show({ page: false, popOut: () => undefined })
    expect(container.querySelector('[data-wb-page]')).toBeNull()
    expect(screen.getByTestId('example-cards').style.gridTemplateColumns).toBe('')
    expect(screen.getByRole('button', { name: 'Open the full page' })).toBeTruthy()
  })
})

describe("the example's tally card (ADR-0032)", () => {
  it('counts the notes, adds one with the write action, and opens below through its slot', async () => {
    const core = new MockCore()
    const notes: { id: number; text: string; createdAt: string }[] = []
    core.handle(listNotes, () => ({ notes: [...notes] }))
    core.handle(addNote, ({ text }) => {
      notes.push({ id: notes.length + 1, text, createdAt: '2026-01-01T00:00:00.000Z' })
      return { id: notes.length }
    })
    let expanded = 0
    const slot = {
      expand: () => {
        expanded++
      },
    }
    const card = createElement(
      SlotCardContext.Provider,
      { value: slot },
      createElement(cards.tally),
    )
    render(
      createElement(CoreProvider, { client: core.client({ plugin: 'example' }), children: card }),
    )
    await screen.findByText('0')
    fireEvent.click(screen.getByRole('button', { name: 'Add a note' }))
    await screen.findByText('1')
    expect(core.calls.filter((c) => c.action === 'example.addNote')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Open below' }))
    await waitFor(() => {
      expect(expanded).toBe(1)
    })
  })
})
