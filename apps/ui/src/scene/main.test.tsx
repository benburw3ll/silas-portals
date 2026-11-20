// @vitest-environment jsdom
// The scene page in the app: a first scene_rects that fails is asked again, so the console draws
// without waiting for the shell to place the scene again; the failure is logged once.
import { invoke } from '@tauri-apps/api/core'
import { screen } from '@testing-library/react'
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
