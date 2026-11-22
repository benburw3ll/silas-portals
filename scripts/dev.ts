// `pnpm dev`: a dev core and the UI dev server, wired together. Core runs on a dev data home
// with a file master key, dev plugins and the fake AI client; the UI gets core's address from
// its core.json and a token made fresh for this run, so no token is ever written down.
// Stop with Ctrl+C: core follows when this process goes (its stdin lifeline closes).
//   SILAS_HOME             data home (default <repo>/.dev-home); never the real one
//   SILAS_UI_PORT          UI port (default 5173)
//   SILAS_AI_CLIENT        "anthropic" for real AI calls (default "fake")
//   SILAS_TELEGRAM_CLIENT  "telegram" to reach Telegram, with SILAS_TELEGRAM_KEY=dev for the
//                          dev bot (default "fake": nothing reaches Telegram)
//                          pnpm dev:bot runs the dev bot from one shared home instead, and
//                          pnpm dev:chat tries the Telegram door in a terminal (#199)
//   SILAS_BROWSER          "extension" for a browser linked with `cli browser link` (default
//                          "fake": ctx.browser serves the pages in SILAS_BROWSER_PAGES, a
//                          folder with a pages.json, and nothing reaches a real page; ADR-0051)
//                          "fake-setup": the same, but not linked yet, to walk a Set-up (ADR-0053);
//                          SILAS_BROWSER_STEP_MS makes each step the owner would take (loading
//                          the extension, Allow) wait that long, to see the screens between
//   SILAS_DEV_FRESH        "1" empties the data home first (the e2e tests use it)
//   SILAS_DEV_UI           "served": no UI dev server; the UI is built and core serves it, as
//                          the app's windows get it (#204). Needs SILAS_PORT, and the page needs
//                          window.__WB__ from whoever opens it (the e2e tests inject it)
//   SILAS_BOOTSTRAP_TOKEN  core's admin token for this run (default: a fresh one)
//   SILAS_SYNTHETIC_PORTALS  <n> stand-ins of the example portal (0 to 30) for the scene's tests
//                          (#395); core refuses it on the real data home
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build, createServer } from 'vite'
import { assertDevHome } from '../apps/core/src/ops/dev-door.ts'
import { CliError } from '../apps/core/src/ops/database.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const home = process.env.SILAS_HOME ?? join(repo, '.dev-home')
// Before anything is read or removed: SILAS_DEV_FRESH empties the home, and core refuses the
// real one only once it starts, after that; and a relative home only after it was removed.
if (!isAbsolute(home)) {
  console.error('SILAS_HOME must be an absolute path.')
  process.exit(1)
}
try {
  assertDevHome(home, process.env.LOCALAPPDATA ?? null)
} catch (err) {
  if (!(err instanceof CliError)) throw err
  console.error(err.message)
  process.exit(1)
}
const served = process.env.SILAS_DEV_UI === 'served'
const corePort = process.env.SILAS_PORT
if (served && (corePort === undefined || corePort === '')) {
  throw new Error('SILAS_DEV_UI=served needs SILAS_PORT: the page and core share that origin.')
}
const uiPort = process.env.SILAS_UI_PORT ?? '5173'
const token = process.env.SILAS_BOOTSTRAP_TOKEN ?? randomBytes(32).toString('base64url')
// Served, the pages come from core itself, so its own origin calls it.
const originPort = served ? (corePort ?? '') : uiPort
const uiOrigin = `http://127.0.0.1:${originPort}`
// A preview tool may open the same server as localhost: core allows both names of this port.
const devOrigins = `${uiOrigin},http://localhost:${originPort}`
const uiConfig = join(repo, 'apps', 'ui', 'vite.config.ts')

if (process.env.SILAS_DEV_FRESH === '1') await rm(home, { recursive: true, force: true })
if (served) await build({ configFile: uiConfig, logLevel: 'warn' })

const core = spawn(process.execPath, [join(repo, 'apps', 'core', 'src', 'main.ts')], {
  env: {
    ...process.env,
    SILAS_HOME: home,
    SILAS_KEY_PROVIDER: 'file',
    SILAS_DEV_PLUGINS: '1',
    SILAS_AI_CLIENT: process.env.SILAS_AI_CLIENT ?? 'fake',
    SILAS_TELEGRAM_CLIENT: process.env.SILAS_TELEGRAM_CLIENT ?? 'fake',
    SILAS_TELEGRAM_KEY: process.env.SILAS_TELEGRAM_KEY ?? 'dev',
    SILAS_BROWSER: process.env.SILAS_BROWSER ?? 'fake',
    SILAS_DEV_ORIGINS: devOrigins,
    SILAS_LIFELINE: 'stdin',
    SILAS_LOG_LEVEL: process.env.SILAS_LOG_LEVEL ?? 'warn',
    SILAS_BOOTSTRAP_TOKEN: token,
  },
  stdio: ['pipe', 'inherit', 'inherit'],
})
core.once('exit', (code) => {
  console.error(`core exited (${String(code)})`)
  process.exit(code ?? 1)
})

// Wait for this core's core.json (not a stale one from an earlier run), so no window boots
// before core can answer. A minute: core boots in seconds, but CI's runners share one PC and a
// busy one has taken more than 20 s.
for (let i = 0; ; i++) {
  const info = await readFile(join(home, 'core.json'), 'utf8').then(
    (s) => JSON.parse(s) as { pid?: number },
    () => null,
  )
  if (info?.pid === core.pid) break
  if (i > 600) throw new Error(`core did not write ${join(home, 'core.json')} within 60 s`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

// The UI's dev boot endpoint reads these (apps/ui/vite.config.ts).
process.env.SILAS_HOME = home
process.env.SILAS_BOOTSTRAP_TOKEN = token
process.env.SILAS_UI_PORT = uiPort
const ui = served ? null : await createServer({ configFile: uiConfig })
await ui?.listen()
console.log(`hub:     ${uiOrigin}/hub.html`)
console.log(`widget:  ${uiOrigin}/widget.html#/example`)
console.log(`gallery: ${uiOrigin}/hub.html#/gallery`)

const stop = () => {
  core.stdin.end()
  void (ui?.close() ?? Promise.resolve()).then(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
