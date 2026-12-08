// A first start on a brand-new data home, end to end (#161): the real entry point as a child
// process, the real plugin set, the real AI and Telegram clients, and nothing set up: no
// secrets, no owner profile, no Claude key, no bot token. Every portal must either work or ask
// for its connection, and Silas must not trip over an empty factory on his first run.
// It runs with a mix of portals (#201): once core is up, `cli plugins` switches every other
// regular portal off and the dev-only ones on, and core restarts by itself to apply it.
// CI runs this file alone on Linux and Windows (.github/workflows/ci.yml, "empty home").
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { RESTART_EXIT_CODE } from '../src/core.ts'
import type { JobState } from '../src/jobs/scheduler.ts'
import { PLUGINS } from '../src/plugins/plugins.gen.ts'
import { randomToken, waitForCoreFile } from './helpers.ts'

const CORE = join(import.meta.dirname, '..', 'src')
const MAIN = join(CORE, 'main.ts')
const CLI = join(CORE, 'cli.ts')

/** Folders a process might write to besides its data home; each points into the sandbox. */
const OUTSIDE = {
  HOME: 'home-dir',
  USERPROFILE: 'home-dir',
  APPDATA: 'appdata',
  LOCALAPPDATA: 'localappdata',
  TEMP: 'temp',
  TMP: 'temp',
  TMPDIR: 'temp',
  XDG_CONFIG_HOME: 'xdg-config',
  XDG_DATA_HOME: 'xdg-data',
  XDG_CACHE_HOME: 'xdg-cache',
  XDG_STATE_HOME: 'xdg-state',
  CODEX_HOME: 'codex',
} as const

/**
 * The mix: every other regular portal off, and every dev-only and offByDefault one on, unless it
 * has a service.
 */
const regular = PLUGINS.filter(
  (p) => p.manifest.devOnly !== true && p.manifest.offByDefault !== true,
).map((p) => p.manifest.id)
const OFF = regular.filter((_, i) => i % 2 === 1)
// A portal with a service listens on the home network (ADR-0034): this test never switches one on,
// so a run on the hub PC never binds it; the portal's own tests bind an ephemeral port.
const LISTENERS = PLUGINS.filter((p) => p.service !== null).map((p) => p.manifest.id)
const DEV_ON = PLUGINS.filter(
  (p) => (p.manifest.devOnly === true || p.manifest.offByDefault === true) && p.service === null,
).map((p) => p.manifest.id)
const ON = new Set([...regular.filter((id) => !OFF.includes(id)), ...DEV_ON])

/** Each portal's state as core reported it (#206), from both starts: every portal runs in one. */
const states = new Map<string, unknown>()

/** pino's numeric levels. */
const WARN = 40
const ERROR = 50

interface LogLine {
  level: number
  msg?: string
  job?: string
  action?: string
  alert?: string
  status?: string
}

let sandbox = ''
let home: string
let env: Record<string, string>
const admin = randomToken()
let child: ReturnType<typeof spawn> | undefined
let exited: Promise<number | null>
let stdout = ''
let stderr = ''
let base: string

/** core's complete log lines so far; a line still arriving waits for the next read. */
const logLines = (): LogLine[] =>
  stdout
    .split('\n')
    .slice(0, -1)
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as LogLine)

const api = async (method: string, path: string, body?: unknown): Promise<Response> =>
  await fetch(`${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${admin}`,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })

/**
 * Windows PowerShell's own start-up probe: every powershell.exe writes two empty files with these
 * names to TEMP to test the script policy and deletes them a moment later, or leaves them when it
 * is ended first. They are PowerShell's, not core's, and a listing can catch them (CI did,
 * 2026-11-25).
 */
const POWERSHELL_PROBE = /^__PSScriptPolicyTest_[\w.]+\.(?:ps1|psm1)$/

/** Every file under `dir`, relative to it, PowerShell's start-up probe files aside. */
async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries
    .filter((e) => !e.isDirectory() && !POWERSHELL_PROBE.test(e.name))
    .map((e) => relative(dir, join(e.parentPath, e.name)))
}

