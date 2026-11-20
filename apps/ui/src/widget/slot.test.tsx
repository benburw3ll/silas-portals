// @vitest-environment jsdom
// A card slot's page (ADR-0032): the portal's card from its UI module's `cards`, in the slot's
// frame, with useSlotCard().expand; a card the module doesn't offer says so plainly.
import { CoreProvider } from '@silas/sdk/react'
import { MockCore } from '@silas/sdk/testing'
import { useSlotCard } from '@silas/ui'
import { cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { NO_CARD, SlotCard } from './slot.tsx'

afterEach(cleanup)

function Zorbulon() {
  const { expand } = useSlotCard()
  return createElement('button', { type: 'button', onClick: expand }, 'Zorbulon switch')
}

const load = () => Promise.resolve({ default: () => null, cards: { rooms: Zorbulon } })

function show(card: string) {
  const client = new MockCore().client({ plugin: 'zorbulon' })
  const page = createElement(SlotCard, { plugin: 'zorbulon', card, load })
  return render(createElement(CoreProvider, { client, children: page }))
}

describe('the slot card page', () => {
  it("draws the portal's card in the slot's frame", async () => {
    const { container } = show('rooms')
    await screen.findByRole('button', { name: 'Zorbulon switch' })
    expect(container.querySelector('[data-glance-shape="card"]')).not.toBeNull()
    // A console tile like the ones beside it (#880): the console family and the tile's rules.
    const tile = container.querySelector('[data-wb-family]')
    expect(tile?.getAttribute('data-wb-family')).toBe('console')
    expect(tile?.getAttribute('data-variant')).toBe('console')
    expect(tile?.firstElementChild?.tagName).toBe('SECTION')
  })

  it('says plainly when the module offers no card by that name', async () => {
    show('toString')
    await screen.findByText(NO_CARD)
  })
})
