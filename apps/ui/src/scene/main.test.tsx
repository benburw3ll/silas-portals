// @vitest-environment jsdom
// The scene page in the app: a first scene_rects that fails is asked again, so the console draws
// without waiting for the shell to place the scene again; the failure is logged once. Then the
// shell's changes come by wb:scene, each with its move's seq (ADR-0069).
import { invoke } from '@tauri-apps/api/core'
import { act, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

const RECTS = { focusOpen: null, hubOpen: false }

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }))
vi.mock('@silas/sdk/react', async (original) => {
  const client = { events: { subscribe: () => () => undefined } }
  return { ...(await original<object>()), useCore: () => client }
})
vi.mock('../Booted.tsx', () => ({
  Booted: ({ children }: { children: unknown }) => children,
}))
vi.mock('./Scene.tsx', () => ({
  Scene: ({ rects }: { rects: unknown }) => <p data-testid="scene">{JSON.stringify(rects)}</p>,
}))

afterEach(() => {
  vi.restoreAllMocks()
})

it('asks for the rects again when the first answer fails, and logs it once', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  // The shell refuses scene_rects for a moment from the first ask (the mount's), then answers.
  let failing: boolean | undefined
  vi.mocked(invoke).mockImplementation((cmd: string) => {
    if (cmd !== 'scene_rects') return Promise.resolve(null)
    if (failing === undefined) {
      failing = true
      setTimeout(() => (failing = false), 100)
    }
    return failing ? Promise.reject(new Error('not yet')) : Promise.resolve(RECTS)
  })
  document.body.innerHTML = '<div id="root"></div>'
  await import('./main.tsx')
  expect(await screen.findByTestId('scene', {}, { timeout: 3000 })).toHaveProperty(
    'textContent',
    JSON.stringify(RECTS),
  )
  const asked = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'scene_rects')
  expect(asked.length).toBeGreaterThan(1)
  expect(errors.mock.calls.filter(([m]) => String(m).includes('no rects'))).toHaveLength(1)
})

// After the first: the page is up, and the shell sends its changes.
it('draws the newest change, ignores an older one, and keeps the move a change started', async () => {
  const scene = await screen.findByTestId('scene')
  const shown = () =>
    JSON.parse(scene.textContent) as { focusOpen: string | null; motion?: unknown }
  const send = (detail: unknown) => {
    act(() => {
      window.dispatchEvent(new CustomEvent('wb:scene', { detail }))
    })
  }
  const moved = (seq: number, ms = 520) => ({
    ...RECTS,
    motion: { ms, stagger: 24, most: 144, seq },
  })
  send(moved(5))
  expect(shown().motion).toEqual({ ms: 520, stagger: 24, most: 144, seq: 5 })
  // An older change, late: ignored.
  send({ ...moved(4), focusOpen: 'portal-b' })
  expect(shown().focusOpen).toBeNull()
  // The same change again (the scene_rects answer to it): its rects, and the move it started.
  send({ ...moved(5, 0), focusOpen: 'portal-b' })
  expect(shown()).toMatchObject({ focusOpen: 'portal-b', motion: { ms: 520, seq: 5 } })
  // The next change jumps when it says so; an answer with no move is a jump.
  send(moved(6, 0))
  expect(shown().motion).toMatchObject({ ms: 0, seq: 6 })
  send(RECTS)
  expect(shown().motion).toBeUndefined()
})
