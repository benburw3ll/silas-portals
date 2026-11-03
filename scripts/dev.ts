// `pnpm dev`: a dev core and the UI dev server, wired together. Core runs on a dev data home
// with a file master key, dev plugins and the fake AI client; the UI gets core's address from
// its core.json and a token made fresh for this run, so no token is ever written down.
// Stop with Ctrl+C: core follows when this process goes (its stdin lifeline closes).
//   WIDGETBUTLER_HOME      data home (default <repo>/.dev-home)
//   WIDGETBUTLER_UI_PORT   UI port (default 5173)
//   WIDGETBUTLER_AI_CLIENT "anthropic" for real AI calls (default "fake")
//   WIDGETBUTLER_TELEGRAM_CLIENT "telegram" to reach Telegram, with WIDGETBUTLER_TELEGRAM_KEY=dev
//                          for the dev bot (default "fake": nothing reaches Telegram)
//   WIDGETBUTLER_DEV_FRESH "1" empties the data home first (the e2e tests use it)
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const repo = fileURLToPath(new URL('..', import.meta.url))
const home = process.env.WIDGETBUTLER_HOME ?? join(repo, '.dev-home')
const uiPort = process.env.WIDGETBUTLER_UI_PORT ?? '5173'
const token = randomBytes(32).toString('base64url')
const uiOrigin = `http://127.0.0.1:${uiPort}`

if (process.env.WIDGETBUTLER_DEV_FRESH === '1') await rm(home, { recursive: true, force: true })

const core = spawn(process.execPath, [join(repo, 'apps', 'core', 'src', 'main.ts')], {
  env: {
    ...process.env,
    WIDGETBUTLER_HOME: home,
    WIDGETBUTLER_KEY_PROVIDER: 'file',
    WIDGETBUTLER_DEV_PLUGINS: '1',
    WIDGETBUTLER_AI_CLIENT: process.env.WIDGETBUTLER_AI_CLIENT ?? 'fake',
    WIDGETBUTLER_TELEGRAM_CLIENT: process.env.WIDGETBUTLER_TELEGRAM_CLIENT ?? 'fake',
    WIDGETBUTLER_TELEGRAM_KEY: process.env.WIDGETBUTLER_TELEGRAM_KEY ?? 'dev',
    WIDGETBUTLER_DEV_ORIGINS: uiOrigin,
    WIDGETBUTLER_LIFELINE: 'stdin',
    WIDGETBUTLER_LOG_LEVEL: process.env.WIDGETBUTLER_LOG_LEVEL ?? 'warn',
    WIDGETBUTLER_BOOTSTRAP_TOKEN: token,
  },
  stdio: ['pipe', 'inherit', 'inherit'],
})
core.once('exit', (code) => {
  console.error(`core exited (${String(code)})`)
  process.exit(code ?? 1)
})

// Wait for this core's core.json (not a stale one from an earlier run), so no window boots
// before core can answer.
for (let i = 0; ; i++) {
  const info = await readFile(join(home, 'core.json'), 'utf8').then(
    (s) => JSON.parse(s) as { pid?: number },
    () => null,
  )
  if (info?.pid === core.pid) break
  if (i > 200) throw new Error(`core did not write ${join(home, 'core.json')} within 20 s`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

// The UI's dev boot endpoint reads these (apps/ui/vite.config.ts).
process.env.WIDGETBUTLER_HOME = home
process.env.WIDGETBUTLER_BOOTSTRAP_TOKEN = token
process.env.WIDGETBUTLER_UI_PORT = uiPort
const ui = await createServer({ configFile: join(repo, 'apps', 'ui', 'vite.config.ts') })
await ui.listen()
console.log(`hub:     ${uiOrigin}/hub.html`)
console.log(`widget:  ${uiOrigin}/widget.html#/example`)
console.log(`gallery: ${uiOrigin}/hub.html#/gallery`)

const stop = () => {
  core.stdin.end()
  void ui.close().then(() => process.exit(0))
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
