// @vitest-environment jsdom
// A read's line (#899): Loading, then nothing; after a failure, why in words and "Try again".
import { CoreClient, CoreError } from '@silas/sdk/client'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { LoadLine, readFailure, type Read } from './LoadLine.tsx'

afterEach(cleanup)

const read = (over: Partial<Read>): Read => ({
  isPending: false,
  isFetching: false,
  error: null,
  refetch: () => Promise.resolve(),
  ...over,
})

/** The error the client itself throws when core answers `status` with no message (#925). */
async function bodiless(status: number, error: string): Promise<CoreError> {
  const fetch = () =>
    Promise.resolve(
      new Response(JSON.stringify({ error }), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    )
  const client = new CoreClient({ baseUrl: 'http://core.test', token: 't', fetch })
  return client.request('GET', '/v1/zorbulon', z.unknown()).then(
    () => {
      throw new Error('expected a failure')
    },
    (e: unknown) => e as CoreError,
  )
}

describe('a failed read, in words', () => {
  it('says core is not answering, hides the client’s fallback, and keeps core’s own words', async () => {
    expect(readFailure(new CoreError(0, 'offline', 'Core is not reachable.'))).toBe(
      "Core isn't answering. It restarts by itself: try again in a moment.",
    )
    expect(readFailure(await bodiless(404, 'not_found'))).toBe("This couldn't be loaded.")
    expect(readFailure(await bodiless(500, 'internal'))).toBe("This couldn't be loaded.")
    expect(
      readFailure(
        new CoreError(500, 'invalid_output', '/v1/zorbulon answered in an unexpected shape.'),
      ),
    ).toBe("The hub and core don't match. Restart Silas Portals.")
    expect(readFailure(new CoreError(400, 'invalid_request', 'An invented refusal.'))).toBe(
      'An invented refusal.',
    )
  })
})

describe('the line', () => {
  it('says Loading before the first answer, and nothing after it', () => {
    const { rerender } = render(<LoadLine read={read({ isPending: true })} />)
    expect(screen.getByText('Loading…')).toBeTruthy()
    rerender(<LoadLine read={read({})} />)
    expect(screen.queryByText('Loading…')).toBeNull()
  })

  it('reads again on Try again', () => {
    const refetch = vi.fn(() => Promise.resolve())
    const error = new CoreError(0, 'offline', 'Core is not reachable.')
    render(<LoadLine read={read({ error, refetch })} />)
    expect(screen.getByRole('alert').textContent).toContain("Core isn't answering.")
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refetch).toHaveBeenCalledTimes(1)
  })
})
