// @vitest-environment jsdom
// The quiet check's switch (#513) against an in-memory core: one name, and a click on its words
// or on the switch saves once.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { QuietCheckCard } from './QuietCheckCard.tsx'

afterEach(cleanup)

it('has one name, and a click on its words or the switch saves once', async () => {
  let on = false
  const patches: unknown[] = []
  const fetch: typeof globalThis.fetch = (_input, init) => {
    if (init?.method === 'PATCH' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { on: boolean }
      patches.push(body)
      on = body.on
    }
    return Promise.resolve(
      new Response(JSON.stringify({ on }), { headers: { 'content-type': 'application/json' } }),
    )
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 'test', fetch })
  render(
    <CoreProvider client={client}>
      <QuietCheckCard />
    </CoreProvider>,
  )
  const name = 'Ask once when a portal goes quiet'
  const toggle = await screen.findByRole('switch', { name })
  expect(screen.getAllByRole('switch')).toHaveLength(1)

  /** Waits until the save is done and the switch shows it, then a moment more for a stray one. */
  const settled = async (checked: string) => {
    await waitFor(() => {
      expect(toggle.getAttribute('aria-checked')).toBe(checked)
      expect((toggle as HTMLButtonElement).disabled).toBe(false)
    })
    await new Promise((r) => setTimeout(r, 50))
  }

  fireEvent.click(screen.getByText(name))
  await settled('true')
  expect(patches).toEqual([{ on: true }])

  fireEvent.click(toggle)
  await settled('false')
  expect(patches).toEqual([{ on: true }, { on: false }])
})
