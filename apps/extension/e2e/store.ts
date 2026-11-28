// The local fake Amazon the real-Chromium spec shops at (#1337): a node:https server on a free
// port of 127.0.0.1, with a throwaway certificate (cert.ts), which the browser reaches as
// www.amazon.com through --host-resolver-rules. It plays the Amazon portal's saved Fresh pages
// (plugins/amazon/fixtures/pages, invented products): a product page answers with the Fresh shape,
// the Fresh add's post puts one unit in its cart and answers the confirmation, the Fresh cart
// lists what it holds. It counts every press: the Fresh add's, and any on the buy box's main row.
// Every request's Host is kept, so the spec fails on any host but the mapped one. No real store is
// ever reached: the browser maps every other host to nowhere.
import { readFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { selfSigned } from './cert.ts'

export const STORE_HOST = 'www.amazon.com'

const pages = new URL('../../../plugins/amazon/fixtures/pages/', import.meta.url)
const saved = (name: string) => readFileSync(new URL(name, pages), 'utf8')

/** The invented ASIN the saved product shapes carry: each product page answers with its own. */
const SAVED_ASIN = 'B0EXFRESH1'

export interface FakeStore {
  port: number
  /** Units in the Fresh cart, by ASIN. */
  cart: Map<string, number>
  /** Presses on the buy box's main row (its form posts the main cart's add): always 0. */
  mainRow: number
  /** Every request's Host header, and each path it asked for. */
  hosts: Set<string>
  paths: string[]
  /** What a product page answers with: the open Fresh row, or the sign-in page. */
  mode: 'fresh' | 'sign-in'
  reset(): void
  close(): Promise<void>
}

/** What the store answers: a status, and a page or where to go. */
interface Reply {
  status: number
  html?: string
  location?: string
}

const body = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = ''
    req.setEncoding('utf8')
    req.on('data', (chunk: string) => (text += chunk))
    req.on('end', () => {
      resolve(text)
    })
  })

export async function startStore(): Promise<FakeStore> {
  const product = saved('product-fresh-open.html')
  const added = saved('product-fresh-added.html')
  const signIn = saved('sign-in.html')
  const state: Omit<FakeStore, 'port' | 'close'> = {
    cart: new Map(),
    mainRow: 0,
    hosts: new Set(),
    paths: [],
    mode: 'fresh',
    reset() {
      state.cart.clear()
      state.mainRow = 0
      state.paths.length = 0
      state.mode = 'fresh'
    },
  }
  const answer = async (req: IncomingMessage): Promise<Reply> => {
    const host = req.headers.host ?? ''
    state.hosts.add(host)
    const url = new URL(req.url ?? '/', `https://${STORE_HOST}`)
    state.paths.push(`${req.method ?? 'GET'} ${url.pathname}`)
    if (host !== STORE_HOST) return { status: 421, html: 'not this host' }
    const dp = /^\/dp\/([A-Z0-9]{10})$/.exec(url.pathname)
    if (req.method === 'GET' && dp !== null) {
      if (state.mode === 'sign-in') {
        return { status: 302, location: '/ap/signin?openid.return_to=example' }
      }
      return { status: 200, html: product.replaceAll(SAVED_ASIN, dp[1] ?? SAVED_ASIN) }
    }
    if (req.method === 'GET' && url.pathname === '/ap/signin') return { status: 200, html: signIn }
    if (req.method === 'POST' && url.pathname.startsWith('/cart/add-to-cart/local-market/')) {
      const asin = new URLSearchParams(await body(req)).get('ASIN') ?? ''
      state.cart.set(asin, (state.cart.get(asin) ?? 0) + 1)
      return { status: 200, html: added }
    }
    if (req.method === 'POST' && url.pathname.startsWith('/gp/product/handle-buy-box/')) {
      state.mainRow += 1
      return { status: 200, html: '<p>Added to the main cart</p>' }
    }
    if (req.method === 'GET' && url.pathname === '/cart/localmarket') {
      const rows = [...state.cart]
        .map(([asin, n]) => `<li data-asin="${asin}" data-quantity="${String(n)}"></li>`)
        .join('')
      return { status: 200, html: `<h1>Amazon Fresh Cart</h1><ul class="sc-list">${rows}</ul>` }
    }
    return { status: 404, html: '<p>Not here</p>' }
  }
  const { key, cert } = selfSigned(STORE_HOST)
  const server: Server = createServer({ key, cert }, (req, res) => {
    void answer(req).then((r) => {
      res.writeHead(r.status, {
        'content-type': 'text/html; charset=utf-8',
        ...(r.location === undefined ? {} : { location: r.location }),
      })
      res.end(r.html ?? '')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return Object.assign(state, {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      }),
  })
}
