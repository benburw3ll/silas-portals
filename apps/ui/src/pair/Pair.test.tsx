// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { Pair, takeCode } from './Pair.tsx'

describe('the pair page (#99)', () => {
  it('takes the code from the fragment and clears it from the address bar', () => {
    window.history.replaceState(null, '', '/pair#ABCD-EFGH')
    expect(takeCode(location, history)).toBe('ABCD-EFGH')
    expect(location.hash).toBe('')
    expect(location.pathname).toBe('/pair')
    // A fragment that doesn't decode is cleared all the same.
    window.history.replaceState(null, '', '/pair#%E0')
    expect(takeCode(location, history)).toBe('%E0')
    expect(location.hash).toBe('')
  })

  it('takes a pair link opened while the page is already open, and clears it too', async () => {
    window.history.replaceState(null, '', '/pair')
    render(<Pair initial="" />)
    window.history.replaceState(null, '', '/pair#WXYZ-2345')
    window.dispatchEvent(new HashChangeEvent('hashchange'))
    await vi.waitFor(() => {
      expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('WXYZ-2345')
    })
    expect(location.hash).toBe('')
    cleanup()
  })

  it('trades the code as a browser, then opens the hub; says why when the hub refuses', async () => {
    const post = vi
      .fn<(body: { code: string; client: 'browser' }) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ error: 'invalid_code' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ device: { id: 'd', name: 'Zorbulon tablet' } }))
    const done = vi.fn()
    render(<Pair initial="ABCD-EFGH" post={post} done={done} />)
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/wrong, used or expired/)
    expect(post).toHaveBeenCalledWith({ code: 'ABCD-EFGH', client: 'browser' })
    expect(done).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }))
    await vi.waitFor(() => {
      expect(done).toHaveBeenCalledOnce()
    })
  })
})
