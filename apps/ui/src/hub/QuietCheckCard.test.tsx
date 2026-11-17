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
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { on: boolean }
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

  fireEvent.click(screen.getByText(name))
  await waitFor(() => {
    expect(toggle.getAttribute('aria-checked')).toBe('true')
  })
  expect(patches).toEqual([{ on: true }])

  await waitFor(() => {
    expect((toggle as HTMLButtonElement).disabled).toBe(false)
  })
  fireEvent.click(toggle)
  await waitFor(() => {
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })
  expect(patches).toEqual([{ on: true }, { on: false }])
})
