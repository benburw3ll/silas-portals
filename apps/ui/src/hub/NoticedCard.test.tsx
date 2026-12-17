// @vitest-environment jsdom
// What Silas noticed, in the hub (#1482), against an in-memory core with invented notices.
import { CoreClient } from '@silas/sdk/client'
import { CoreProvider } from '@silas/sdk/react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NoticedCard } from './NoticedCard.tsx'

afterEach(cleanup)

const GLOW = 'Your glow averaged 40% on weekends and 80% on weekdays, over 9 weeks.'

/** An invented zone west of UTC, so an evening report is the next day in UTC. */
const ZONE = 'America/Chicago'

function core(empty = false, toldAt: string | null = null) {
  let answer: 'not-useful' | null = null
  const posted: unknown[] = []
  const view = () => ({
    notices: empty
      ? []
      : [
          {
            id: 7,
            text: GLOW,
            evidence: '18 weekend days and 45 weekdays.',
            first: '2030-01-03',
            toldAt,
            answer,
          },
        ],
    resting: answer === null ? [] : [{ name: 'Weekends against weekdays', until: '2030-04-06' }],
  })
  const fetch: typeof globalThis.fetch = (input, init) => {
    const path = new URL(String(input instanceof Request ? input.url : input)).pathname
    if (path === '/v1/profile') {
      const units = { weight: 'kg', length: 'cm', temperature: 'c' }
      return Promise.resolve(Response.json({ profile: { name: '', timeZone: ZONE, units } }))
    }
    if (init?.method === 'POST' && typeof init.body === 'string') {
      const body = JSON.parse(init.body) as { answer: typeof answer }
      posted.push([path, body])
      answer = body.answer
    }
    return Promise.resolve(Response.json(view()))
  }
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 'test', fetch })
  render(
    <CoreProvider client={client}>
      <NoticedCard />
    </CoreProvider>,
  )
  return posted
}

describe('What Silas noticed', () => {
  it('shows each notice with its evidence, and saves Not useful and its undo', async () => {
    const posted = core()
    const row = await screen.findByRole('listitem')
    expect(row.textContent).toContain(GLOW)
    expect(row.textContent).toContain('18 weekend days and 45 weekdays.')
    fireEvent.click(within(row).getByRole('button', { name: `Not useful: ${GLOW}` }))
    const undo = await screen.findByRole('button', { name: `Undo not useful: ${GLOW}` })
    expect(screen.getByText(/Resting until .*: Weekends against weekdays/)).toBeTruthy()
    fireEvent.click(undo)
    await screen.findByRole('button', { name: `Not useful: ${GLOW}` })
    await waitFor(() => {
      expect(posted).toEqual([
        ['/v1/coach/notices/7', { answer: 'not-useful' }],
        ['/v1/coach/notices/7', { answer: null }],
      ])
    })
  })

  it("says when the report told it in the owner's day, not UTC's, for an evening report (#1497)", async () => {
    // 21:30 on Jan 6 in the owner's zone is 03:30 on Jan 7 in UTC, as core stamps it.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2030-01-07T03:45:00.000Z'))
    try {
      core(false, '2030-01-07T03:30:00.000Z')
      const row = await screen.findByRole('listitem')
      const jan6 = new Date('2030-01-06T12:00:00').toLocaleDateString([], { dateStyle: 'medium' })
      await waitFor(() => {
        expect(row.textContent).toContain(`told ${jan6}`)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('says so when nothing stands out', async () => {
    core(true)
    expect(await screen.findByText('Nothing stands out right now.')).toBeTruthy()
  })
})
