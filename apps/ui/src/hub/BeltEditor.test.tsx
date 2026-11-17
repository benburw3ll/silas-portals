// @vitest-environment jsdom
// The belt editor (#596). jsdom has no layout, so the drag's rects are fed through `measure`:
// a shelf 600 wide at y 0 to 120, its sockets 100 wide in a row.
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BeltEditor, dropAt, moveTo, type BeltPatchOut } from './BeltEditor.tsx'

afterEach(cleanup)

const PORTALS = [
  { id: 'zorbulon', name: 'Example Portal', on: true },
  { id: 'blarnik', name: 'Second Example', on: true },
  { id: 'quuxle', name: 'Third Example', on: true },
  { id: 'flomp', name: 'Fourth Example', on: true },
]
const SHELF = { x: 0, y: 0, width: 600, height: 120 }
const sockets = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ x: i * 100, y: 0, width: 100, height: 120 }))

function renderEditor(order: string[], limit = 6) {
  const onSave = vi.fn((patch: BeltPatchOut) => Promise.resolve(patch))
  const view = render(
    <BeltEditor
      belt={{ limit, order }}
      portals={PORTALS}
      onSave={onSave}
      measure={() => ({ shelf: SHELF, sockets: sockets(limit) })}
    />,
  )
  return { onSave, view }
}
const orb = (name: RegExp) => screen.getByRole('button', { name })
const said = () => screen.getByRole('status').textContent
/** A drag from `el` to (x, y), through the editor's own handlers. */
async function drag(el: HTMLElement, x: number, y: number) {
  fireEvent.pointerDown(el, { button: 0, pointerId: 1, clientX: 50, clientY: 60 })
  fireEvent.pointerMove(el, { pointerId: 1, clientX: x, clientY: y })
  await act(async () => {
    fireEvent.pointerUp(el, { pointerId: 1, clientX: x, clientY: y })
    await Promise.resolve()
  })
}

