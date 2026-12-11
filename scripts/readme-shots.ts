// `pnpm readme:shots` (or `node scripts/readme-shots.ts`): the README's pictures, every one of them
// from made-up data (#787). It makes a throwaway dev home under the repo, loads the fixture home
// into it (two weeks of synthetic Meal, Quit That and Weight data, as `pnpm dev:fixture`
// does), switches off the portals that would read "Set up" on a dev home, puts Weight's 30-day
// trend and Meal's next check on the desktop at a glance, starts a dev core that serves the built
// UI (scripts/dev.ts) and shoots in the installed Edge with Playwright, at 2x:
//   docs/readme/shots/console-open.png    /scene.html at 1920 by 1080, the console open, clipped to
//                                          the console and its tiles with 24 px of margin
//   docs/readme/shots/pane-weight.png     Weight's body as the console's pane shows it, 655 by 588
//   docs/readme/shots/hub-portals.png     hub.html#/portals at 1440 by 900, with every portal on
//                                          for this one shot: the ones that need a bridge or an
//                                          account read "Set up", which is what that page is for.
//                                          Echo stays off: its Matter bridge binds UDP 5540 on the
//                                          home network, and a second one beside the installed
//                                          app's would read "Not responding".
//   docs/readme/shots/console-mockup.png  the approved mockup, docs/design/console-concept.html, in
//                                          its "A light is red" state, 1200 by 760
//   docs/readme/social.png                the repo's social preview, 1280 by 640 at 1x
// The scene and widget pages paint no background of their own (the desktop shows through them in
// the shell), so the margin around the console and behind the pane is a plain dark backdrop here.
// Nothing comes from the real data home: a SILAS_HOME that is the real one (or inside it) is
// refused (assertDevHome), the dev core gets the dev door's environment (fake AI and Telegram
// clients, whatever the shell's environment says), and the default home is removed when the run
// ends.
//   SILAS_HOME        the dev home to fill (default <repo>/.readme-shots-home, emptied first and
//                     removed after; a home you name must be new, and is not removed)
//   SILAS_SHOTS_PORT  the dev core's port (default 5198)
//   --keep            leave the home in place, with Weight set to Full as well, for the hero
//
// The hero, docs/readme/shots/console.png, is the shell's own capture of the console with Weight's
// body kept open beside it. Only a key press on a display takes it (nothing in core asks the shell
// to capture), so it is the one picture made by hand, on the same home:
//   1. pnpm readme:shots --keep             the home above, with Weight set to Full as well
//   2. $env:SILAS_HOME = "<repo>\.readme-shots-home"; pnpm desktop dev     (needs Rust)
//   3. press the finding hotkey (Super+Shift+F unless changed), type one word, Enter: the shell
//      saves its capture of the console, the tiles and the kept body as a finding in that home
//   4. pnpm readme:shots --hero             with SILAS_HOME still set: reads the newest finding's
//      capture out of that home (as `cli findings export` does, no token needed), crops it to
//      what the shell drew with 48 px of margin (the 24 CSS px the other shots have, at 2x) and
//      writes docs/readme/shots/console.png; `--hero <png>` crops a capture saved another way
//   5. quit the shell from its tray and delete the home
import { spawn, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { ConfigError } from '../apps/core/src/config.ts'
import { openDatabase } from '../apps/core/src/db/client.ts'
import { CliError } from '../apps/core/src/ops/database.ts'
import { assertDevHome, devChatEnv } from '../apps/core/src/ops/dev-door.ts'
import { exportFindings, listFindings } from '../apps/core/src/ops/findings.ts'
import { resolvePaths } from '../apps/core/src/paths.ts'
import { PLUGINS } from '../apps/core/src/plugins/plugins.gen.ts'
import { PortalSwitches } from '../apps/core/src/plugins/switches.ts'
import { loadFixtureHome } from '../apps/core/test/fixtures/dev-home.ts'

const repo = fileURLToPath(new URL('..', import.meta.url))
const readme = join(repo, 'docs', 'readme')
const shots = join(readme, 'shots')
const defaultHome = join(repo, '.readme-shots-home')
const port = Number(process.env.SILAS_SHOTS_PORT ?? 5198)
const origin = `http://127.0.0.1:${port}`
const args = process.argv.slice(2)

/** Sharp at README width. */
const SCALE = 2
/** Around what a page drew, in CSS pixels. */
const MARGIN = 24
/** The desk behind a page that paints none (the mockup's own colour). */
const BACKDROP = { r: 9, g: 9, b: 12, a: 1 }
/** The console's surface, behind a body in its pane. */
const SURFACE = { r: 13, g: 13, b: 17, a: 1 }

/**
 * What shows where a page paints nothing. Core's content security policy allows no injected
 * style, so it is the browser's own default background that is set, through the devtools protocol.
 * The session stays attached: its override goes with it.
 */
async function backdrop(page: Page, color: typeof BACKDROP): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDefaultBackgroundColorOverride', { color })
}

