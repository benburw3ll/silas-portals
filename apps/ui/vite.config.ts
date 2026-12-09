// Six pages: hub.html (the hub window), widget.html#/<plugin> (every widget window), bar.html
// (the command bar, #504), finding.html (the finding box, #505, which holds no core token),
// scene.html (the desktop scene's window, ADR-0030) and pair.html (the pair page core's screens
// listener serves at /pair, #99, which holds no token either). In the
// app the shell injects window.__WB__ (core's address and the window's token) before any script
// runs. In dev there is no shell, so /__wb/boot serves the same from the dev core's core.json
// and SILAS_BOOTSTRAP_TOKEN; see README.md. A widget page gets what the shell gives its window,
// a token with the one scope `plugin:<id>` (#851); the other pages get the admin token.
import react from '@vitejs/plugin-react'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const DEV_PORT = Number(process.env.SILAS_UI_PORT ?? 5173)

/** A plugin id as the SDK's PLUGIN_ID allows one (the config loads no workspace `.ts`). */
const PLUGIN_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

/**
 * The portal a page boots as: `<id>` for `/widget.html#/<id>` (with any `?view=…` after it), as
 * the shell opens a widget window under its portal's token alone (#851); null for the hub and the
 * other pages, which keep the admin token.
 */
export function widgetOf(page: string): string | null {
  const m = /^\/widget\.html#\/?([^?]*)/.exec(page)
  const id = m?.[1] ?? ''
  return PLUGIN_ID.test(id) ? id : null
}

/** What /__wb/boot answers, with its HTTP status. */
export interface BootAnswer {
  status: number
  body: { coreUrl: string; token: string; apiVersion: number } | { error: string }
}

/**
 * The dev boot for `page` (the page's path and hash, as boot.ts sends it): core's address from
 * the home's core.json, and the admin token, or for a widget page a token scoped `plugin:<id>`
 * minted with it the way the shell mints a window's (`POST /v1/auth/tokens`, ephemeral, so it
 * ends with this core). One token per portal and core run, kept in `minted`, so a reload doesn't
 * mint another.
 */
export async function devBootAnswer(
  page: string,
  env: { home: string; token: string | undefined },
  minted: Map<string, Promise<string>>,
  post: typeof fetch = fetch,
): Promise<BootAnswer> {
  const { home, token } = env
  if (token === undefined || token === '') {
    return {
      status: 503,
      body: { error: 'Set SILAS_BOOTSTRAP_TOKEN to the token the dev core uses.' },
    }
  }
  let info: { port: number; apiVersion: number; pid?: number; startedAt?: string }
  try {
    info = JSON.parse(await readFile(join(home, 'core.json'), 'utf8')) as typeof info
  } catch {
    return { status: 503, body: { error: `No core.json in ${home}: start the dev core first.` } }
  }
  const coreUrl = `http://127.0.0.1:${String(info.port)}`
  const plugin = widgetOf(page)
  if (plugin === null) return { status: 200, body: { coreUrl, token, apiVersion: info.apiVersion } }
  // A token from an earlier core run is gone with it (ephemeral): the key names the run.
  const key = `${String(info.port)}/${String(info.pid)}/${String(info.startedAt)}/${plugin}`
  let scoped = minted.get(key)
  if (scoped === undefined) {
    scoped = post(`${coreUrl}/v1/auth/tokens`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        name: `window:${plugin}`,
        scopes: [`plugin:${plugin}`],
        ephemeral: true,
      }),
    }).then(async (res) => {
      const body = (await res.json().catch(() => null)) as { token?: unknown } | null
      if (res.status !== 201 || typeof body?.token !== 'string') {
        throw new Error(`The dev core refused a token for ${plugin} (${String(res.status)}).`)
      }
      return body.token
    })
    minted.set(key, scoped)
  }
  try {
    return {
      status: 200,
      body: { coreUrl, token: await scoped, apiVersion: info.apiVersion },
    }
  } catch (err) {
    // Asked again on the next load: core may have been starting.
    minted.delete(key)
    return {
      status: 503,
      body: { error: err instanceof Error ? err.message : 'The dev core gave no token.' },
    }
  }
}

function devBoot(): Plugin {
  const send = (res: ServerResponse, answer: BootAnswer) => {
    res.statusCode = answer.status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(answer.body))
  }
  const minted = new Map<string, Promise<string>>()
  return {
    name: 'silas-dev-boot',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__wb/boot', (req, res) => {
        const page = new URL(req.url ?? '/', 'http://dev').searchParams.get('page') ?? ''
        const env = {
          home: process.env.SILAS_HOME ?? join(repo, '.dev-home'),
          token: process.env.SILAS_BOOTSTRAP_TOKEN,
        }
        void devBootAnswer(page, env, minted).then((answer) => {
          send(res, answer)
        })
      })
    },
  }
}

export default defineConfig({
  // Also when started from elsewhere (scripts/dev.ts runs it from the repo root).
  root: import.meta.dirname,
  plugins: [react(), devBoot()],
  // Plugin UIs live in their own packages: make sure they all share one React.
  resolve: { dedupe: ['react', 'react-dom', '@tanstack/react-query'] },
  server: { host: '127.0.0.1', port: DEV_PORT, strictPort: true },
  build: {
    rolldownOptions: {
      input: {
        hub: join(import.meta.dirname, 'hub.html'),
        widget: join(import.meta.dirname, 'widget.html'),
        scene: join(import.meta.dirname, 'scene.html'),
        bar: join(import.meta.dirname, 'bar.html'),
        finding: join(import.meta.dirname, 'finding.html'),
        // The pair page (#99), which core's screens listener serves at /pair.
        pair: join(import.meta.dirname, 'pair.html'),
      },
    },
  },
})
