// @vitest-environment jsdom
// The Inbox card with a kind's own buttons (#513): the quiet check's question shows Make it
// easier, Pause it and Leave it in place of Approve, Edit and Decline, and a press sends its
// choice. Synthetic proposals only.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider, createQueryClient } from '@silas/sdk/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { InboxCard } from './Inbox.tsx'
import { useMemoryFacts } from './memoryApi.ts'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const checkin = {
  id: 7,
  kind: 'checkin',
  portal: 'zorbulon',
  from: 'silas',
  title: 'You have not used Example Portal for 5 days',
  why: 'Used on 12 of the last 28 days, none of the last 5.',
  change: 'Make it easier: Silas asks what would help.',
  payload: { portal: 'zorbulon', usedDays: 12, quietDays: 5 },
  state: 'pending',
  created: '2030-01-01T00:00:00.000Z',
  expires: '2030-01-08T00:00:00.000Z',
  decidedAt: null,
  decidedWhere: null,
  reason: null,
  replaces: null,
  buttons: [
    { id: 'easier', text: 'Make it easier', settles: 'approved' },
    { id: 'pause', text: 'Pause it', settles: 'approved' },
    { id: 'leave', text: 'Leave it', settles: 'rejected' },
  ],
}

afterEach(cleanup)

describe('the Inbox card', () => {
  it("shows a kind's own buttons, and a press sends its choice", async () => {
    const sent: { path: string; body: string }[] = []
    const fetch: typeof globalThis.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      if (init?.method === 'POST') {
        sent.push({ path, body: typeof init.body === 'string' ? init.body : '' })
        return Promise.resolve(
          json({
            proposal: { ...checkin, state: 'approved', reason: 'paused', buttons: undefined },
          }),
        )
      }
      return Promise.resolve(json({ pending: [checkin], history: [] }))
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CoreProvider client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}>
          <InboxCard name="Silas" now={Date.parse('2030-01-02T00:00:00.000Z')} />
        </CoreProvider>
      </QueryClientProvider>,
    )
    await screen.findByRole('button', { name: 'Pause it' })
    expect(screen.getByRole('button', { name: 'Make it easier' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Leave it' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Pause it' }))
    await waitFor(() => {
      expect(sent).toEqual([{ path: '/v1/proposals/7/approve', body: '{"choice":"pause"}' }])
    })
    // The note names the proposal it is about, not the next one under it (#897).
    expect(await screen.findByText(/for 5 days” approved: paused/)).toBeTruthy()
  })

  it('closes an open Edit when its proposal is decided elsewhere, never opening it on the next', async () => {
    const rule = (id: number, text: string) => ({
      ...checkin,
      id,
      kind: 'rule',
      portal: null,
      title: `Add a rule: ${text}`,
      change: `Silas follows: ${text}`,
      payload: { text },
      buttons: undefined,
    })
    const a = rule(1, 'Answer in haiku.')
    const b = rule(2, 'Say the time.')
    let pending = [a, b]
    let history: unknown[] = []
    const patches: string[] = []
    const fetch: typeof globalThis.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      if (init?.method === 'PATCH') patches.push(path)
      return Promise.resolve(json({ pending, history }))
    }
    const queryClient = createQueryClient()
    render(
      <CoreProvider
        client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}
        queryClient={queryClient}
      >
        <InboxCard name="Silas" now={Date.parse('2030-01-02T00:00:00.000Z')} />
      </CoreProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    fireEvent.change(screen.getByLabelText('Rule text'), { target: { value: 'Answer in verse.' } })
    // Meanwhile it is approved over Telegram, and the list is read again.
    pending = [b]
    history = [{ ...a, state: 'approved', decidedAt: '2030-01-01T12:00:00.000Z' }]
    await queryClient.invalidateQueries()
    await screen.findByRole('heading', { name: b.title })
    expect(screen.queryByLabelText('Rule text')).toBeNull()
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy()
    expect(screen.getByRole('alert').textContent).toBe('Not saved: it was already decided')
    expect(patches).toEqual([])
  })

  it('reads the Memory page’s facts again once a memory proposal is approved', async () => {
    const memory = {
      ...checkin,
      kind: 'memory',
      title: 'Remember: the den lamp is for reading',
      change: 'Saved to memory under general.',
      payload: { text: 'The den lamp is for reading.', portal: 'general' },
      buttons: undefined,
    }
    let memoryReads = 0
    const fetch: typeof globalThis.fetch = (input, init) => {
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      if (path === '/v1/memory') {
        memoryReads++
        return Promise.resolve(json({ facts: [] }))
      }
      if (init?.method === 'POST') {
        return Promise.resolve(json({ proposal: { ...memory, state: 'approved', reason: null } }))
      }
      return Promise.resolve(json({ pending: [memory], history: [] }))
    }
    function Facts() {
      useMemoryFacts({})
      return null
    }
    render(
      <CoreProvider client={new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })}>
        <Facts />
        <InboxCard name="Silas" now={Date.parse('2030-01-02T00:00:00.000Z')} />
      </CoreProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Approve' }))
    expect(await screen.findByText(/for reading” approved\./)).toBeTruthy()
    await waitFor(() => {
      expect(memoryReads).toBe(2)
    })
  })
})
