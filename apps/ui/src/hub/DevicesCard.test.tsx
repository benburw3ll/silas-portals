// @vitest-environment jsdom
// Settings → Devices (#75) against an in-memory core: a name makes a code with its link and the
// time left, the paired devices list with their dates, and Revoke deletes one. Synthetic names.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DevicesCard } from './DevicesCard.tsx'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function fakeCore() {
  const sent: string[] = []
  let devices = [
    {
      id: 'tok_zorbulon',
      name: 'Zorbulon laptop',
      pairedAt: '2026-05-01T12:00:00.000Z',
      lastUsedAt: '2026-05-02T12:00:00.000Z',
      state: 'active',
      children: 2,
    },
  ]
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    const method = init?.method ?? 'GET'
    sent.push(`${method} ${path}`)
    if (path === '/v1/devices/pair' && method === 'POST') {
      const { name } = JSON.parse(typeof init?.body === 'string' ? init.body : '{}') as {
        name: string
      }
      return Promise.resolve(
        json(
          {
            code: 'ABCD-EFGH',
            name,
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
            link: 'https://hub.example.test/pair#ABCD-EFGH',
          },
          201,
        ),
      )
    }
    if (path === '/v1/devices/tok_zorbulon' && method === 'DELETE') {
      devices = []
      return Promise.resolve(new Response(null, { status: 204 }))
    }
    return Promise.resolve(json({ devices, screens: { host: 'hub.example.test', port: 47100 } }))
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), sent }
}

afterEach(cleanup)

describe('DevicesCard (#75)', () => {
  it('pairs a device with a code and its link, lists the paired ones, and revokes one', async () => {
    const core = fakeCore()
    render(
      <CoreProvider client={core.client}>
        <DevicesCard />
      </CoreProvider>,
    )
    expect(await screen.findByText('Zorbulon laptop')).toBeTruthy()
    fireEvent.change(screen.getByLabelText(/Device name/), { target: { value: 'Zorbulon tablet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Pair a device' }))
    const code = await screen.findByRole('status', { name: 'Pairing code' })
    expect(code.textContent).toContain('ABCD-EFGH')
    expect(code.textContent).toMatch(/[45]:\d\d left/)
    expect(code.textContent).toContain('https://hub.example.test/pair#ABCD-EFGH')

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))
    await waitFor(() => {
      expect(screen.getByText('No paired devices.')).toBeTruthy()
    })
    expect(core.sent).toContain('DELETE /v1/devices/tok_zorbulon')
  })
})
