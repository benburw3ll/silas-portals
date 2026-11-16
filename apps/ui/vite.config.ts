// Five pages: hub.html (the hub window), widget.html#/<plugin> (every widget window), bar.html
// (the command bar, #504), finding.html (the finding box, #505, which holds no core token) and
// scene.html (the desktop scene's window, ADR-0030). In the
// app the shell injects window.__WB__ (core's address and the window's token) before any script
// runs. In dev there is no shell, so /__wb/boot serves the same from the dev core's core.json
// and SILAS_BOOTSTRAP_TOKEN; see README.md.
import react from '@vitejs/plugin-react'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig, type Plugin } from 'vite'

const repo = fileURLToPath(new URL('../..', import.meta.url))
const DEV_PORT = Number(process.env.SILAS_UI_PORT ?? 5173)

function devBoot(): Plugin {
  const send = (res: ServerResponse, status: number, body: object) => {
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(body))
  }
  return {
    name: 'silas-dev-boot',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__wb/boot', (_req, res) => {
        void (async () => {
          const home = process.env.SILAS_HOME ?? join(repo, '.dev-home')
          const token = process.env.SILAS_BOOTSTRAP_TOKEN
          if (token === undefined || token === '') {
            send(res, 503, {
              error: 'Set SILAS_BOOTSTRAP_TOKEN to the token the dev core uses.',
            })
            return
          }
          let info: { port: number; apiVersion: number }
          try {
            info = JSON.parse(await readFile(join(home, 'core.json'), 'utf8')) as typeof info
          } catch {
            send(res, 503, { error: `No core.json in ${home}: start the dev core first.` })
            return
          }
          send(res, 200, {
            coreUrl: `http://127.0.0.1:${String(info.port)}`,
            token,
            apiVersion: info.apiVersion,
          })
        })()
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
      },
    },
  },
})
