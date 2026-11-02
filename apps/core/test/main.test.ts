// End to end: the real entry point as a child process, the way the shell will run it.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readCoreFile, type CoreFile } from '../src/core-file.ts'
import { tempHome } from './helpers.ts'

const MAIN = join(import.meta.dirname, '..', 'src', 'main.ts')

let home: string
let cleanup: () => Promise<void>
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(() => cleanup())

async function waitForCoreFile(path: string, timeoutMs: number): Promise<CoreFile> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const info = await readCoreFile(path)
    if (info) return info
    if (Date.now() > deadline) throw new Error('core.json never appeared')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('core process', () => {
  it('starts, serves health, and exits cleanly when its stdin lifeline closes', async () => {
    const child = spawn(process.execPath, [MAIN], {
      env: {
        ...process.env,
        WIDGETBUTLER_HOME: home,
        WIDGETBUTLER_LIFELINE: 'stdin',
        WIDGETBUTLER_KEY_PROVIDER: 'file',
      },
      stdio: ['pipe', 'ignore', 'pipe'],
    })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    const exited = new Promise<number | null>((resolve) => child.once('exit', resolve))

    const coreFile = join(home, 'core.json')
    const info = await waitForCoreFile(coreFile, 10_000)
    expect(info.pid).toBe(child.pid)
    const res = await fetch(`http://127.0.0.1:${String(info.port)}/v1/health`)
    expect(res.status).toBe(200)

    child.stdin.end()
    expect(await exited).toBe(0)
    expect(stderr).toBe('')
    expect(await readCoreFile(coreFile)).toBeNull()
  }, 20_000)

  it('refuses to start without a data home, with a clear message', async () => {
    const env = { ...process.env }
    delete env.WIDGETBUTLER_HOME
    delete env.LOCALAPPDATA
    const child = spawn(process.execPath, [MAIN], { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()))
    const code = await new Promise<number | null>((resolve) => child.once('exit', resolve))
    expect(code).toBe(1)
    expect(stderr).toMatch(/Set WIDGETBUTLER_HOME/)
  }, 20_000)
})
