// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { nameFit, NamePlate } from './Plate.tsx'
import { RectsAnswer } from './rects.ts'

afterEach(cleanup)

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height })

describe('the name plate (#595)', () => {
  it('shows the name and the state line in its tone, and a ready portal its name alone', () => {
    const { container } = render(
      <>
        <NamePlate name="Zorbulon" word="Set up in the hub" tone="warn" size="classic" />
        <NamePlate name="Example Portal" word="" tone="good" size="door" />
      </>,
    )
    const [classic, door] = container.querySelectorAll<HTMLElement>('[data-plate]')
    expect(classic?.dataset.size).toBe('classic')
    expect(classic?.textContent).toBe('ZorbulonSet up in the hub')
    expect(classic?.querySelector('small')?.style.color).toBe('var(--wb-tone-warn)')
    expect(door?.textContent).toBe('Example Portal')
    expect(door?.querySelector('small')?.textContent).toBe('')
  })

  it('steps a long name down, then wraps it to two lines, never shortening its words', () => {
    expect(nameFit('Door camera')).toBe('short')
    expect(nameFit('Example Portal')).toBe('mid')
    const long = 'Zorbulon Example Pad'
    expect(long).toHaveLength(20)
    expect(nameFit(long)).toBe('wrap')
    const { container } = render(<NamePlate name={long} word="" tone="good" size="door" />)
    const name = container.querySelector<HTMLElement>('[data-long]')
    expect(name?.dataset.long).toBe('wrap')
    expect(name?.textContent).toBe(long)
  })
})

describe('the shell’s rects (#595)', () => {
  const classic = {
    gate: box(0, 0, 620, 620),
    entered: box(0, 0, 688, 688),
    orbs: [box(0, 0, 72, 72)],
    slots: [],
    focusOpen: null,
    hubOpen: false,
  }

  it('reads an answer from before the door, with no style, as it did', () => {
    const parsed = RectsAnswer.parse(classic)
    expect(parsed.style).toBeUndefined()
    expect(parsed.door).toBeUndefined()
  })

  it('reads the door style and the door’s own rects', () => {
    const door = {
      scale: 1,
      crown: box(40, 0, 760, 760),
      opening: box(116, 380, 608, 620),
      board: box(200, 196, 440, 270),
      body: box(128, 380, 584, 544),
      controls: { hub: box(132, 936, 280, 52), all: box(428, 936, 280, 52) },
      shelf: box(24, 1000, 1392, 148),
      tiers: [10],
      sockets: Array.from({ length: 10 }, (_, i) => box(72 + 136 * i, 1014, 72, 72)),
    }
    const parsed = RectsAnswer.parse({ ...classic, style: 'door', door })
    expect(parsed.style).toBe('door')
    expect(parsed.door?.sockets).toHaveLength(10)
    // A door it cannot read is dropped, never the rest of the answer.
    const broken = RectsAnswer.parse({ ...classic, style: 'door', door: { scale: 1 } })
    expect(broken.door).toBeUndefined()
    expect(broken.orbs).toHaveLength(1)
  })
})