/**
 * On for the console shots: the portals the fixture fills. Every other one is off there, because
 * on a dev home it needs a bridge, an account, a file or the network and would read "Set up" or
 * "No data yet". The example is the dev-only fixture portal, on in every dev run and never in a
 * picture.
 */
const QUIET_ON = new Set(['meal', 'quit-that', 'weight'])

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** What the shell drew in a capture: the image's size and the bounds of its opaque pixels. */
interface Drawn {
  width: number
  height: number
  x0: number
  y0: number
  x1: number
  y1: number
}

const pad = (b: Box, by: number, within: Box): Box => {
  const x = Math.max(within.x, b.x - by)
  const y = Math.max(within.y, b.y - by)
  return {
    x,
    y,
    width: Math.min(within.x + within.width, b.x + b.width + by) - x,
    height: Math.min(within.y + within.height, b.y + b.height + by) - y,
  }
}

const union = (boxes: (Box | null)[]): Box => {
  const all = boxes.filter((b): b is Box => b !== null)
  if (all.length === 0) throw new Error('Nothing to clip to: the page drew no console.')
  const x = Math.min(...all.map((b) => b.x))
  const y = Math.min(...all.map((b) => b.y))
  return {
    x,
    y,
    width: Math.max(...all.map((b) => b.x + b.width)) - x,
    height: Math.max(...all.map((b) => b.y + b.height)) - y,
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** The portal switches of a home no core runs on: `on` says which are on. */
async function setSwitches(home: string, on: (id: string) => boolean): Promise<void> {
  const db = openDatabase(resolvePaths(home).db)
  try {
    const switches = new PortalSwitches(db, PLUGINS, true)
    for (const p of PLUGINS) await switches.set(p.manifest.id, on(p.manifest.id))
  } finally {
    db.close()
  }
}

/**
 * A dev core serving the built UI (scripts/dev.ts), up once /v1/health answers. `env` is the dev
 * door's (devChatEnv: the home, a file key, the fake AI and Telegram clients); what dev.ts would
 * also honour from the shell's environment (a fresh home, stand-in portals) is left out.
 */
async function startCore(env: Record<string, string>, token: string): Promise<ChildProcess> {
  if (await healthy()) {
    throw new CliError(
      `${origin} answers already (a core from an earlier run?): stop it, or set SILAS_SHOTS_PORT.`,
    )
  }
  const inherited = Object.fromEntries(
    Object.entries(env).filter(([k]) => k !== 'SILAS_DEV_FRESH' && k !== 'SILAS_SYNTHETIC_PORTALS'),
  )
  const child = spawn(process.execPath, [join(repo, 'scripts', 'dev.ts')], {
    env: {
      ...inherited,
      SILAS_PORT: String(port),
      SILAS_DEV_UI: 'served',
      SILAS_BOOTSTRAP_TOKEN: token,
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  })
  const ended = new Promise<'ended'>((resolve) => {
    child.once('exit', () => {
      resolve('ended')
    })
  })
  // The UI build and core's boot: up to three minutes on a busy machine.
  const up = (async (): Promise<'up'> => {
    for (let i = 0; i < 1800; i++) {
      if (await healthy()) return 'up'
      await sleep(100)
    }
    child.kill()
    throw new Error(`the dev core did not answer on ${origin} within three minutes`)
  })()
  if ((await Promise.race([ended, up])) === 'ended') {
    throw new Error(`the dev core ended before it answered (${String(child.exitCode)})`)
  }
  return child
}

async function healthy(): Promise<boolean> {
  return fetch(`${origin}/v1/health`, { signal: AbortSignal.timeout(2000) }).then(
    (r) => r.ok,
    () => false,
  )
}

/** Ends the dev core (its stdin lifeline closes with the script that spawned it). */
async function stopCore(child: ChildProcess): Promise<void> {
  if (child.exitCode === null) {
    const ended = new Promise<void>((resolve) => {
      child.once('exit', () => {
        resolve()
      })
    })
    child.kill()
    await ended
  }
  for (let i = 0; i < 200 && (await healthy()); i++) await sleep(100)
}

async function api(token: string, method: string, path: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`)
  return res.json()
}

/**
 * One `plugin:<id>` token per portal of this core, minted with the admin token as the shell mints a
 * body window's (#851): a body that read core under the admin token got the admin's answer, in a
 * shape its reader refuses (#1289).
 */
async function portalTokens(token: string): Promise<Record<string, string>> {
  const { plugins } = (await api(token, 'GET', '/v1/plugins')) as { plugins: { id: string }[] }
  const out: Record<string, string> = {}
  for (const { id } of plugins) {
    const minted = (await api(token, 'POST', '/v1/auth/tokens', {
      name: `window:${id}`,
      scopes: [`plugin:${id}`],
      ephemeral: true,
    })) as { token?: unknown }
    if (typeof minted.token !== 'string') throw new Error(`core minted no token for ${id}`)
    out[id] = minted.token
  }
  return out
}

/**
 * A context whose pages get window.__WB__ as the shell gives it (apps/ui/e2e/fixtures.ts): a
 * portal's body (widget.html#/<id>) its portal's token, every other page the admin token.
 */
async function appContext(browser: Browser, token: string): Promise<BrowserContext> {
  const health = (await (await fetch(`${origin}/v1/health`)).json()) as { apiVersion: number }
  const boot = {
    coreUrl: origin,
    admin: token,
    portals: await portalTokens(token),
    apiVersion: health.apiVersion,
  }
  const context = await browser.newContext({ deviceScaleFactor: SCALE })
  // A string, as the page's other scripts here: these scripts are typed without the DOM.
  await context.addInitScript({
    content: `(() => {
      const b = ${JSON.stringify(boot)}
      const m = location.pathname === '/widget.html' ? /^#[/]?([a-z][a-z0-9-]*)/.exec(location.hash) : null
      const token = (m === null ? undefined : b.portals[m[1]]) ?? b.admin
      window.__WB__ = Object.freeze({ coreUrl: b.coreUrl, token, apiVersion: b.apiVersion })
    })()`,
  })
  return context
}

/** The page loaded, its requests settled and a moment for what they drew. */
async function settled(page: Page, url: string, viewport: Box): Promise<void> {
  await page.setViewportSize({ width: viewport.width, height: viewport.height })
  await page.goto(url)
  await page.waitForLoadState('networkidle')
  await sleep(1200)
}

const VIEW = { x: 0, y: 0 }

async function shootConsole(context: BrowserContext): Promise<string> {
  const page = await context.newPage()
  await backdrop(page, BACKDROP)
  const viewport = { ...VIEW, width: 1920, height: 1080 }
  await settled(page, `${origin}/scene.html`, viewport)
  const strip = page.getByRole('region', { name: 'The console' })
  await strip.getByRole('button', { name: 'Open the console' }).click()
  await page.getByRole('region', { name: 'Overview' }).waitFor()
  await page.waitForLoadState('networkidle')
  await sleep(1200)
  // With no shell the scene draws the prompt's window's place under the console, a dashed outline
  // (#974); in the shell the window itself sits there, and it is not part of the picture.
  await page.evaluate(`(() => {
    for (const p of document.querySelectorAll('[class*="promptPlace"]')) p.style.visibility = 'hidden'
  })()`)
  const tiles = await Promise.all(
    (await page.locator('[data-slot]').all()).map((t) => t.boundingBox()),
  )
  const panel = await page.locator('[data-open]').first().boundingBox()
  const clip = pad(union([panel, ...tiles]), MARGIN, viewport)
  const out = join(shots, 'console-open.png')
  await page.screenshot({ path: out, clip })
  await page.close()
  return out
}

async function shootPane(context: BrowserContext): Promise<string> {
  const page = await context.newPage()
  await backdrop(page, SURFACE)
  await settled(page, `${origin}/widget.html#/weight?view=focus&place=pane`, {
    ...VIEW,
    width: 655,
    height: 588,
  })
  await page.locator('[data-place="pane"]').waitFor()
  const out = join(shots, 'pane-weight.png')
  await page.screenshot({ path: out })
  await page.close()
  return out
}

async function shootHub(context: BrowserContext, hash: string, file: string): Promise<string> {
  const page = await context.newPage()
  await settled(page, `${origin}/hub.html#${hash}`, { ...VIEW, width: 1440, height: 900 })
  await page.getByRole('navigation', { name: 'Hub pages' }).waitFor()
  const out = join(shots, file)
  await page.screenshot({ path: out })
  await page.close()
  return out
}

/** The approved mockup in its red state (its default), cropped to the console and its tiles. */
async function shootMockup(browser: Browser): Promise<string> {
  const viewport = { ...VIEW, width: 1200, height: 760 }
  const page = await browser.newPage({ deviceScaleFactor: SCALE, viewport })
  await page.goto(pathToFileURL(join(repo, 'docs', 'design', 'console-concept.html')).href)
  // The page's own header (its state switch) is not part of the picture.
  await page.addStyleTag({ content: '.mock { visibility: hidden; }' })
  await sleep(1500)
  const cluster = await page.locator('.cluster').boundingBox()
  const clip = pad(union([cluster]), MARGIN, viewport)
  const out = join(shots, 'console-mockup.png')
  await page.screenshot({ path: out, clip })
  await page.close()
  return out
}

/** The social preview: the strip reading ALL CLEAR, the title and the tagline, 1280 by 640. */
async function shootSocial(browser: Browser): Promise<string> {
  const page = await browser.newPage({
    deviceScaleFactor: 1,
    viewport: { width: 1280, height: 640 },
  })
  await page.setContent(SOCIAL)
  await sleep(300)
  const out = join(readme, 'social.png')
  await page.screenshot({ path: out })
  await page.close()
  return out
}

const SOCIAL = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; height: 100%; }
  body {
    width: 1280px; height: 640px; overflow: hidden; color: #ececf1;
    font: 13px/1.45 'Segoe UI Variable Text', 'Segoe UI', system-ui, sans-serif;
    background:
      radial-gradient(900px 620px at 84% 10%, rgba(124, 77, 255, 0.2), transparent 62%),
      linear-gradient(#09090c, #050507);
    display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 44px;
  }
  .mono { font-family: 'Cascadia Mono', 'Cascadia Code', Consolas, ui-monospace, monospace; font-variant-numeric: tabular-nums; }
  h1 { margin: 0; font-size: 64px; font-weight: 600; letter-spacing: -0.01em; }
  p { margin: 0; font-size: 26px; color: rgba(236, 236, 241, 0.78); }
  .strip {
    width: 880px; height: 44px; box-sizing: border-box; padding: 0 14px;
    display: flex; align-items: center; gap: 12px; border-radius: 10px;
    background: rgb(13 13 17 / 0.94); border: 1px solid rgb(255 255 255 / 0.09);
    box-shadow: 0 8px 32px rgb(0 0 0 / 0.5); font-size: 12px;
  }
  .mark { display: flex; align-items: center; gap: 8px; font-size: 10.5px; letter-spacing: 0.09em; font-weight: 600; }
  .gem { width: 9px; height: 9px; background: #9d7bff; transform: rotate(45deg); border-radius: 1px; }
  .sep { width: 1px; height: 18px; background: rgb(255 255 255 / 0.12); }
  .chip { display: flex; align-items: center; gap: 7px; font-size: 10.5px; letter-spacing: 0.09em; font-weight: 600; padding: 0 9px; height: 24px; border-radius: 6px; background: rgb(255 255 255 / 0.06); border: 1px solid rgb(255 255 255 / 0.09); }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: rgba(236, 236, 241, 0.5); }
  .ticker { color: rgba(236, 236, 241, 0.78); }
  .ticker b { color: #ececf1; font-weight: 500; }
  .clock { margin-left: auto; color: rgba(236, 236, 241, 0.62); }
  .kbd, .btn { height: 24px; box-sizing: border-box; padding: 0 9px; border-radius: 6px; border: 1px solid rgb(255 255 255 / 0.1); background: rgb(255 255 255 / 0.06); display: flex; align-items: center; color: rgba(236, 236, 241, 0.78); }
  .kbd { font-size: 11px; }
  .chev { width: 24px; height: 24px; display: flex; align-items: center; justify-content: center; color: rgba(236, 236, 241, 0.62); }
</style></head><body>
  <h1>Silas Portals</h1>
  <div class="strip">
    <span class="mark"><i class="gem"></i>SILAS</span>
    <i class="sep"></i>
    <span class="chip"><i class="dot"></i>ALL CLEAR</span>
    <span class="ticker">Next: <b>Meal 3</b> · <span class="mono">18:30</span> · <span class="mono">T− 02:14:08</span></span>
    <span class="clock mono">Fri 15 Mar 16:15</span>
    <span class="kbd mono">&gt;_</span>
    <span class="btn">Open the hub</span>
    <span class="chev"><svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M4 9.5l4-4 4 4"/></svg></span>
  </div>
  <p>A goblin in the walls who notices things.</p>
</body></html>`

/**
 * The hero from the newest capture in the kept home: the shell's finding, read out of the home
 * the way `cli findings export` does (no core and no token needed), into a folder under the OS's
 * temp that goes when the crop is done.
 */
async function heroFromHome(): Promise<string> {
  // The real data home is refused here, as for a run.
  const { config } = devChatEnv(process.env, defaultHome)
  const { findings } = await listFindings(config)
  const newest = findings.find((f) => f.capture !== null)
  if (newest === undefined) {
    throw new CliError(
      `No finding with a capture in ${config.home}: press the finding hotkey on the shell first.`,
    )
  }
  const folder = await mkdtemp(join(tmpdir(), 'readme-hero-'))
  try {
    await exportFindings(config, folder)
    return await hero(join(folder, 'captures', `${String(newest.id)}.png`))
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * The hero from a file of the shell's own capture: cropped to what the shell drew, which is
 * everything that isn't transparent, with the other shots' margin in the capture's own pixels
 * (24 CSS px at 2x), written as docs/readme/shots/console.png.
 */
async function hero(file: string): Promise<string> {
  const png = await readFile(file)
  const browser = await chromium.launch({ channel: 'msedge' })
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 })
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent"><img src="data:image/png;base64,${png.toString('base64')}"></body></html>`,
    )
    const bounds = await page.evaluate<Drawn | null>(`(async () => {
      const img = document.querySelector('img')
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1
      for (let y = 0; y < c.height; y++) {
        for (let x = 0; x < c.width; x++) {
          if (d[(y * c.width + x) * 4 + 3] === 0) continue
          if (x < x0) x0 = x
          if (x > x1) x1 = x
          if (y < y0) y0 = y
          if (y > y1) y1 = y
        }
      }
      return x1 < 0 ? null : { width: c.width, height: c.height, x0, y0, x1, y1 }
    })()`)
    if (bounds === null) throw new CliError(`${file} shows nothing: every pixel is transparent.`)
    const whole = { ...VIEW, width: bounds.width, height: bounds.height }
    await page.setViewportSize(whole)
    const drawn = {
      x: bounds.x0,
      y: bounds.y0,
      width: bounds.x1 - bounds.x0 + 1,
      height: bounds.y1 - bounds.y0 + 1,
    }
    const out = join(shots, 'console.png')
    await page.screenshot({
      path: out,
      clip: pad(drawn, MARGIN * SCALE, whole),
      omitBackground: true,
    })
    return out
  } finally {
    await browser.close()
  }
}

