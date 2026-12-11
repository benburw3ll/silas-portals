// @vitest-environment jsdom
// The System page's Findings card (#505) on a mock core, with invented findings: each with its
// time, where from and words, a thumbnail that opens the capture, Delete, and the export line.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FindingsCard, type CaptureFetch, type Finding } from './FindingsCard.tsx'

const at = '2030-01-02T10:00:00.000Z'
const TWO: Finding[] = [
  { id: 2, text: 'Zorbulon orb hides the gate', source: 'hotkey', createdAt: at, hasCapture: true },
  { id: 1, text: 'Example Portal felt slow', source: 'telegram', createdAt: at, hasCapture: false },
]

/** A mock core holding `start`, and the capture fetch the card is given. */
function renderCard(start: Finding[], capture: CaptureFetch) {
  let findings = start
  const deleted: string[] = []
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname
    if (init?.method === 'DELETE') {
      deleted.push(path)
      findings = findings.filter((f) => `/v1/findings/${String(f.id)}` !== path)
      return Promise.resolve(json({ deleted: true }))
    }
    return Promise.resolve(json({ findings }))
  }
  render(
    <CoreProvider client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}>
      <FindingsCard capture={capture} />
    </CoreProvider>,
  )
  return deleted
}

beforeEach(() => {
  // jsdom has no object URLs: an invented one stands in.
  URL.createObjectURL = vi.fn(() => 'blob:zorbulon-capture')
  URL.revokeObjectURL = vi.fn()
})
afterEach(cleanup)

describe('the Findings card', () => {
  it('lists findings with a thumbnail that opens the capture, and deletes one', async () => {
    const asked: number[] = []
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: 'image/png' })
    const deleted = renderCard(TWO, (id) => {
      asked.push(id)
      return Promise.resolve(png)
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

    // Delete asks first (#824): one press removes nothing, and Keep takes it back.
    fireEvent.click(screen.getByRole('button', { name: 'Delete finding 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep finding 2' }))
    expect(screen.queryByRole('button', { name: 'Yes, delete finding 2' })).toBeNull()
    expect(deleted).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Delete finding 2' }))
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete finding 2' }))
    await waitFor(() => {
      expect(screen.queryByText('Zorbulon orb hides the gate')).toBeNull()
    })
    expect(deleted).toEqual(['/v1/findings/2'])
    expect(screen.getByText('Example Portal felt slow')).toBeTruthy()
  })

  it('shows the newest 20, and says when a capture is unavailable', async () => {
    const many = Array.from({ length: 22 }, (_, i): Finding => ({
      id: 22 - i,
      text: `Zorbulon note ${String(22 - i)}`,
      source: 'hotkey',
      createdAt: at,
      hasCapture: i === 0,
    }))
    renderCard(many, () => Promise.resolve(null))
    expect(await screen.findByText('Capture unavailable')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /^Delete/ })).toHaveLength(20)
    expect(screen.queryByText('Zorbulon note 2')).toBeNull()
    expect(screen.getByText(/^2 older ones:/)).toBeTruthy()
  })

  it('stops a capture download when the card goes (UG-6)', async () => {
    const signals: AbortSignal[] = []
    renderCard(TWO, (_id, signal) => {
      signals.push(signal)
      return new Promise<Blob | null>(() => undefined)
    })
    expect(await screen.findByText('Zorbulon orb hides the gate')).toBeTruthy()
    await waitFor(() => {
      expect(signals.map((s) => s.aborted)).toEqual([false])
    })
    cleanup()
    expect(signals.map((s) => s.aborted)).toEqual([true])
  })

  it('says when there are none', async () => {
    renderCard([], () => Promise.resolve(null))
    expect(await screen.findByText('No findings yet.')).toBeTruthy()
  })
})
