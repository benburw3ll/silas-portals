// The UI client (@widgetbutler/sdk/client) against a real core, over real HTTP and WebSockets,
// so the client and the server can't drift apart.
import { CoreClient, CoreError } from '@widgetbutler/sdk/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { echo, echoed } from '../../../plugins/example/contract.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { examplePlugin, randomToken, tempHome, testConfig } from './helpers.ts'

let core: RunningCore
let cleanup: () => Promise<void>
let token: string
const clients: CoreClient[] = []

beforeEach(async () => {
  const home = await tempHome()
  cleanup = home.cleanup
  token = randomToken()
  core = await startCore(testConfig(home.home, { bootstrapToken: token, devPlugins: true }), {
    stdout: false,
    plugins: [examplePlugin],
  })
})
afterEach(async () => {
  for (const c of clients.splice(0)) c.close()
  await core.stop('test done')
  await cleanup()
})

const client = (t = token) => {
  const c = new CoreClient({
    baseUrl: `http://127.0.0.1:${String(core.port)}`,
    token: t,
    retry: { minMs: 50, maxMs: 200 },
  })
  clients.push(c)
  return c
}

const until = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20))
  expect(check()).toBe(true)
}

describe('the SDK client against a real core', () => {
  it('calls actions and receives their events, retained and live', async () => {
    const a = client()
    const seen: string[] = []
    a.subscribe(echoed, (payload, info) =>
      seen.push(`${String(payload.length)}${info.retained ? ' (retained)' : ''}`),
    )
    await until(() => a.connection === 'open')

    expect(await a.call(echo, { text: 'hi', times: 2 })).toEqual({ text: 'hi hi' })
    await until(() => seen.length === 1)

    // A later window gets the last value first.
    const b = client()
    const late: number[] = []
    b.subscribe(echoed, (payload) => late.push(payload.length))
    await until(() => late.length === 1)
    expect([seen, late]).toEqual([['5'], [5]])
  })

  it('reports core’s errors and a refused token', async () => {
    await expect(client().call(echo, { text: '   ' })).rejects.toMatchObject({
      status: 422,
      code: 'blank_text',
    })
    const err: unknown = await client(randomToken())
      .call(echo, { text: 'hi' })
      .catch((e: unknown) => e)
    expect(err).toBeInstanceOf(CoreError)
    expect(err).toMatchObject({ status: 401 })
  })

  it('goes offline when core stops', async () => {
    const a = client()
    a.subscribe(echoed, () => undefined)
    await until(() => a.connection === 'open')
    await core.stop('restart')
    await until(() => a.connection === 'offline')
  })
})
