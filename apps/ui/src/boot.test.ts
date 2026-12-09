// @vitest-environment jsdom
import type { ConnectionStatus, CoreClient } from '@silas/sdk/client'
import { createQueryClient } from '@silas/sdk/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { authHeaders, BootError, readBoot, UI_API_VERSION } from './boot.ts'
import { watchUnpaired } from './Booted.tsx'

const boot = { coreUrl: 'http://127.0.0.1:51234', token: 'tok', apiVersion: UI_API_VERSION }

afterEach(() => {
  delete window.__WB__
  vi.unstubAllGlobals()
})

describe('readBoot', () => {
  it('reads what the shell injected, which is no screen', async () => {
    window.__WB__ = boot
    expect(await readBoot()).toEqual({ ...boot, screen: false })
  })

  it('takes an injected window that says so for a screen, the Mac app (#99)', async () => {
    window.__WB__ = { ...boot, screen: true }
    expect(await readBoot()).toEqual({ ...boot, screen: true })
  })

  it('refuses a core that speaks another API version, or a garbled config', async () => {
    window.__WB__ = { ...boot, apiVersion: UI_API_VERSION + 1 }
    await expect(readBoot()).rejects.toThrow(/API version 2.*needs 1/)
    window.__WB__ = { coreUrl: 'not a url', token: '' }
    await expect(readBoot()).rejects.toThrow(BootError)
  })

  it('asks the dev server when nothing was injected, naming the page (#851)', async () => {
    const fetch = vi.fn(() => Promise.resolve(Response.json(boot)))
    vi.stubGlobal('fetch', fetch)
    window.history.replaceState(null, '', '/widget.html#/example?view=focus')
    expect(await readBoot()).toEqual({ ...boot, screen: false })
    expect(fetch).toHaveBeenCalledWith(
      `/__wb/boot?page=${encodeURIComponent('/widget.html#/example?view=focus')}`,
    )
  })

  it('passes on the dev server’s reason when it has no core', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(
        Response.json({ error: 'No core.json: start the dev core first.' }, { status: 503 }),
      ),
    )
    await expect(readBoot()).rejects.toThrow('No core.json: start the dev core first.')
  })

  it('on a paired browser, asks core itself with the cookie and holds no token (#99)', async () => {
    const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(() =>
      Promise.resolve(Response.json({ scopes: ['plugin:*'], apiVersion: UI_API_VERSION })),
    )
    vi.stubGlobal('fetch', fetch)
    const go = vi.fn()
    expect(await readBoot({ dev: false, go })).toEqual({
      coreUrl: location.origin,
      token: null,
      apiVersion: UI_API_VERSION,
      screen: true,
    })
    expect(fetch).toHaveBeenCalledWith('/v1/auth/whoami', { credentials: 'same-origin' })
    expect(go).not.toHaveBeenCalled()
    expect(
      authHeaders({ coreUrl: location.origin, token: null, apiVersion: 1, screen: true }),
    ).toEqual({})
  })

  it('sends a browser that isn’t paired to the pair page (#99)', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(Response.json({ error: 'unauthorized' }, { status: 401 })),
    )
    const go = vi.fn()
    void readBoot({ dev: false, go })
    await vi.waitFor(() => {
      expect(go).toHaveBeenCalledWith('/pair')
    })
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    await expect(readBoot({ dev: false, go })).rejects.toThrow(/isn't reachable/)
  })

  it('on a screen, asks core once its socket drops, and gives up only when core says unpaired', async () => {
    let status: (s: ConnectionStatus) => void = () => undefined
    const client = {
      events: {
        onStatus: (l: (s: ConnectionStatus) => void) => {
          status = l
          return () => undefined
        },
      },
    } as unknown as CoreClient
    const check = vi.fn().mockResolvedValueOnce(false).mockResolvedValue(true)
    const onUnpaired = vi.fn()
    const stop = watchUnpaired(client, createQueryClient(), check, onUnpaired)
    // A core that restarts: the socket drops, and core still knows the screen.
    status('offline')
    await vi.waitFor(() => {
      expect(check).toHaveBeenCalledOnce()
    })
    expect(onUnpaired).not.toHaveBeenCalled()
    // Revoked (4401): core no longer knows it.
    status('offline')
    await vi.waitFor(() => {
      expect(onUnpaired).toHaveBeenCalledOnce()
    })
    stop()
  })

  it('says the dev server has no core when its error page isn’t JSON', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('<!doctype html><p>Internal error</p>', { status: 500 })),
    )
    await expect(readBoot()).rejects.toThrow(new BootError('The dev server has no core to offer.'))
  })
})
