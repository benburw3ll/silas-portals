// @vitest-environment jsdom
// The Settings page's Findings card (#505) on a mock core, with invented findings: each with its
// time, where from and words, a thumbnail that opens the capture, Delete, and the export line.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FindingsCard, type CaptureFetch, type Finding } from './FindingsCard.tsx'

function mockCore() {
  let findings: Finding[] = [
    {
      id: 2,
      text: 'Zorbulon orb hides the gate',
      source: 'hotkey',
      createdAt: '2030-01-02T10:00:00.000Z',
      hasCapture: true,
    },
    {
      id: 1,
      text: 'Example Portal felt slow',
      source: 'telegram',
      createdAt: '2030-01-01T09:00:00.000Z',
      hasCapture: false,
    },
  ]
  const deleted: string[] = []
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (init?.method === 'DELETE') {
      deleted.push(path)
      findings = findings.filter((f) => `/v1/findings/${String(f.id)}` !== path)
      return Promise.resolve(json({ deleted: true }))
    }
    if (path === '/v1/findings') return Promise.resolve(json({ findings }))
    return Promise.resolve(json({ error: 'not_found' }, 404))
  }
  return { client: new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch }), deleted }
}

const PNG = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })

beforeEach(() => {
  // jsdom has no object URLs: an invented one stands in.
  URL.createObjectURL = vi.fn(() => 'blob:zorbulon-capture')
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

function renderCard(capture: CaptureFetch) {
  const core = mockCore()
  render(
    <CoreProvider client={core.client}>
      <FindingsCard capture={capture} />
    </CoreProvider>,
  )
  return core
}

describe('the Findings card', () => {
  it('lists findings with a thumbnail that opens the capture, and deletes one', async () => {
    const asked: number[] = []
    const core = renderCard((id) => {
      asked.push(id)
      return Promise.resolve(PNG)
    })
    expect(await screen.findByText('Zorbulon orb hides the gate')).toBeTruthy()
    expect(screen.getByText('Example Portal felt slow')).toBeTruthy()
    expect(screen.getByText(/· Hotkey$/)).toBeTruthy()
    expect(screen.getByText(/· Telegram$/)).toBeTruthy()
    expect(screen.getByText('cli findings export <folder>')).toBeTruthy()
    // Only the finding with a capture is fetched, and its thumbnail opens it in the card.
    const open = await screen.findByRole('button', { name: 'Open the capture of finding 2' })
    expect(asked).toEqual([2])
    expect(screen.queryByRole('button', { name: /capture of finding 1/ })).toBeNull()
    expect(screen.queryByRole('img', { name: 'The capture of finding 2' })).toBeNull()
    fireEvent.click(open)
    expect(screen.getByRole('img', { name: 'The capture of finding 2' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Delete finding 2' }))
    await waitFor(() => {
      expect(screen.queryByText('Zorbulon orb hides the gate')).toBeNull()
    })
    expect(core.deleted).toEqual(['/v1/findings/2'])
    expect(screen.getByText('Example Portal felt slow')).toBeTruthy()
  })

  it('says when there are none', async () => {
    const empty: typeof globalThis.fetch = () =>
      Promise.resolve(
        new Response(JSON.stringify({ findings: [] }), {
          headers: { 'content-type': 'application/json' },
        }),
      )
    render(
      <CoreProvider
        client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch: empty })}
      >
        <FindingsCard capture={() => Promise.resolve(null)} />
      </CoreProvider>,
    )
    expect(await screen.findByText('No findings yet.')).toBeTruthy()
  })
})
