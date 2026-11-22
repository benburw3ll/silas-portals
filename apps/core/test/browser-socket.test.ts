// The browser link end to end on a running core (ADR-0051, #1015): a fake host program opens
// /v1/browser/socket with the link's token, says hello, and answers a portal's ask in pieces.
// Admin can't open it. Synthetic host and page only.
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { definePlugin, defineManifest, SDK_API_VERSION, type BrowserPage } from '@silas/sdk'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { BROWSER } from '../src/auth/scopes.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { BEARER_PROTOCOL_PREFIX } from '../src/http/middleware/auth.ts'
import { BROWSER_PROTOCOL } from '../src/http/routes/browser.ts'
import { EXTENSION_ORIGIN, linkFolder, linkKeyFile } from '../src/ops/browser-names.ts'
import { encodeFrame, FrameReader, piecesOf } from '../src/tools/browser-host.ts'
import { randomToken, tempHome, testConfig } from './helpers.ts'

const HOST_SCRIPT = fileURLToPath(new URL('../src/tools/browser-host.ts', import.meta.url))

const HOST = 'shop.example.com'
const PAGE = '<html><body>Zorbulon</body></html>'

const plugin = definePlugin({
  manifest: defineManifest({
    id: 'zorbulon',
    name: 'Zorbulon',
    version: '0.1.0',
    description: 'A test portal that reads one signed-in page.',
    apiVersion: SDK_API_VERSION,
    browserHosts: [HOST],
  }),
})

let core: RunningCore
let home: string
let admin: string
let cleanup: () => Promise<void>

beforeAll(async () => {
  const temp = await tempHome()
  cleanup = temp.cleanup
  home = temp.home
  admin = randomToken()
  core = await startCore(testConfig(home, { bootstrapToken: admin }), {
    stdout: false,
    plugins: [plugin],
  })
})

afterAll(async () => {
  await core.stop('test done')
  await cleanup()
})

const open = (token: string): Promise<WebSocket> =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${String(core.port)}/v1/browser/socket`, [
      BROWSER_PROTOCOL,
      BEARER_PROTOCOL_PREFIX + token,
    ])
    ws.once('open', () => {
      resolve(ws)
    })
    ws.once('unexpected-response', (_req, res) => {
      reject(new Error(String(res.statusCode)))
    })
    ws.once('error', reject)
  })

describe('the browser socket', () => {
  it('carries an ask out and the page back, for the link’s token only', async () => {
    await expect(open(admin)).rejects.toThrow('403')
    const { token } = await core.tokens.create('browser-link', [BROWSER])
    const ws = await open(token)
    ws.on('message', (data: Buffer) => {
      const m = JSON.parse(data.toString()) as { type: string; id: string; url: string }
      if (m.type !== 'ask') return
      for (const p of piecesOf({ type: 'page', id: m.id, status: 200, url: m.url, html: PAGE })) {
        ws.send(JSON.stringify(p))
      }
    })
    ws.send(JSON.stringify({ type: 'hello', version: '0.1.0', allowed: [HOST], paused: false }))
    const browser = core.plugins.context('zorbulon', new AbortController().signal).browser
    // The hello lands before the first ask is checked.
    let page: BrowserPage | null = null
    for (let i = 0; i < 50 && page === null; i++) {
      if ((await browser.state()).allowed.includes(HOST)) {
        page = await browser.get(`https://${HOST}/list`)
      } else await new Promise((r) => setTimeout(r, 20))
    }
    expect(page).toEqual({ status: 200, url: `https://${HOST}/list`, html: PAGE })
    ws.close()
  })

  it('runs through the host program as the browser starts it, frames in and out', async () => {
    const { token } = await core.tokens.create('browser-link', [BROWSER])
    await mkdir(linkFolder(home), { recursive: true })
    await writeFile(linkKeyFile(home), token)
    // A stranger's caller gets nothing: the program exits.
    const stranger = spawn(process.execPath, [HOST_SCRIPT, '--home', home, '--keys', 'file'])
    expect(await new Promise((r) => stranger.once('exit', r))).toBe(1)

    const host = spawn(process.execPath, [
      HOST_SCRIPT,
      '--home',
      home,
      '--keys',
      'file',
      EXTENSION_ORIGIN,
    ])
    const reader = new FrameReader()
    host.stdout.on('data', (chunk: Buffer) => {
      for (const m of reader.push(chunk) as { type: string; id: string; url: string }[]) {
        if (m.type === 'ask') {
          host.stdin.write(
            encodeFrame({ type: 'page', id: m.id, status: 200, url: m.url, html: PAGE }),
          )
        }
      }
    })
    host.stdin.write(
      encodeFrame({ type: 'hello', version: '0.1.0', allowed: [HOST], paused: false }),
    )
    const browser = core.plugins.context('zorbulon', new AbortController().signal).browser
    let page: BrowserPage | null = null
    for (let i = 0; i < 100 && page === null; i++) {
      const state = await browser.state()
      if (!state.away && state.allowed.includes(HOST)) {
        page = await browser.get(`https://${HOST}/second`)
      } else await new Promise((r) => setTimeout(r, 50))
    }
    expect(page?.html).toBe(PAGE)
    host.stdin.end()
    expect(await new Promise((r) => host.once('exit', r))).toBe(0)
  }, 30_000)
})
