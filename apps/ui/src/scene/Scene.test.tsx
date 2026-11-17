// @vitest-environment jsdom
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KNOWN_KEY } from './arrival.ts'
import { columnsFor } from './Collection.tsx'
import { fallbackRects, HOVER_MS, Scene, type Rect, type Rects } from './Scene.tsx'
import { IDS, sceneCore } from './testing.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

function stubMotion(reduced: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches: reduced,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

/** The classic gate (these tests are its); with no shell the page draws the door (Door.test). */
function renderScene(opts: Parameters<typeof sceneCore>[0] = {}) {
  const { client, calls } = sceneCore(opts)
  const shell = { focus: vi.fn(), enter: vi.fn() }
  render(
    <CoreProvider client={client} queryClient={createQueryClient()}>
      <Scene
        rects={fallbackRects(innerWidth, innerHeight, 6)}
        shell={shell}
        core={{ client, still: () => Promise.resolve(null) }}
      />
    </CoreProvider>,
  )
  return { shell, calls }
}

/** The orbs are the buttons that say whether their focus view is open. */
const orbs = () => screen.queryAllByRole('button', { pressed: false })
const nth = <T,>(list: readonly T[], i: number): T => {
  const item = list[i]
  if (item === undefined) throw new Error(`no item ${String(i)}`)
  return item
}
/** An orb's wrapper, which carries its motion. */
const wrapOf = (button: HTMLElement): HTMLElement => {
  if (button.parentElement === null) throw new Error('an orb with no wrapper')
  return button.parentElement
}

describe('the scene (#390)', () => {
  it('shows at most the belt limit as orbs, with the gate’s entry and each orb’s focus view (20 portals)', async () => {
    stubMotion(false)
    const { shell } = renderScene()
    await waitFor(() => {
      expect(orbs().map((b) => b.getAttribute('aria-label'))).toEqual([
        'Portal A',
        'Portal B',
        'Portal C, Set up in the hub',
        'Portal D',
        'Portal E',
        'Portal F',
      ])
    })
    // The entry control is a real, named button.
    fireEvent.click(screen.getByRole('button', { name: 'Open the hub' }))
    expect(shell.enter).toHaveBeenCalledWith('widgets', false)
    // An orb asks the shell for its focus view.
    fireEvent.click(nth(orbs(), 1))
    expect(shell.focus).toHaveBeenCalledWith('portal-b')
  })

  it('places each orb’s label in a rect of its own, and a click on it opens the orb (#465)', async () => {
    for (const [w, h] of [
      [1600, 900],
      [900, 1400],
    ] as const) {
      const r = fallbackRects(w, h, 6)
      const labels = r.labels ?? []
      expect(labels).toHaveLength(6)
      const meets = (a: Rect, b: Rect) =>
        a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      for (const l of labels) {
        expect(l.x >= 0 && l.y >= 0 && l.x + l.width <= w && l.y + l.height <= h).toBe(true)
        for (const o of [...r.orbs, ...r.slots, ...labels.filter((x) => x !== l)]) {
          expect(meets(l, o)).toBe(false)
        }
      }
    }
    stubMotion(false)
    const { shell } = renderScene()
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    const label = document.querySelector<HTMLElement>('[data-label="portal-c"]')
    expect(label?.textContent).toBe('Portal CSet up in the hub')
    if (label === null) throw new Error('no label')
    fireEvent.click(label)
    expect(shell.focus).toHaveBeenCalledWith('portal-c')
  })

  it('shows all 20 portals in the collection, and search narrows them', async () => {
    stubMotion(false)
    const { shell } = renderScene()
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    // `/` opens the collection with the search focused.
    fireEvent.keyDown(window, { key: '/' })
    const collection = screen.getByRole('region', { name: 'All portals' })
    const tiles = () => within(within(collection).getByRole('group')).getAllByRole('button')
    expect(tiles()).toHaveLength(20)
    expect(within(collection).getAllByText('Equipped')).toHaveLength(6)
    const search = within(collection).getByRole('searchbox', { name: 'Search portals' })
    expect(document.activeElement).toBe(search)

    fireEvent.change(search, { target: { value: 'portal t' } })
    expect(tiles().map((t) => t.getAttribute('aria-label'))).toEqual(['Portal T'])
    // A tile's click (what Enter on a focused button fires) opens its focus view and closes it.
    fireEvent.click(nth(tiles(), 0))
    expect(shell.focus).toHaveBeenLastCalledWith('portal-t')
    expect(screen.queryByRole('region', { name: 'All portals' })).toBeNull()
  })

  it('shows an off portal unlit, "Off", after the on ones, and offers the hub on its page (#617)', async () => {
    stubMotion(false)
    const { shell, calls } = renderScene({
      off: [{ id: 'zorbulon', name: 'Zorbulon', glyph: 'lamp' }],
    })
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    fireEvent.keyDown(window, { key: '/' })
    const collection = screen.getByRole('region', { name: 'All portals' })
    const tiles = within(within(collection).getByRole('group')).getAllByRole('button')
    expect(tiles).toHaveLength(21)
    const last = nth(tiles, 20)
    expect(last.getAttribute('aria-label')).toBe('Zorbulon, Off')
    expect(last.hasAttribute('data-off')).toBe(true)
    expect(tiles.filter((t) => t.hasAttribute('data-off'))).toEqual([last])
    // Its line is never read: an off portal has none.
    expect(calls).not.toContain('GET /v1/portals/zorbulon/glance/line')

    // Choosing it opens no body; it offers the hub on its page, with the keyboard on the offer.
    fireEvent.click(last)
    expect(shell.focus).not.toHaveBeenCalled()
    expect(shell.enter).not.toHaveBeenCalled()
    const offer = within(collection).getByRole('button', { name: 'Switch on in the hub' })
    await waitFor(() => {
      expect(document.activeElement).toBe(offer)
    })
    fireEvent.click(offer)
    expect(shell.enter).toHaveBeenCalledWith('portals/zorbulon')
    expect(shell.focus).not.toHaveBeenCalled()
  })

  it('keeps one thing open: the collection, a body or the hub (#466)', async () => {
    stubMotion(false)
    const { client } = sceneCore()
    const shell = { focus: vi.fn(), enter: vi.fn(), collection: vi.fn() }
    const base = fallbackRects(1600, 900, 6)
    const view = (rects: Rects) => (
      <CoreProvider client={client} queryClient={createQueryClient()}>
        <Scene rects={rects} shell={shell} />
      </CoreProvider>
    )
    const region = () => screen.queryByRole('region', { name: 'All portals' })
    // With a shell, it asks; the shell's rects say whether it is open, and where.
    const { rerender } = render(view({ ...base, collectionOpen: false }))
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    fireEvent.click(screen.getByRole('button', { name: 'All portals' }))
    expect(shell.collection).toHaveBeenLastCalledWith(true)
    expect(region()).toBeNull()
    const place = { x: 800, y: 100, width: 720, height: 644 }
    rerender(view({ ...base, collection: place, collectionOpen: true }))
    expect(region()?.style.width).toBe('720px')
    expect(region()?.style.left).toBe('800px')
    // A body opened (the shell closed the collection as it opened it).
    fireEvent.click(nth(orbs(), 0))
    expect(shell.focus).toHaveBeenLastCalledWith('portal-a')
    rerender(view({ ...base, collection: place, collectionOpen: false, focusOpen: 'portal-a' }))
    expect(region()).toBeNull()
    cleanup()

    // With no shell, the page keeps the rule itself: the collection closes the body...
    shell.focus.mockClear()
    render(view({ ...base, focusOpen: 'portal-a' }))
    await waitFor(() => {
      expect(orbs()).toHaveLength(5)
    })
    fireEvent.click(screen.getByRole('button', { name: 'All portals' }))
    expect(shell.focus).toHaveBeenLastCalledWith(null)
    expect(region()).not.toBeNull()
    // ...and an orb or the hub closes the collection.
    fireEvent.click(nth(orbs(), 1))
    expect(region()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'All portals' }))
    fireEvent.click(screen.getByRole('button', { name: 'Open the hub' }))
    expect(region()).toBeNull()
  })

  it('arrow keys move the gold ring between tiles, five to a row', async () => {
    stubMotion(false)
    renderScene()
    fireEvent.click(screen.getByRole('button', { name: 'All portals' }))
    const group = await screen.findByRole('group', { name: 'Portals' })
    await waitFor(() => {
      expect(within(group).getAllByRole('button')).toHaveLength(20)
    })
    const current = () =>
      within(group)
        .getAllByRole('button')
        .find((t) => t.getAttribute('aria-current') === 'true')
        ?.getAttribute('aria-label')
    expect(current()).toBe('Portal A, Equipped')
    fireEvent.keyDown(group, { key: 'ArrowDown' })
    expect(current()).toBe('Portal F, Equipped')
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    expect(current()).toBe('Portal G')
    expect(
      within(screen.getByRole('complementary', { name: 'Preview' })).getByText('Portal G'),
    ).toBeTruthy()
    // Up from the first row: back to the search.
    fireEvent.keyDown(group, { key: 'ArrowUp' })
    fireEvent.keyDown(group, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('searchbox', { name: 'Search portals' }))
    // Five a row in the outside stage's 720 px, fewer in a narrower place (#466).
    expect([columnsFor(720), columnsFor(800), columnsFor(520), columnsFor(200)]).toEqual([
      5, 5, 3, 1,
    ])
  })

  it('cues a portal new to the scene once, on its collection tile only', async () => {
    stubMotion(false)
    localStorage.setItem(KNOWN_KEY, JSON.stringify(IDS.slice(0, 19)))
    renderScene()
    fireEvent.click(screen.getByRole('button', { name: 'All portals' }))
    const group = await screen.findByRole('group', { name: 'Portals' })
    await waitFor(() => {
      expect(within(group).getAllByRole('button')).toHaveLength(20)
    })
    const cued = () =>
      within(screen.getByRole('group', { name: 'Portals' }))
        .getAllByRole('button')
        .filter((t) => t.hasAttribute('data-arrived'))
        .map((t) => t.getAttribute('aria-label'))
    expect(cued()).toEqual(['Portal T'])
    // Not on the belt, and not known until the collection has shown it: a reload still cues it.
    expect(orbs().map((b) => b.getAttribute('aria-label'))).not.toContain('Portal T')
    expect(JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '[]')).toHaveLength(19)
    // Closed: the cue is spent, kept as known, and the keyboard is back on "All portals".
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(JSON.parse(localStorage.getItem(KNOWN_KEY) ?? '[]')).toHaveLength(20)
    const reopen = screen.getByRole('button', { name: 'All portals' })
    expect(document.activeElement).toBe(reopen)
    fireEvent.click(reopen)
    expect(cued()).toEqual([])
  })

  it('hover brings one orb forward and leaves the others still', async () => {
    stubMotion(false)
    renderScene()
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    fireEvent.mouseEnter(nth(orbs(), 2))
    const wraps = orbs().map((b) => wrapOf(b))
    expect(wraps[2]?.style.transform).toBe('scale(1.12)')
    expect(wraps[2]?.style.transition).toContain(`${String(HOVER_MS)}ms`)
    for (const w of wraps.filter((_, i) => i !== 2)) expect(w.style.transform).toBe('')
  })

  it('under reduced motion nothing animates', async () => {
    stubMotion(true)
    renderScene()
    await waitFor(() => {
      expect(orbs()).toHaveLength(6)
    })
    fireEvent.mouseEnter(nth(orbs(), 2))
    for (const b of orbs()) {
      expect(wrapOf(b).style.transform).toBe('')
      expect(wrapOf(b).style.transition).toBe('none')
    }
  })
})