describe('the belt editor (#596)', () => {
  it('finds the socket under the pointer, or off the shelf', () => {
    expect(dropAt({ x: 250, y: 60 }, SHELF, sockets(6))).toBe(2)
    expect(dropAt({ x: 590, y: 10 }, SHELF, sockets(6))).toBe(5)
    expect(dropAt({ x: 250, y: 200 }, SHELF, sockets(6))).toBe('off')
    expect(moveTo(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
    expect(moveTo(['a', 'b'], 'c', 9)).toEqual(['a', 'b', 'c'])
  })

  it('sends the order with an orb dragged to another socket', async () => {
    const { onSave } = renderEditor(['zorbulon', 'blarnik', 'quuxle'])
    await drag(orb(/^Example Portal, place 1/), 250, 60)
    expect(onSave).toHaveBeenCalledWith({ order: ['blarnik', 'quuxle', 'zorbulon'] })
    expect(said()).toBe('Example Portal moved to place 3 of 6')
  })

  it('equips a listed portal dropped on an empty socket, and unequips an orb dragged off', async () => {
    const { onSave } = renderEditor(['zorbulon'])
    const listed = screen.getByRole('button', { name: 'Equip Third Example' })
    fireEvent.pointerDown(listed, { button: 0, pointerId: 1, clientX: 50, clientY: 300 })
    fireEvent.pointerMove(listed, { pointerId: 1, clientX: 450, clientY: 60 })
    fireEvent.pointerUp(listed, { pointerId: 1, clientX: 450, clientY: 60 })
    // The click a drag ends in, which follows its pointerup, equips nothing more.
    fireEvent.click(listed)
    await act(async () => {
      await Promise.resolve()
    })
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(onSave).toHaveBeenLastCalledWith({ order: ['zorbulon', 'quuxle'] })
    expect(said()).toBe('Third Example equipped at place 2 of 6')
    await drag(orb(/^Example Portal, place 1/), 250, 400)
    expect(onSave).toHaveBeenLastCalledWith({ order: [] })
    expect(onSave).toHaveBeenCalledTimes(2)
  })

  it('changes the limit within 1 to 12, minus disabled while the belt fills it', () => {
    const { onSave, view } = renderEditor(['zorbulon'], 1)
    expect(screen.getByRole('button', { name: 'One socket fewer' })).toHaveProperty(
      'disabled',
      true,
    )
    fireEvent.click(screen.getByRole('button', { name: 'One socket more' }))
    expect(onSave).toHaveBeenLastCalledWith({ limit: 2 })
    view.unmount()
    const top = renderEditor([], 12)
    expect(screen.getByRole('button', { name: 'One socket more' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'One socket fewer' }))
    expect(top.onSave).toHaveBeenLastCalledWith({ limit: 11 })
  })

  it('picks up, moves, drops, cancels and unequips from the keyboard, saying each', async () => {
    const { onSave } = renderEditor(['zorbulon', 'blarnik', 'quuxle'])
    const first = orb(/^Example Portal/)
    fireEvent.keyDown(first, { key: ' ' })
    expect(said()).toMatch(/^Example Portal picked up at place 1 of 6/)
    fireEvent.keyDown(orb(/^Example Portal/), { key: 'ArrowRight' })
    fireEvent.keyDown(orb(/^Example Portal/), { key: 'ArrowRight' })
    expect(said()).toBe('Example Portal over place 3 of 6')
    await act(async () => {
      fireEvent.keyDown(orb(/^Example Portal/), { key: 'Enter' })
      await Promise.resolve()
    })
    expect(onSave).toHaveBeenLastCalledWith({ order: ['blarnik', 'quuxle', 'zorbulon'] })
    expect(said()).toBe('Example Portal moved to place 3 of 6')

    fireEvent.keyDown(orb(/^Second Example/), { key: 'Enter' })
    fireEvent.keyDown(orb(/^Second Example/), { key: 'ArrowRight' })
    fireEvent.keyDown(orb(/^Second Example/), { key: 'Escape' })
    expect(said()).toBe('Second Example put back at place 2 of 6')
    await act(async () => {
      fireEvent.keyDown(orb(/^Third Example/), { key: 'Delete' })
      await Promise.resolve()
    })
    expect(onSave).toHaveBeenLastCalledWith({ order: ['zorbulon', 'blarnik'] })
    expect(said()).toBe('Third Example unequipped')
    expect(onSave).toHaveBeenCalledTimes(2)
    // A listed portal is equipped with Enter (its button's click).
    fireEvent.click(screen.getByRole('button', { name: 'Equip Fourth Example' }))
    expect(onSave).toHaveBeenLastCalledWith({ order: ['zorbulon', 'blarnik', 'quuxle', 'flomp'] })
  })

  it('shows a change at once, and puts the shelf back and says why when it is refused', async () => {
    let refuse: (err: Error) => void = () => undefined
    const onSave = vi.fn(
      () =>
        new Promise((_, reject) => {
          refuse = reject
        }),
    )
    render(
      <BeltEditor
        belt={{ limit: 6, order: ['zorbulon', 'blarnik'] }}
        portals={PORTALS}
        onSave={onSave}
        measure={() => ({ shelf: SHELF, sockets: sockets(6) })}
      />,
    )
    const names = () =>
      within(screen.getByRole('list', { name: 'On the belt' }))
        .getAllByRole('button')
        .map((b) => b.getAttribute('aria-label'))
    await drag(orb(/^Example Portal, place 1/), 150, 60)
    expect(onSave).toHaveBeenCalledWith({ order: ['blarnik', 'zorbulon'] })
    // While the save is on its way: moved, and the next change waits for it.
    expect(names()).toEqual(['Second Example, place 1 of 6', 'Example Portal, place 2 of 6'])
    expect(screen.getByRole('button', { name: 'One socket more' })).toHaveProperty('disabled', true)
    await act(async () => {
      refuse(new Error('Example refusal'))
      await Promise.resolve()
    })
    expect(names()).toEqual(['Example Portal, place 1 of 6', 'Second Example, place 2 of 6'])
    expect(said()).toBe('Not saved: Example refusal. The shelf is back as it was.')
  })
})