beforeAll(async () => {
  const root = await mkdtemp(join(tmpdir(), 'silas-empty-home-'))
  sandbox = root
  home = join(root, 'data-home')
  // The parent's SILAS_* settings and any Claude key in the environment stay out.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(
      (e): e is [string, string] =>
        e[1] !== undefined && !/^(SILAS_|ANTHROPIC_|CLAUDE_)/i.test(e[0]),
    ),
  )
  const outside: Record<string, string> = {}
  for (const [name, dir] of Object.entries(OUTSIDE)) {
    outside[name] = join(root, 'outside', dir)
    await mkdir(outside[name], { recursive: true })
  }
  env = {
    ...inherited,
    ...outside,
    SILAS_HOME: home,
    SILAS_KEY_PROVIDER: 'file',
    SILAS_AI_CLIENT: 'anthropic',
    SILAS_TELEGRAM_CLIENT: 'telegram',
    // With no bot, a raised alert isn't sent and is logged at debug only ("alert raised").
    SILAS_LOG_LEVEL: 'debug',
  }

  const startCore = async () => {
    const core = spawn(process.execPath, [MAIN], {
      env: { ...env, SILAS_LIFELINE: 'stdin', SILAS_BOOTSTRAP_TOKEN: admin },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    child = core
    core.stdout.on('data', (d: Buffer) => (stdout += d.toString()))
    core.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    exited = new Promise((resolve) => core.once('exit', resolve))
    for (;;) {
      const info = await waitForCoreFile(join(home, 'core.json'), 20_000, () => `; ${stderr}`)
      if (info.pid === core.pid) return `http://127.0.0.1:${String(info.port)}`
      await new Promise((r) => setTimeout(r, 50))
    }
  }
  base = await startCore()
  // Every regular portal is on in this first start: the ones switched off below run their jobs
  // now, so the alert check covers every portal's first start.
  expect(failedJobs(await runJobs(OFF))).toEqual([])
  await noteStates()
  // Switched beside the running core, which restarts to apply it (main.ts exits for the shell).
  await cli('plugins', 'disable', ...OFF)
  await cli('plugins', 'enable', ...DEV_ON)
  expect(await exited).toBe(RESTART_EXIT_CODE)
  base = await startCore()
}, 120_000)

/** Notes each running portal's state (GET /v1/portals/status, #206). */
async function noteStates(): Promise<void> {
  const res = await api('GET', '/v1/portals/status')
  expect(res.status).toBe(200)
  const { portals } = (await res.json()) as { portals: { id: string; status: unknown }[] }
  for (const p of portals) states.set(p.id, p.status)
}

/** Runs every job of the portals running (or of `ids` only) once; waits until each finished. */
async function runJobs(ids?: readonly string[]): Promise<JobState[]> {
  const list = async () =>
    ((await (await api('GET', '/v1/jobs')).json()) as { jobs: JobState[] }).jobs.filter(
      (j) => ids === undefined || ids.some((id) => j.name.startsWith(`${id}.`)),
    )
  // Each job's last finish as core saw it before this run. Core's own times only: on Windows two
  // processes' clocks can differ by over 10 ms, so a job that finished in 2 ms could look older
  // than a time this process took before asking for it, and never settle.
  const earlier = new Map((await list()).map((j) => [j.name, j.lastFinishedAt]))
  // 409: its schedule is running it already (Hue's every 10 seconds), which finishes later still.
  for (const name of earlier.keys()) {
    expect([202, 409]).toContain((await api('POST', `/v1/jobs/${name}/run`)).status)
  }

  // A failed job's log line can arrive after its state is saved, so wait for both.
  const logged = () => new Set(logLines().flatMap((l) => (l.job === undefined ? [] : [l.job])))
  const settled = (j: JobState) =>
    !j.running &&
    j.lastFinishedAt !== null &&
    j.lastFinishedAt !== earlier.get(j.name) &&
    (j.lastStatus === 'ok' || logged().has(j.name))
  // 120 s, kept from #603, though the two slow runs were this clock skew, not a slow job.
  const deadline = Date.now() + 120_000
  let jobs = await list()
  while (!jobs.every(settled)) {
    if (Date.now() > deadline) {
      const left = jobs.filter((j) => !settled(j)).map((j) => j.name)
      throw new Error(`jobs not settled after 120 s: ${left.join(', ')}`)
    }
    await new Promise((r) => setTimeout(r, 200))
    jobs = await list()
  }
  return jobs
}

/** Jobs that neither worked nor asked for their connection (an ActionError, logged at warn). */
function failedJobs(jobs: JobState[]): string[] {
  const refused = new Set(
    logLines()
      .filter((l) => l.level === WARN && l.msg === 'job refused')
      .map((l) => l.job),
  )
  return jobs
    .filter((j) => j.lastStatus !== 'ok' && !(j.lastStatus === 'error' && refused.has(j.name)))
    .map((j) => `${j.name}: ${String(j.lastStatus)} ${String(j.lastError)}`)
}