describe('the scene dressed (#394)', () => {
  const art = (name: string) => document.querySelector(`[data-art="${name}"]`)

  it.each([
    [false, 'false'],
    [true, 'true'],
  ])(
    'with reduced motion %s, the gate and orbs draw their art (still: %s)',
    async (reduced, still) => {
      stubMotion(reduced)
      renderScene()
      await waitFor(() => {
        expect(orbs().length).toBeGreaterThan(0)
      })
      for (const name of [
        'gate.background',
        'gate.ring',
        'gate.wall',
        'gate.bench',
        'orb.sphere',
      ]) {
        expect(art(name)?.getAttribute('data-still'), name).toBe(still)
      }
      // Each orb's glyph sits in its sphere, inside the button whose border is the state ring.
      for (const b of orbs()) expect(b.querySelector('[data-art="orb.sphere"] svg')).not.toBe(null)
    },
  )

  it('hides the idle figure while a body is inside the ring, and keeps it for the hub screen', async () => {
    stubMotion(false)
    const { client } = sceneCore()
    const idle = fallbackRects(1000, 800, 6)
    const big = { ...idle.gate, width: idle.gate.width * 1.2, height: idle.gate.height * 1.2 }
    const shell = { focus: vi.fn(), enter: vi.fn() }
    const view = (rects: typeof idle) => (
      <CoreProvider client={client} queryClient={createQueryClient()}>
        <Scene rects={{ ...rects, entered: big }} shell={shell} />
      </CoreProvider>
    )
    const { rerender } = render(
      view({ ...idle, focusOpen: IDS[0] ?? 'zorbulon', focusInRing: true }),
    )
    await waitFor(() => {
      expect(orbs().length).toBeGreaterThan(0)
    })
    expect(art('gate.ring')).not.toBe(null)
    expect(art('gate.bench')).toBe(null)
    // The hub opens on its own screen (ADR-0031): the ring stays at idle, the figure with it.
    rerender(view({ ...idle, hubOpen: true }))
    expect(art('gate.bench')).not.toBe(null)
    const gate = screen.getByRole('region', { name: 'The gate' })
    expect(gate.style.width).toBe(`${String(idle.gate.width)}px`)
    expect(gate.getAttribute('data-entered')).toBe('false')
  })

  it('anchors the wall to the work area: the gate box from its left and bottom', () => {
    stubMotion(false)
    const { client } = sceneCore()
    const rects = fallbackRects(1000, innerHeight, 6)
    render(
      <CoreProvider client={client} queryClient={createQueryClient()}>
        <Scene rects={rects} shell={{ focus: vi.fn(), enter: vi.fn() }} />
      </CoreProvider>,
    )
    const wall = art('gate.wall')
    if (!(wall instanceof HTMLElement)) throw new Error('no wall')
    // From the gate's padding box, inside its 14 px border.
    expect(wall.style.left).toBe(`${String(-rects.gate.x - 14)}px`)
    // fallbackRects puts the gate 24 px above the window's bottom.
    expect(wall.style.bottom).toBe('-38px')
  })

  it('opens the hub screen at once from the keyboard, with no swell, and gives the focus back on leaving', () => {
    stubMotion(false)
    const { client } = sceneCore()
    const idle = fallbackRects(1000, 800, 6)
    const big = { ...idle.gate, width: idle.gate.width * 1.2, height: idle.gate.height * 1.2 }
    const shell = { focus: vi.fn(), enter: vi.fn() }
    const view = (hubOpen: boolean) => (
      <CoreProvider client={client} queryClient={createQueryClient()}>
        <Scene rects={{ ...idle, entered: big, hubOpen }} shell={shell} />
      </CoreProvider>
    )
    const { rerender } = render(view(false))
    const control = screen.getByRole('button', { name: 'Open the hub' })
    fireEvent.keyDown(control, { key: 'Enter' })
    fireEvent.click(control)
    const gate = screen.getByRole('region', { name: 'The gate' })
    expect(gate.style.transform).toBe('')
    expect(shell.enter).toHaveBeenCalledWith('widgets', true)
    rerender(view(true))
    // The control again leaves the hub screen.
    fireEvent.click(control)
    expect(shell.enter).toHaveBeenLastCalledWith(null, false)
    control.blur()
    rerender(view(false))
    expect(document.activeElement).toBe(control)
  })
})
