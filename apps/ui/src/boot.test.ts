// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BootError, readBoot, UI_API_VERSION } from './boot.ts'

const boot = { coreUrl: 'http://127.0.0.1:51234', token: 'tok', apiVersion: UI_API_VERSION }

afterEach(() => {
  delete window.__WB__
  vi.unstubAllGlobals()
})

describe('readBoot', () => {
  it('reads what the shell injected', async () => {
    window.__WB__ = boot
    expect(await readBoot()).toEqual(boot)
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
    expect(await readBoot()).toEqual(boot)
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

  it('says the dev server has no core when its error page isn’t JSON', async () => {
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response('<!doctype html><p>Internal error</p>', { status: 500 })),
    )
    await expect(readBoot()).rejects.toThrow(new BootError('The dev server has no core to offer.'))
  })
})
