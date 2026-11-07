import { request } from 'node:http'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEFAULT_HOME_DIR, loadConfig } from '../src/config.ts'
import { readCoreFile } from '../src/core-file.ts'
import { startCore, type RunningCore } from '../src/core.ts'
import { flushLogger } from '../src/log.ts'
import { API_VERSION } from '../src/version.ts'
import { tempHome, testConfig } from './helpers.ts'

let home: string
let cleanup: () => Promise<void>
let core: RunningCore | undefined
beforeEach(async () => {
  ;({ home, cleanup } = await tempHome())
})
afterEach(async () => {
  await core?.stop('test done')
  core = undefined
  await cleanup()
})

/** A raw HTTP GET, so the test controls the Host header (fetch does not allow setting it). */
function rawGet(port: number, path: string, host: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
      res.resume()
      resolve(res.statusCode ?? 0)
    })
    req.on('error', reject)
    req.end()
  })
}

describe('startCore', () => {
  it('logs one warning naming dev-only settings allowed on a synthetic real home', async () => {
    const config = loadConfig({
      LOCALAPPDATA: home,
      SILAS_HOME: join(home, DEFAULT_HOME_DIR),
      SILAS_DEV: '1',
      SILAS_KEY_PROVIDER: 'file',
      SILAS_AI_CLIENT: 'fake',
      SILAS_TELEGRAM_CLIENT: 'fake',
      SILAS_DEV_ORIGINS: 'http://localhost:5173',
    })
    core = await startCore(config, { stdout: false, plugins: [] })
    await flushLogger(core.log)
    const records = (await readFile(core.paths.logFile, 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { level: number; variables?: string[]; msg: string })
    const warnings = records.filter((record) => record.msg.includes('dev-only settings allowed'))
    expect(warnings).toEqual([
      expect.objectContaining({
        level: 40,
        variables: [
          'SILAS_KEY_PROVIDER',
          'SILAS_DEV_ORIGINS',
          'SILAS_AI_CLIENT',
          'SILAS_TELEGRAM_CLIENT',
        ],
      }),
    ])
  })

  it('listens on a free loopback port, writes core.json and serves health', async () => {
    core = await startCore(testConfig(home), { stdout: false })
    expect(core.port).toBeGreaterThan(0)

    const info = await readCoreFile(core.paths.coreFile)
    expect(info).toMatchObject({ port: core.port, pid: process.pid, apiVersion: API_VERSION })

    const res = await fetch(`http://127.0.0.1:${String(core.port)}/v1/health`)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ ok: true })
  })

  it('rejects a foreign Host header over real HTTP', async () => {
    core = await startCore(testConfig(home), { stdout: false })
    expect(await rawGet(core.port, '/v1/health', 'evil.test')).toBe(403)
    expect(await rawGet(core.port, '/v1/health', `127.0.0.1:${String(core.port)}`)).toBe(200)
  })

  it('removes core.json and stops listening on stop', async () => {
    core = await startCore(testConfig(home), { stdout: false })
    const { port, paths } = core
    await core.stop('test')
    await core.stop('again') // idempotent
    expect(await readCoreFile(paths.coreFile)).toBeNull()
    await expect(fetch(`http://127.0.0.1:${String(port)}/v1/health`)).rejects.toThrow()
  })

  it('fails clearly when the port is taken', async () => {
    core = await startCore(testConfig(home), { stdout: false })
    // On a home of its own: a second core on the same home is refused before it binds a port.
    const other = await tempHome()
    await expect(
      startCore(testConfig(other.home, { port: core.port }), { stdout: false }),
    ).rejects.toThrow(/EADDRINUSE/)
    await other.cleanup()
  })
})
