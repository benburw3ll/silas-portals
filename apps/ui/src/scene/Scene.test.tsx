// @vitest-environment jsdom
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { HOVER_MS, Scene } from './Scene.tsx'
import { sceneCore } from './testing.ts'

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

function renderScene() {
  const { client } = sceneCore()
  const shell = { focus: vi.fn(), enter: vi.fn() }
  render(
    <CoreProvider client={client} queryClient={createQueryClient()}>
      <Scene rects={null} shell={shell} />
    </CoreProvider>,
  )
  return { shell }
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
  it('shows at most the belt limit as orbs, with the gate’s entry and each orb’s focus view', async () => {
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
    expect(shell.enter).toHaveBeenCalledWith('widgets')
    // An orb asks the shell for its focus view.
    fireEvent.click(nth(orbs(), 1))
    expect(shell.focus).toHaveBeenCalledWith('portal-b')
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
