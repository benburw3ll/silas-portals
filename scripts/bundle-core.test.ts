// Builds the core bundle outside the repo and runs it, so a change that breaks bundling (a file
// found at runtime, a module that can't be bundled) fails here rather than at packaging time.
import { execFile, spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const run = promisify(execFile)
const script = fileURLToPath(new URL('./bundle-core.ts', import.meta.url))
let tmp: string

beforeAll(async () => {
  tmp = await mkdtemp(join(tmpdir(), 'wb-bundle-'))
  await run(process.execPath, [script, join(tmp, 'app')])
}, 120_000)
afterAll(async () => {
  await rm(tmp, { recursive: true, force: true })
})

describe('the core bundle', () => {
  it('runs on plain Node from outside the repo, and its doctor is green', async () => {
    const token = randomBytes(32).toString('base64url')
    const home = join(tmp, 'home')
    const env = {
      ...process.env,
      SILAS_HOME: home,
      SILAS_KEY_PROVIDER: 'file',
      SILAS_AI_CLIENT: 'fake',
      SILAS_DEV_PLUGINS: '1',
      SILAS_LIFELINE: 'stdin',
      SILAS_LOG_LEVEL: 'warn',
      SILAS_BOOTSTRAP_TOKEN: token,
    }
    const core = spawn(process.execPath, [join(tmp, 'app', 'core.mjs')], { env, cwd: tmp })
    const exited = new Promise<number | null>((resolve) => core.once('exit', resolve))
    try {
      let port: number | undefined
      for (let i = 0; i < 100 && port === undefined; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100))
        port = await readFile(join(home, 'core.json'), 'utf8').then(
          (s) => (JSON.parse(s) as { port: number }).port,
          () => undefined,
        )
      }
      const base = `http://127.0.0.1:${String(port)}/v1`
      const headers = { authorization: `Bearer ${token}`, 'content-type': 'application/json' }
      // The bundle knows its build from the stamp beside it (#191): a commit, or "unknown" where
      // git can't be read, but never "dev".
      const stamp = JSON.parse(await readFile(join(tmp, 'app', 'build.json'), 'utf8')) as {
        id: string
      }
      expect(stamp.id).toMatch(/^([0-9a-f]{10}(-dirty)?|unknown)$/)
      expect(await (await fetch(`${base}/health`)).json()).toMatchObject({ ok: true, build: stamp })
      // The built UI travels in the bundle, and core serves it to the shell's windows (#204).
      const hub = await fetch(`http://127.0.0.1:${String(port)}/hub.html`)
      expect(hub.status).toBe(200)
      expect(hub.headers.get('content-security-policy')).toContain("script-src 'self'")
      const script = /src="(\/assets\/hub-[^"]+\.js)"/.exec(await hub.text())?.[1]
      expect(script).toBeDefined()
      const asset = await fetch(`http://127.0.0.1:${String(port)}${script ?? ''}`)
      expect(asset.status).toBe(200)
      expect(asset.headers.get('cache-control')).toContain('immutable')
      const echo = await fetch(`${base}/actions/example.echo`, {
        method: 'POST',
        headers,
        body: '{"text":"dist","times":2}',
      })
      expect(await echo.json()).toEqual({ output: { text: 'dist dist' } })
      // A plugin's own table: its migrations travel in the bundle's assets (ADR-0012).
      const note = await fetch(`${base}/actions/example.addNote`, {
        method: 'POST',
        headers,
        body: '{"text":"dist"}',
      })
      expect(await note.json()).toEqual({ output: { id: 1 } })
      await fetch(`${base}/profile`, { method: 'PATCH', headers, body: '{"timeZone":"UTC"}' })

      // An encrypted backup through the bundled command line (#71): its database check runs in
      // a worker, which has to work from the bundle too. Without one the doctor warns.
      const cli = (...args: string[]) =>
        run(process.execPath, [join(tmp, 'app', 'cli.mjs'), ...args], { env, cwd: tmp })
      const offsite = join(tmp, 'offsite')
      await mkdir(offsite)
      await cli('backup', 'folder', offsite)
      expect((await cli('backup', 'now')).stdout).toMatch(/read back and verified/)

      const { stdout } = await cli('doctor')
      // Green: no ✗, and the only warnings are portals with nothing stored asking for their
      // setup (#206), as they do on any new home, and the recovery key until it is exported,
      // which only happens on a terminal (#71), and the disk when it isn't encrypted or can't be
      // told (#296).
      expect(stdout).toMatch(/\n(All good\.|0 failed, \d+ warnings\.)/)
      const warned = stdout.split('\n').filter((l) => l.startsWith('!'))
      const known = /^! (Portal \S+ +needs setup: |Recovery key |Disk encryption )/
      expect(warned.filter((l) => !known.test(l))).toEqual([])
      expect(stdout).toContain(`, build ${stamp.id}`)
    } finally {
      core.stdin.end()
      expect(await exited).toBe(0)
    }
  }, 60_000)

  it('ships the Claude statusline, which writes into the data home', async () => {
    const home = join(tmp, 'statusline-home')
    await mkdir(home)
    const env = { ...process.env, SILAS_HOME: home }
    const script = join(tmp, 'app', 'claude-statusline.mjs')
    const line = spawnSync(process.execPath, [script], {
      env,
      cwd: tmp,
      input: '{"rate_limits":{"five_hour":{"used_percentage":12,"resets_at":1}}}',
      encoding: 'utf8',
    })
    expect(line.stdout.trim()).toBe('Claude · 5h 12% · wk -')
    const plan = '{"status":"ok","windows":[{"label":"Weekly","percentUsed":7,"resetsAt":"x"}]}'
    await run(process.execPath, [script, '--save', plan], { env, cwd: tmp })
    expect(JSON.parse(await readFile(join(home, 'claude-limits.json'), 'utf8'))).toMatchObject({
      five_hour: null,
      seven_day: { used_percentage: 7 },
      source: 'desktop-app',
    })
  })
})
