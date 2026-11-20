// The dev server's /__wb/boot (#851): a widget page gets its portal's token, as the shell gives
// its window one, and the other pages the admin token.
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { devBootAnswer, widgetOf } from '../vite.config.ts'

const ADMIN = 'admin-token-for-the-test'
const core = { port: 51234, pid: 42, apiVersion: 1, startedAt: '2026-01-02T03:04:05.000Z' }
let home = ''

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'silas-dev-boot-'))
  await writeFile(join(home, 'core.json'), JSON.stringify(core))
})
afterEach(async () => {
  await rm(home, { recursive: true, force: true })
})

describe('the dev boot', () => {
  it('names the portal of a widget page only', () => {
    expect(widgetOf('/widget.html#/red-light')).toBe('red-light')
    expect(widgetOf('/widget.html#/example?view=focus&place=pane')).toBe('example')
    expect(widgetOf('/hub.html#/gallery')).toBeNull()
    expect(widgetOf('/scene.html')).toBeNull()
    expect(widgetOf('/widget.html#/Not An Id')).toBeNull()
  })

  it('gives the hub the admin token and a widget page a token for its portal alone', async () => {
    const post = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ id: 't1', token: 'scoped-token' }, { status: 201 })),
    )
    const minted = new Map<string, Promise<string>>()
    const env = { home, token: ADMIN }
    const coreUrl = 'http://127.0.0.1:51234'

    const hub = await devBootAnswer('/hub.html', env, minted, post)
    expect(hub).toEqual({ status: 200, body: { coreUrl, token: ADMIN, apiVersion: 1 } })
    expect(post).not.toHaveBeenCalled()

    const widget = await devBootAnswer('/widget.html#/red-light', env, minted, post)
    expect(widget).toEqual({ status: 200, body: { coreUrl, token: 'scoped-token', apiVersion: 1 } })
    expect(post).toHaveBeenCalledWith(`${coreUrl}/v1/auth/tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'window:red-light',
        scopes: ['plugin:red-light'],
        ephemeral: true,
      }),
    })
    // A reload of the same portal on the same core mints nothing more.
    await devBootAnswer('/widget.html#/red-light?view=focus', env, minted, post)
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('says why when core gives no token, and asks again next time', async () => {
    const post = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ error: 'nope' }, { status: 401 })),
    )
    const minted = new Map<string, Promise<string>>()
    const env = { home, token: ADMIN }
    expect(await devBootAnswer('/widget.html#/example', env, minted, post)).toEqual({
      status: 503,
      body: { error: 'The dev core refused a token for example (401).' },
    })
    await devBootAnswer('/widget.html#/example', env, minted, post)
    expect(post).toHaveBeenCalledTimes(2)
  })
})
