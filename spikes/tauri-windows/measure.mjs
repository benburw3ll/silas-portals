// Runs the spike against a real (bundled) core and measures it:
//   node spikes/tauri-windows/measure.mjs <spike.exe> <repo> <legacyRoot> <out.json>
// Core gets a temporary data home, the file key provider and the fake AI client. Each run starts
// the spike with --selftest, waits for its report, then measures the process tree with the widgets
// showing and hidden. Prints a summary; writes everything to <out.json>.
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const [exe, repo, legacyRoot, outFile] = process.argv.slice(2)
const here = import.meta.dirname
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const tmp = await mkdtemp(join(tmpdir(), 'wb-spike-'))

async function measure(args) {
  const { stdout } = await run(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(here, 'measure-tree.ps1'), ...args],
    { maxBuffer: 1 << 20 },
  )
  return JSON.parse(stdout)
}
const tree = (pid) => measure(['-RootPid', String(pid)])

// What each widget page shows, read over the DevTools protocol (warm-up run only).
const DEBUG_PORT = 9333
async function pageTexts() {
  const targets = await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`)).json()
  const pages = targets.filter((t) => t.type === 'page' && t.url.includes('widget.html'))
  return Promise.all(
    pages.map(
      (t) =>
        new Promise((resolve) => {
          const ws = new WebSocket(t.webSocketDebuggerUrl)
          ws.onopen = () =>
            ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: 'document.body.innerText', returnByValue: true } }))
          ws.onmessage = (e) => {
            const m = JSON.parse(e.data)
            if (m.id !== 1) return
            ws.close()
            resolve({ url: t.url, text: String(m.result?.result?.value ?? '').replace(/\s+/g, ' ').slice(0, 120) })
          }
          ws.onerror = () => resolve({ url: t.url, text: '(could not read)' })
        }),
    ),
  )
}

async function waitFor(read, ms) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await read().catch(() => undefined)
    if (v !== undefined) return v
    await sleep(200)
  }
  throw new Error('timed out')
}

// 1. Core, bundled and started like the shell will.
console.log((await run(process.execPath, [join(repo, 'scripts', 'bundle-core.ts'), join(tmp, 'app')])).stdout.trim())
const token = randomBytes(32).toString('base64url')
const home = join(tmp, 'home')
const core = spawn(process.execPath, [join(tmp, 'app', 'core.mjs')], {
  env: {
    ...process.env,
    WIDGETBUTLER_HOME: home,
    WIDGETBUTLER_LEGACY_ROOT: legacyRoot,
    WIDGETBUTLER_KEY_PROVIDER: 'file',
    WIDGETBUTLER_AI_CLIENT: 'fake',
    WIDGETBUTLER_LIFELINE: 'stdin',
    WIDGETBUTLER_LOG_LEVEL: 'warn',
    WIDGETBUTLER_BOOTSTRAP_TOKEN: token,
  },
  stdio: ['pipe', 'inherit', 'inherit'],
})
const info = await waitFor(async () => {
  const j = JSON.parse(await readFile(join(home, 'core.json'), 'utf8'))
  return j.pid === core.pid ? j : undefined
}, 20_000)
const coreUrl = `http://127.0.0.1:${info.port}`
console.log(`core on ${coreUrl}`)

// `manual` as a fifth argument: 9 widgets for checking by hand, until "Quit spike" in the tray.
if (process.argv[6] === 'manual') {
  const child = spawn(exe, ['--windows', '9'], {
    env: { ...process.env, WB_SPIKE_CORE_URL: coreUrl, WB_SPIKE_TOKEN: token },
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  console.log(`spike running (pid ${child.pid}); quit it from its tray icon`)
  await new Promise((resolve) => child.once('exit', resolve))
  core.stdin.end()
  await sleep(1_000)
  await rm(tmp, { recursive: true, force: true }).catch(() => {})
  console.log('spike and core stopped')
  process.exit(0)
}

// 2. The spike runs.
// Tauri's own WebView2 switches, kept when a run replaces them through the environment.
const TAURI_ARGS = '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection'
// `zorder` as a fifth argument repeats only the self-test (no memory measurements).
const zorderOnly = process.argv[6] === 'zorder'
const zorderRuns = [1, 2, 3].map((i) => ({ name: `z-order check ${i} (3 windows)`, windows: 3, subclass: true, measure: false }))
const runs = zorderOnly ? [...zorderRuns, { name: 'z-order check (9 windows)', windows: 9, subclass: true, measure: false }] : [
  { name: 'warm-up (3 windows)', windows: 3, subclass: true, measure: false },
  { name: '3 windows', windows: 3, subclass: true, measure: true },
  { name: '9 windows', windows: 9, subclass: true, measure: true },
  {
    name: '9 windows, one renderer process',
    windows: 9,
    subclass: true,
    measure: true,
    env: { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${TAURI_ARGS} --renderer-process-limit=1` },
  },
  { name: '9 windows, no subclass', windows: 9, subclass: false, measure: true },
]
const results = []
for (const r of runs) {
  const report = join(tmp, `report-${results.length}.json`)
  const args = ['--windows', String(r.windows), '--selftest', ...(r.subclass ? [] : ['--no-subclass'])]
  const debug = r.measure ? {} : { WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `${TAURI_ARGS} --remote-debugging-port=${DEBUG_PORT}` }
  const child = spawn(exe, args, {
    env: { ...process.env, ...debug, ...r.env, WB_SPIKE_CORE_URL: coreUrl, WB_SPIKE_TOKEN: token, WB_SPIKE_REPORT: report },
    stdio: ['pipe', 'inherit', 'inherit'],
  })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  const selftest = await waitFor(async () => JSON.parse(await readFile(report, 'utf8')), 120_000)
  if (!r.measure) {
    for (const p of await pageTexts().catch((e) => [{ url: '-', text: `DevTools not reachable: ${e.message}` }])) {
      console.log(`  page ${p.url}\n    shows: ${p.text}`)
    }
  }
  let shown, hidden
  if (r.measure) {
    await sleep(15_000)
    shown = await tree(child.pid)
    child.stdin.write('hide\n')
    await sleep(10_000)
    hidden = await tree(child.pid)
  }
  child.stdin.write('quit\n')
  const code = await Promise.race([exited, sleep(10_000).then(() => 'timeout')])
  if (code === 'timeout') child.kill()
  await sleep(3_000)
  results.push({ ...r, exitCode: code, shown, hidden, selftest })
  console.log(`\n== ${r.name}: pages ${selftest.pagesLoaded}/${r.windows} in ${selftest.msToAllPagesLoaded} ms`)
  if (shown) {
    console.log(`  showing: ${shown.processes} processes, WS ${shown.workingSetMB} MB, private WS ${shown.privateWorkingSetMB} MB, private bytes ${shown.privateBytesMB} MB`)
    console.log(`  hidden:  WS ${hidden.workingSetMB} MB, private WS ${hidden.privateWorkingSetMB} MB, private bytes ${hidden.privateBytesMB} MB`)
    console.log(`  by name: ${JSON.stringify(shown.byName)}`)
  }
  for (const s of selftest.snapshots) {
    const below = [...new Set(s.windows.flatMap((w) => w.appWindowsBelow))]
    const activation =
      (s.activationSucceeded === undefined ? '' : `, activation worked: ${s.activationSucceeded}`) +
      (s.userAppKeptFocus === undefined ? '' : `, your app kept the focus: ${s.userAppKeptFocus}`) +
      (s.focusReturned === undefined ? '' : `, focus handed back: ${s.focusReturned}`)
    console.log(
      `  [${s.stage}] tool windows: ${s.allToolWindows}, none in Alt+Tab: ${s.noneInAltTab}, all at bottom: ${s.allAtBottom}, foreground: ${s.foregroundWidget ?? '-'}${activation}` +
        (below.length > 0 ? `\n      app windows below a widget: ${JSON.stringify(below)}` : ''),
    )
  }
  console.log(`  show all (ms): ${selftest.msToShowAll.map((m) => m.toFixed(1)).join(', ')}`)
}

// 3. Core and v0.1 for comparison.
const coreMem = await tree(core.pid)
const legacy = await measure(['-Match', '(?i)\\\\widget(butler|hub)\\\\(widgets|hub)\\\\'])
console.log(`\ncore: WS ${coreMem.workingSetMB} MB, private WS ${coreMem.privateWorkingSetMB} MB, private bytes ${coreMem.privateBytesMB} MB`)
console.log(`v0.1: ${legacy.processes} processes, WS ${legacy.workingSetMB} MB, private WS ${legacy.privateWorkingSetMB} MB, private bytes ${legacy.privateBytesMB} MB`)

core.stdin.end()
await sleep(1_000)
await writeFile(outFile, JSON.stringify({ at: new Date().toISOString(), results, core: coreMem, legacy }, null, 2))
await rm(tmp, { recursive: true, force: true }).catch(() => {})
console.log(`\nwrote ${outFile}`)