async function main(): Promise<void> {
  const heroAt = args.indexOf('--hero')
  if (heroAt !== -1) {
    const file = args[heroAt + 1]
    console.log(file === undefined ? await heroFromHome() : await hero(file))
    return
  }
  const named = process.env.SILAS_HOME !== undefined && process.env.SILAS_HOME !== ''
  const keep = args.includes('--keep')
  if (!named) await rm(defaultHome, { recursive: true, force: true })
  // The real data home is refused here, before anything is read or written.
  const { env, config } = devChatEnv(process.env, defaultHome)
  const home = config.home
  assertDevHome(home, config.localAppData)
  const { today } = await loadFixtureHome(config)
  console.log(`Fixture home at ${home} (its today is ${today}).`)

  const token = randomBytes(32).toString('base64url')
  const written: string[] = []
  let core: ChildProcess | null = null
  const onInt = () => {
    core?.kill()
    process.exit(130)
  }
  process.once('SIGINT', onInt)
  const browser = await chromium.launch({ channel: 'msedge' })
  try {
    // The hub's Portals page, with every portal on: what each one is and wants is its point.
    // Not Echo (its bridge, see the top) and not the dev-only example.
    await setSwitches(home, (id) => id !== 'example' && id !== 'echo')
    core = await startCore(env, token)
    try {
      const context = await appContext(browser, token)
      written.push(await shootHub(context, '/portals', 'hub-portals.png'))
      await context.close()
    } finally {
      await stopCore(core)
      core = null
    }
    // The console, quiet: only the portals the fixture filled, two of them at a glance.
    await setSwitches(home, (id) => QUIET_ON.has(id))
    core = await startCore(env, token)
    try {
      await api(token, 'PUT', '/v1/layout/weight/desktop', { show: 'glance', view: 'trend' })
      await api(token, 'PUT', '/v1/layout/meal/desktop', { show: 'glance', view: 'next' })
      const context = await appContext(browser, token)
      written.push(await shootConsole(context))
      written.push(await shootPane(context))
      await context.close()
      // For the hero by hand: Weight's body kept open beside the console.
      if (keep) await api(token, 'PUT', '/v1/layout/weight/desktop', { show: 'full' })
    } finally {
      await stopCore(core)
      core = null
    }
    written.push(await shootMockup(browser))
    written.push(await shootSocial(browser))
  } finally {
    process.off('SIGINT', onInt)
    await browser.close()
    // The default home goes unless it is kept for the hero; a home the owner named is theirs.
    if (!keep && !named) await rm(home, { recursive: true, force: true })
  }
  for (const file of written) console.log(file)
  if (keep || named) {
    console.log(`The home stays at ${home}${keep ? ', with Weight set to Full' : ''}.`)
  }
}

try {
  await main()
} catch (err) {
  console.error(err instanceof CliError || err instanceof ConfigError ? err.message : err)
  process.exit(1)
}
