// @vitest-environment jsdom
// The tower door (#595): the page at the shell's door rects (here doorRects, the shell's rule cut
// down, on a 2560 by 1440 window), against the stand-in core of testing.ts.
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { doorRects } from './door.ts'
import { fallbackRects, Scene, type Rects } from './Scene.tsx'
import { sceneCore, type SceneCoreOptions } from './testing.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function stubMotion(reduced: boolean) {
  vi.stubGlobal('matchMedia', () => ({
    matches: reduced,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }))
}

function renderDoor(opts: SceneCoreOptions & { rects?: Rects | null; reduced?: boolean } = {}) {
  stubMotion(opts.reduced ?? false)
  const core = sceneCore(opts)
  const shell = { focus: vi.fn(), enter: vi.fn() }
  const rects = opts.rects === undefined ? doorRects(2560, 1440, 9, 12) : opts.rects
  render(
    <CoreProvider client={core.client} queryClient={createQueryClient()}>
      <Scene
        rects={rects}
        shell={shell}
        core={{ client: core.client, still: () => Promise.resolve(null) }}
      />
    </CoreProvider>,
  )
  return { ...core, shell }
}

const orbs = () => screen.queryAllByRole('button', { pressed: false })
const board = () => screen.getByRole('status')
const px = (el: HTMLElement, k: 'left' | 'top' | 'width') => Number.parseFloat(el.style[k])

describe('the tower door (#595)', () => {
  it('draws 12 sockets for 9 orbs and a limit of 12, each plate under its orb', async () => {
    renderDoor({ limit: 12, belt: 9 })
    await waitFor(() => {
      expect(orbs()).toHaveLength(9)
    })
    expect(document.querySelectorAll('[data-socket="empty"]')).toHaveLength(3)
    const plates = [...document.querySelectorAll<HTMLElement>('[data-label]')]
    expect(plates).toHaveLength(9)
    for (const [i, button] of orbs().entries()) {
      const socket = button.parentElement
      const plate = plates[i]
      if (socket === null || plate === undefined) throw new Error('no socket or plate')
      expect(plate.dataset.label).toBe(button.dataset.portal)
      // Centred on its orb, and below it.
      expect(px(plate, 'left') + px(plate, 'width') / 2).toBe(
        px(socket, 'left') + px(socket, 'width') / 2,
      )
      expect(px(plate, 'top')).toBeGreaterThanOrEqual(px(socket, 'top') + px(socket, 'width'))
    }
  })

  it('keeps "Set up in the hub" and a 20-character name whole (their fit: the e2e plate check)', async () => {
    const long = 'Zorbulon Example Pad'
    renderDoor({ limit: 9, names: { 'portal-a': long } })
    await waitFor(() => {
      expect(orbs()).toHaveLength(9)
    })
    const plateOf = (id: string) => document.querySelector(`[data-label="${id}"]`)
    expect(plateOf('portal-a')?.textContent).toBe(long)
    expect(plateOf('portal-a')?.querySelector('[data-long]')?.getAttribute('data-long')).toBe(
      'wrap',
    )
    expect(plateOf('portal-c')?.textContent).toBe('Portal CSet up in the hub')
  })

  it('shows the belt on the board idle, and a portal’s glance on hover or focus', async () => {
    renderDoor({ limit: 9, views: true })
    await waitFor(() => {
      expect(board().textContent).toContain('9 portals on the belt')
    })
    expect(board().textContent).toContain('8 ready · 1 set up in the hub')
    const b = orbs()[1]
    if (b === undefined) throw new Error('no orb')
    fireEvent.focus(b)
    await waitFor(() => {
      expect(board().textContent).toContain('portal-b reading')
    })
    expect(board().textContent).toContain('Portal B')
    fireEvent.blur(b)
    expect(board().textContent).toContain('9 portals on the belt')
    // Over its plate too.
    const plate = document.querySelector('[data-label="portal-d"]')
    if (plate === null) throw new Error('no plate')
    fireEvent.mouseEnter(plate)
    await waitFor(() => {
      expect(board().textContent).toContain('portal-d reading')
    })
  })

  it('draws today’s gate for the classic style, or none, or a door it cannot use', async () => {
    for (const style of ['classic', undefined, 'door']) {
      const rects = { ...fallbackRects(1600, 900, 6), style }
      renderDoor({ rects })
      await waitFor(() => {
        expect(orbs()).toHaveLength(6)
      })
      // The classic ring: no shelf, the orbs' words in their label rects, the swell attribute.
      expect(document.querySelector('[data-shelf]')).toBeNull()
      expect(screen.getByRole('region', { name: 'The gate' }).dataset.entered).toBe('false')
      expect(document.querySelector('[data-plate]')?.getAttribute('data-size')).toBe('classic')
      cleanup()
    }
  })

  it('keeps the door still under reduced motion, and says offline in words', async () => {
    const { mock } = renderDoor({ limit: 9, reduced: true })
    await waitFor(() => {
      expect(orbs()).toHaveLength(9)
    })
    const door = screen.getByRole('region', { name: 'The gate' })
    expect(door.dataset.still).toBe('true')
    for (const b of orbs()) expect(b.style.transition).toBe('none')
    act(() => {
      mock.disconnect({ stayDown: true })
    })
    await waitFor(() => {
      expect(board().textContent).toContain('Offline')
    })
    expect(board().textContent).toContain('Silas cannot reach the core.')
  })

  it('puts "Open the hub" first for the keyboard, with no shell too', async () => {
    renderDoor({ rects: null })
    await waitFor(() => {
      expect(orbs().length).toBeGreaterThan(0)
    })
    const buttons = screen.getAllByRole('button')
    expect(buttons[0]?.textContent).toBe('Open the hub')
    expect(buttons[1]?.textContent).toBe('All portals')
    expect(document.querySelector('[data-shelf]')).not.toBeNull()
  })
})
