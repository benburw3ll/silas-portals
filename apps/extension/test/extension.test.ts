// The extension's own tests (ADR-0051, #1015): an ask for a host it has no permission for is
// refused without a fetch, and its manifest asks for nativeMessaging, alarms and the optional
// hosts only. Synthetic hosts and pages.
import { describe, expect, it, vi } from 'vitest'
import { answerAsk, type AskDeps } from '../src/fetch.ts'
import { manifestOf, PERMISSIONS } from '../src/manifest.ts'

const HOST = 'shop.example.com'

function deps(allowed: string[], fetch = vi.fn<AskDeps['fetch']>()): AskDeps {
  return { allowed: (h) => Promise.resolve(allowed.includes(h)), paused: () => false, fetch }
}

describe('the Silas extension', () => {
  it('refuses a host the owner did not allow, and never fetches it', async () => {
    const fetch = vi.fn<AskDeps['fetch']>()
    const ask = { type: 'ask', id: 'a1', url: `https://${HOST}/orders` }
    expect(await answerAsk(ask, deps([], fetch))).toEqual({
      type: 'refused',
      id: 'a1',
      code: 'host-not-allowed',
    })
    for (const url of [`http://${HOST}/`, `https://u:p@${HOST}/`, `https://${HOST}:8443/`]) {
      expect(await answerAsk({ type: 'ask', id: 'a2', url }, deps([HOST], fetch))).toMatchObject({
        code: 'host-not-allowed',
      })
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fetches an allowed page with GET and the browser’s cookies, and never passes on another host’s', async () => {
    const fetch = vi.fn<AskDeps['fetch']>(() =>
      Promise.resolve(new Response('<p>Zorbulon</p>', { status: 200 })),
    )
    const out = await answerAsk(
      { type: 'ask', id: 'b1', url: `https://${HOST}/list` },
      deps([HOST], fetch),
    )
    expect(out).toMatchObject({ type: 'page', id: 'b1', status: 200, html: '<p>Zorbulon</p>' })
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'GET', credentials: 'include' })

    const moved = new Response('<p>Elsewhere</p>', { status: 200 })
    Object.defineProperty(moved, 'url', { value: 'https://elsewhere.example.net/' })
    const away = await answerAsk(
      { type: 'ask', id: 'b2', url: `https://${HOST}/x` },
      deps(
        [HOST],
        vi.fn<AskDeps['fetch']>(() => Promise.resolve(moved)),
      ),
    )
    expect(away).toMatchObject({ type: 'page', url: 'https://elsewhere.example.net/', html: '' })
  })

  it('refuses a page past 5 MB even with no content-length, reading no further', async () => {
    const big = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(new Uint8Array(1024 * 1024))
      },
    })
    const out = await answerAsk(
      { type: 'ask', id: 'c1', url: `https://${HOST}/big` },
      deps(
        [HOST],
        vi.fn<AskDeps['fetch']>(() => Promise.resolve(new Response(big))),
      ),
    )
    expect(out).toEqual({ type: 'refused', id: 'c1', code: 'too-big' })
  })

  it('asks for nativeMessaging, alarms, storage and the optional hosts only', () => {
    const m = manifestOf({ version: '0.1.0', key: 'example', hosts: [HOST] })
    expect(m.permissions).toEqual([...PERMISSIONS])
    // storage (ADR-0052): the drawn switches, and the drawn tabs' ids for this session only.
    expect(m.permissions).toEqual(['nativeMessaging', 'alarms', 'storage'])
    expect(m.optional_host_permissions).toEqual([`https://${HOST}/*`])
    expect(m).not.toHaveProperty('host_permissions')
    expect(m).not.toHaveProperty('content_scripts')
  })
})
