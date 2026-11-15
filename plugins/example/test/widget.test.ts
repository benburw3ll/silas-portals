// @vitest-environment jsdom
// The example widget on the portal's page (#468): the pattern for reading useWidgetPage(). A test
// puts a widget on the page place by wrapping it in WidgetPageContext with `page: true`.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { WidgetPageContext, type WidgetPage } from '@silas/ui'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import Widget from '../ui/index.tsx'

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
    expect(screen.getByRole('button', { name: 'Back to the ring' })).toBeTruthy()
  })

  it('keeps its column and offers the pop-out in the ring', () => {
    const { container } = show({ page: false, popOut: () => undefined })
    expect(container.querySelector('[data-wb-page]')).toBeNull()
    expect(screen.getByTestId('example-cards').style.gridTemplateColumns).toBe('')
    expect(screen.getByRole('button', { name: 'Open the full page' })).toBeTruthy()
  })
})