/** Runs the command line on the same home; it must succeed. */
async function cli(...args: string[]): Promise<string> {
  const run = spawn(process.execPath, [CLI, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  run.stdout.on('data', (d: Buffer) => (out += d.toString()))
  run.stderr.on('data', (d: Buffer) => (out += d.toString()))
  const code = await new Promise<number | null>((resolve) => run.once('exit', resolve))
  expect(code, out).toBe(0)
  return out
}

afterAll(async () => {
  // After a failed run core may still hold its database open, which Windows won't delete.
  if (child?.exitCode === null) {
    child.kill()
    await exited
  }
  if (sandbox !== '') await rm(sandbox, { recursive: true, force: true })
})

describe('an empty data home', () => {
  it('serves health once core.json is written', async () => {
    const res = await fetch(`${base}/v1/health`)
    expect(res.status).toBe(200)
  })

  it('runs only the portals switched on, and an off one refuses plainly', async () => {
    const { plugins } = (await (await api('GET', '/v1/plugins')).json()) as {
      plugins: { id: string }[]
    }
    expect(new Set(plugins.map((p) => p.id))).toEqual(ON)
    const { actions } = (await (await api('GET', '/v1/actions')).json()) as {
      actions: { name: string }[]
    }
    const owners = new Set(actions.map((a) => a.name.slice(0, a.name.indexOf('.'))))
    for (const id of OFF) expect(owners.has(id), id).toBe(false)
    const off = OFF[0]
    if (off !== undefined) {
      const r = await api('POST', `/v1/actions/${off}.anything`, {})
      expect(r.status).toBe(409)
      expect(await r.json()).toMatchObject({ error: 'portal_off' })
    }
  })

  it('has every portal say it is ready, or what to set up (#206)', async () => {
    await noteStates()
    const runs = PLUGINS.map((p) => p.manifest.id).filter((id) => !LISTENERS.includes(id))
    expect([...states.keys()].sort()).toEqual(runs.sort())
    const unclear = [...states].filter(([, s]) => {
      const status = s as { state?: unknown; step?: unknown }
      if (status.state === 'ready') return false
      return !(status.state === 'needs-setup' && typeof status.step === 'string' && status.step)
    })
    expect(unclear).toEqual([])
  })

  it('passes cli doctor with warnings at most', async () => {
    const doctor = spawn(process.execPath, [CLI, 'doctor'], {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    doctor.stdout.on('data', (d: Buffer) => (out += d.toString()))
    doctor.stderr.on('data', (d: Buffer) => (out += d.toString()))
    const code = await new Promise<number | null>((resolve) => doctor.once('exit', resolve))
    expect(out).not.toContain('✗')
    expect(code, out).toBe(0)
    // The browser link left the build (ADR-0091): the doctor has no line for it.
    expect(out).not.toContain('Browser link')
  }, 30_000)

  it('answers every read-only action without input cleanly, never with a 500', async () => {
    const res = await api('GET', '/v1/actions')
    const { actions } = (await res.json()) as {
      actions: { name: string; mutates: boolean; input: { required?: string[] } }[]
    }
    const reads = actions.filter((a) => !a.mutates && (a.input.required ?? []).length === 0)
    // The list comes from the registry, so it can't silently shrink to nothing.
    expect(reads.length).toBeGreaterThan(5)
    const unclean: string[] = []
    for (const { name } of reads) {
      const r = await api('POST', `/v1/actions/${name}`, {})
      const body = (await r.json()) as { error?: unknown; message?: unknown }
      const clean =
        r.ok ||
        (r.status >= 400 && r.status < 500 && typeof body.error === 'string') ||
        (r.status === 503 && typeof body.error === 'string' && typeof body.message === 'string')
      if (!clean) unclean.push(`${name}: ${String(r.status)} ${JSON.stringify(body)}`)
    }
    expect(unclean).toEqual([])
  }, 60_000)

  it('runs every job once, each working or asking for its connection', async () => {
    const jobs = await runJobs()
    expect(jobs.length).toBeGreaterThan(0)
    for (const id of OFF) expect(jobs.filter((j) => j.name.startsWith(`${id}.`))).toEqual([])
    expect(failedJobs(jobs)).toEqual([])
  }, 180_000)

  it('raises no alert: a portal with no connection asks for it instead (#236)', async () => {
    // Both starts count: beforeAll ran the switched-off portals' jobs in the first start, and
    // this runs the mix's own, whatever ran before it.
    await runJobs()
    const raised = logLines()
      .filter((l) => l.msg === 'alert raised')
      .map((l) => `${String(l.alert)}: ${String(l.status)}`)
    expect(raised).toEqual([])
  }, 180_000)

  it('logs no errors, stops cleanly and writes nothing outside its home', async () => {
    child?.stdin?.end()
    expect(await exited).toBe(0)
    expect(stderr).toBe('')
    const errors = logLines().filter((l) => l.level >= ERROR)
    expect(errors).toEqual([])
    expect(await filesUnder(join(sandbox, 'outside'))).toEqual([])
    expect((await readdir(sandbox)).sort()).toEqual(['data-home', 'outside'])
  }, 30_000)
})
