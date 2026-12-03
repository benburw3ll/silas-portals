// @vitest-environment jsdom
// The body's Items card (#1379): the phone and each item by the named place it reached or left,
// Rename and Remove, and the steps in place of blanks. Invented values only: Place A, Item A,
// Item B.
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { removeItem, renameItem, type Item } from '../contract.ts'
import { ago, coreOf, findMyOf, HOUR, MIN, PLACE_A, show } from './find-my-body.tsx'

afterEach(() => {
  cleanup()
})

const ITEM_A: Item = {
  id: 'item-a',
  label: 'Item A',
  last: { kind: 'at', placeId: PLACE_A.id, at: ago(5 * HOUR) },
  reportedAt: ago(2 * HOUR + 30_000),
  hasKey: true,
}
const ITEM_B: Item = { id: 'item-b', label: 'Item B', last: null, reportedAt: null, hasKey: true }
const signedIn = findMyOf({
  phone: {
    state: 'signed_in',
    deviceId: 'device-a',
    last: { kind: 'at', placeId: PLACE_A.id, at: ago(3 * HOUR) },
    seenAt: ago(12 * MIN + 10_000),
  },
  items: { state: 'signed_in', keys: 2 },
})

describe('the Items card', () => {
  it('lists each item and the phone where they are, with no coordinate or map link', async () => {
    show(
      coreOf(
        () => signedIn,
        () => [ITEM_A, ITEM_B],
      ),
    )
    const rows = await screen.findByTestId('presence-items')
    await waitFor(() => {
      expect(rows.textContent).toMatch(/Item AAt Place A since .+ · reported 2 h ago/)
    })
    expect(rows.textContent).toMatch(/Item BNot at a place you named/)
    expect(screen.getByTestId('presence-phone').textContent).toMatch(
      /^PhoneAt Place A since .+ · seen 12 min ago$/,
    )
    // "What is kept" counts the items' reports and moves too.
    await screen.findByText(/^Items' last reports \(a day at most\): 1, /)
    expect(screen.getByText(/^Items' arrivals and departures: 2, /)).toBeTruthy()
    // Place A's coordinates are in the answers, never on screen; and nothing links to a map.
    expect(document.body.textContent).not.toMatch(/0\.123|0\.654/)
    expect(document.querySelectorAll('a, [href]')).toHaveLength(0)
  })

  it('renames an item in place, and removes one only after asking', async () => {
    let list = [ITEM_A, ITEM_B]
    const core = coreOf(
      () => signedIn,
      () => list,
    )
      .handle(renameItem, ({ id, label }) => {
        list = list.map((i) => (i.id === id ? { ...i, label } : i))
        return { items: list }
      })
      .handle(removeItem, ({ id }) => {
        list = list.filter((i) => i.id !== id)
        return { items: list }
      })
    show(core)
    fireEvent.click(await screen.findByRole('button', { name: 'Rename Item A' }))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Item C' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === renameItem.name)?.input).toEqual({
        id: 'item-a',
        label: 'Item C',
      })
    })
    // Remove asks once more and says the key goes too: nothing is sent on the first press.
    fireEvent.click(screen.getByRole('button', { name: 'Remove Item B' }))
    expect(screen.getByRole('group', { name: 'Remove Item B?' }).textContent).toMatch(
      /Its key is deleted too/,
    )
    expect(core.calls.some((c) => c.action === removeItem.name)).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, remove' }))
    await waitFor(() => {
      expect(core.calls.find((c) => c.action === removeItem.name)?.input).toEqual({ id: 'item-b' })
    })
    await waitFor(() => {
      expect(screen.getByTestId('presence-items').textContent).not.toMatch(/Item B/)
    })
  })

  it('shows a step with one button in place of the list: a new code, or no key yet', async () => {
    const fm = findMyOf({ items: { state: 'reauth_needed', keys: 2 } })
    const again = show(
      coreOf(
        () => fm,
        () => [ITEM_A, ITEM_B],
      ),
    )
    const step = await screen.findByTestId('presence-items-step')
    expect(step.textContent).toMatch(/^Apple wants a new code for the items\./)
    expect(
      within(step)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Sign in again'])
    expect(screen.queryByTestId('presence-items')).toBeNull()
    // Its button opens the items' sign-in in the Apple card.
    fireEvent.click(within(step).getByRole('button'))
    await screen.findByRole('form', { name: 'Sign in to Apple for the items' })
    again.unmount()

    // No key ever added: the step opens the "Add items" fold.
    show(coreOf(() => findMyOf({ items: { state: 'signed_in', keys: 0 } })))
    const none = await screen.findByTestId('presence-items-step')
    expect(
      within(none)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['Add items from your export'])
    fireEvent.click(within(none).getByRole('button'))
    await screen.findByRole('button', { name: 'Choose the export' })
  })
})
