// One core per data home (#193): a second core is refused, and a core that died holds nothing.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startCore, type RunningCore } from '../src/core.ts'
import { HOME_IN_USE_EXIT_CODE, HomeInUseError } from '../src/home-lock.ts'
import { tempHome, testConfig, waitForCoreFile } from './helpers.ts'

const MAIN = join(import.meta.dirname, '..', 'src', 'main.ts')

/** How long the operating system may take to free a killed core's lock. */
const LOCK_FREED_MS = 5_000

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
let children: ChildProcess[] = []
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  // A failed test must not leave a core process behind.
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
      await new Promise((resolve) => child.once('exit', resolve))
    }
  }
  children = []
  await cleanup()
})

/** The real entry point on the test's home, as the shell runs it. */
function coreProcess() {
  const child = spawn(process.execPath, [MAIN], {
    env: { ...process.env, SILAS_HOME: home, SILAS_KEY_PROVIDER: 'file' },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  children.push(child)
  let stderr = ''
  child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
  const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))
  return { child, exited, stderr: () => stderr }
}

describe('one core per data home', () => {
  it('refuses a second core, says why, and leaves the first one running', async () => {
    core = await startCore(testConfig(home), { stdout: false })
    const refused = await startCore(testConfig(home), { stdout: false }).catch((e: unknown) => e)
    expect(refused).toBeInstanceOf(HomeInUseError)
    expect((refused as Error).message).toBe(
      `Another core is already running on the data home ${home} (core.json names pid ` +
        `${String(process.pid)} on port ${String(core.port)}). ` +
        'A home runs one core at a time, so this one stopped.',
    )

    // As a process of its own: one line, its own exit code, and nothing of the first is touched.
    const second = coreProcess()
    expect(await second.exited).toBe(HOME_IN_USE_EXIT_CODE)
    expect(second.stderr().trim().split('\n')).toHaveLength(1)
    expect(second.stderr()).toMatch(/^core failed to start: Another core is already running/)
    const health = await fetch(`http://127.0.0.1:${String(core.port)}/v1/health`)
    expect(health.status).toBe(200)

    // The home is free again once the first core stops.
    await core.stop('test')
    core = await startCore(testConfig(home), { stdout: false })
  }, 20_000)

  it('a core that was killed holds nothing: the next one starts', async () => {
    const dead = coreProcess()
    // A cold start on a CI runner, Windows above all, gets the empty-home test's margin.
    await waitForCoreFile(join(home, 'core.json'), 20_000, () => `: ${dead.stderr()}`)
    dead.child.kill('SIGKILL')
    await dead.exited
    // Nothing was cleaned up: the lock file and core.json are still there.
    expect(existsSync(join(home, 'core.lock'))).toBe(true)
    expect(existsSync(join(home, 'core.json'))).toBe(true)
    // Linux frees a dead process's locks at once; Windows may take a moment (#230). A lock that
    // outlived its process would still be held after LOCK_FREED_MS, and fail the test.
    const until = Date.now() + LOCK_FREED_MS
    for (;;) {
      const next = await startCore(testConfig(home), { stdout: false }).catch((e: unknown) => e)
      if (!(next instanceof HomeInUseError) || Date.now() > until) {
        if (next instanceof Error) throw next
        core = next as RunningCore
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 250))
    }
    expect(core.port).toBeGreaterThan(0)
  }, 40_000)
})
