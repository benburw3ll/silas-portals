// One-time OAuth callbacks on fixed loopback ports (ADR-0016). Only while a plugin's sign-in
// waits, core listens on that port on 127.0.0.1 and ::1, answers only to a loopback Host, and
// hands the plugin the first callback whose `state` matches the one it made. Then it answers
// the browser with a short page and stops listening. Logs carry the port and the sign-in host,
// never the query (it holds the authorization code) or the URL (it holds the state).
import {
  ActionError,
  MAX_LOOPBACK_WAIT_MS,
  type LoopbackRequest,
  type LoopbackResult,
  type PluginLoopback,
  type PluginMode,
} from '@widgetbutler/sdk'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { Logger } from '../log.ts'

/** Opens a web page in the owner's browser. */
export type UrlOpener = (url: string) => void

/** The default browser, through the OS: no shell, so nothing in the URL is interpreted. */
export const openInBrowser: UrlOpener = (url) => {
  const [command, args] =
    process.platform === 'win32'
      ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]]
  const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true })
  child.on('error', () => undefined)
  child.unref()
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  )

/**
 * A self-contained page: no scripts, nothing loaded from anywhere, never cached. Resolves once
 * it is sent, so the listener can close without cutting it off.
 */
function page(res: ServerResponse, status: number, title: string, message: string): Promise<void> {
  const body =
    `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>` +
    '<style>body{background:#111217;color:#ccccdc;font-family:"Segoe UI",sans-serif;' +
    'text-align:center;padding-top:80px}h2{color:#fff}</style></head>' +
    `<body><h2>${escapeHtml(title)}</h2><p>${escapeHtml(message)}</p></body></html>`
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
    'referrer-policy': 'no-referrer',
    connection: 'close',
  })
  return new Promise((resolve) => {
    res.end(body, resolve)
  })
}

const codeOf = (err: unknown) => (err as NodeJS.ErrnoException).code

/** Listens on one address; resolves null when this machine has no such address (no IPv6). */
function listenOn(
  host: string,
  port: number,
  onRequest: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<Server | null> {
  return new Promise((resolve, reject) => {
    const server = createServer(onRequest)
    server.once('error', (err) => {
      if (host !== '127.0.0.1' && ['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(codeOf(err) ?? '')) {
        resolve(null)
      } else reject(err)
    })
    server.listen({ host, port, exclusive: true, ipv6Only: host.includes(':') }, () => {
      resolve(server)
    })
  })
}

function close(server: Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => {
      resolve()
    })
    server.closeAllConnections()
  })
}

export class LoopbackService {
  readonly #log: Logger
  readonly #open: UrlOpener
  readonly #hosts: readonly string[]
  /** Ports a sign-in waits on now: one at a time each. */
  readonly #waiting = new Set<number>()

  constructor(opts: { log: Logger; open: UrlOpener; hosts?: readonly string[] }) {
    this.#log = opts.log
    this.#open = opts.open
    this.#hosts = opts.hosts ?? ['127.0.0.1', '::1']
  }

  forPlugin(
    id: string,
    ports: readonly number[],
    mode: PluginMode,
    signal: AbortSignal,
  ): PluginLoopback {
    return { receive: (request) => this.#receive(id, ports, mode, signal, request) }
  }

  async #receive(
    id: string,
    ports: readonly number[],
    mode: PluginMode,
    signal: AbortSignal,
    request: LoopbackRequest,
  ): Promise<LoopbackResult> {
    const { port, path } = request
    if (mode === 'shadow') {
      throw new ActionError('read_only', 'Sign-ins are off until this plugin is cut over.', 409)
    }
    if (!ports.includes(port)) {
      throw new Error(`Port ${String(port)} isn't one of "${id}"'s callbackPorts.`)
    }
    const timeoutMs = request.timeoutMs ?? MAX_LOOPBACK_WAIT_MS
    if (!(timeoutMs > 0 && timeoutMs <= MAX_LOOPBACK_WAIT_MS)) {
      throw new Error(`A sign-in can wait at most ${String(MAX_LOOPBACK_WAIT_MS)} ms.`)
    }
    if (!path.startsWith('/')) throw new Error(`The callback path "${path}" must start with "/".`)
    const state = randomBytes(24).toString('base64url')
    const url = new URL(request.url(state))
    if (url.protocol !== 'https:') throw new Error('The sign-in page must be https.')
    signal.throwIfAborted()
    if (this.#waiting.has(port)) {
      throw new ActionError('busy', `A sign-in is already waiting on port ${String(port)}.`, 409)
    }
    this.#waiting.add(port)

    const log = this.#log.child({ plugin: id })
    const hosts = new Set([`localhost:${String(port)}`, `127.0.0.1:${String(port)}`])
    hosts.add(`[::1]:${String(port)}`)
    let settle: ((outcome: { result: LoopbackResult } | { error: unknown }) => void) | undefined
    const outcome = new Promise<{ result: LoopbackResult } | { error: unknown }>((resolve) => {
      settle = resolve
    })
    let taken = false
    const answer = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      if (!hosts.has(req.headers.host ?? '')) {
        await page(res, 400, 'Wrong address', 'This page only answers on this computer.')
        return
      }
      const at = new URL(req.url ?? '/', 'http://localhost')
      if (req.method !== 'GET' || at.pathname !== path) {
        await page(res, 404, 'Not found', 'Nothing here.')
        return
      }
      if (taken) {
        await page(res, 409, 'Already done', 'This sign-in has finished. You can close this tab.')
        return
      }
      if (at.searchParams.get('state') !== state) {
        log.warn({ port }, 'sign-in callback with a stale or missing state')
        await page(res, 400, 'Sign-in expired', 'This page is from an older sign-in. Start again.')
        return
      }
      taken = true
      let result: LoopbackResult
      try {
        result = await request.handle(at.searchParams)
      } catch (error) {
        await page(res, 500, 'Sign-in problem', 'Something went wrong. Try again from the widget.')
        settle?.({ error })
        return
      }
      await page(res, 200, result.ok ? 'All set' : 'Sign-in problem', result.message)
      settle?.({ result })
    }
    const onRequest = (req: IncomingMessage, res: ServerResponse) => {
      answer(req, res).catch((error: unknown) => {
        res.destroy()
        settle?.({ error })
      })
    }

    const servers: Server[] = []
    let timer: NodeJS.Timeout | undefined
    const onAbort = () => {
      settle?.({ error: signal.reason })
    }
    try {
      for (const host of this.#hosts) {
        const server = await listenOn(host, port, onRequest).catch((err: unknown) => {
          if (codeOf(err) !== 'EADDRINUSE' && codeOf(err) !== 'EACCES') throw err
          throw new ActionError(
            'port_busy',
            `Port ${String(port)} is in use by another program, so the sign-in can't finish. ` +
              'Close it and try again.',
            409,
          )
        })
        if (server !== null) servers.push(server)
      }
      // Aborted while listening: the event has already fired, so stop here.
      signal.throwIfAborted()
      signal.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => {
        settle?.({
          error: new ActionError(
            'timeout',
            'Nobody finished the sign-in in time. Start it again.',
            409,
          ),
        })
      }, timeoutMs)
      this.#open(url.href)
      log.info({ port, site: url.host }, 'sign-in waiting')
      const done = await outcome
      if ('error' in done) throw done.error
      log.info({ port, ok: done.result.ok }, 'sign-in finished')
      return done.result
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      await Promise.all(servers.map(close))
      this.#waiting.delete(port)
    }
  }
}
