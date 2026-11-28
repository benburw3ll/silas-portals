// The extension as build.ts builds it, into folders of the test's own (so dist/ is never touched):
// the real build's manifest asks for no new permission for acting with nobody at the PC
// (ADR-0079), says protocol 5, and holds no test grant (#1337): no site switched on by itself, no
// host permission or `scripting` granted by its manifest, its fixed id, and a worker that reaches
// the native host. The test build (`--test-grants`) holds exactly those, for the store only.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const here = fileURLToPath(new URL('..', import.meta.url))
let real = ''
let test = ''

const read = (dir: string, name: string) => readFile(join(dir, name), 'utf8')
const manifestOf = async (dir: string) =>
  JSON.parse(await read(dir, 'manifest.json')) as Record<string, unknown>

beforeAll(async () => {
  real = await mkdtemp(join(tmpdir(), 'silas-extension-'))
  test = await mkdtemp(join(tmpdir(), 'silas-extension-test-'))
  execFileSync(process.execPath, ['build.ts', '--out', real], { cwd: here, stdio: 'pipe' })
  execFileSync(process.execPath, ['build.ts', '--test-grants', '--out', test], {
    cwd: here,
    stdio: 'pipe',
  })
}, 180_000)

afterAll(async () => {
  for (const dir of [real, test]) if (dir !== '') await rm(dir, { recursive: true, force: true })
})

describe('the built extension', () => {
  it('asks for nativeMessaging, alarms and storage, scripting only as optional, and no more', async () => {
    const manifest = await manifestOf(real)
    const pkg = JSON.parse(await readFile(join(here, 'package.json'), 'utf8')) as {
      version: string
    }
    expect(manifest.version).toBe(pkg.version)
    expect(manifest.permissions).toEqual(['nativeMessaging', 'alarms', 'storage'])
    expect(manifest.optional_permissions).toEqual(['scripting'])
    for (const field of ['host_permissions', 'content_scripts', 'externally_connectable']) {
      expect(manifest).not.toHaveProperty(field)
    }
    expect(manifest.optional_host_permissions).toEqual(
      expect.arrayContaining(['https://www.amazon.com/*']),
    )
  })

  it('says protocol 5 in its hello', async () => {
    expect(await read(real, 'draw.js')).toMatch(/export const PROTOCOL = 5;/)
  })

  it('holds no test grant: nothing switched on by itself, its fixed id, its native host', async () => {
    expect(await read(real, 'grants.js')).toMatch(/export const TEST_GRANTS = \[\];/)
    const manifest = await manifestOf(real)
    expect(manifest.name).toBe('Silas Portals')
    expect(typeof manifest.key).toBe('string')
    expect((await read(here, 'identity.txt')).trim()).toBe(manifest.key)
    // Its worker reaches core's host; only an empty TEST_GRANTS lets it connect.
    expect(await read(real, 'worker.js')).toContain('connectNative(HOST_NAME)')
  })

  it('a test build grants the store alone, with no fixed id, and is named for what it is', async () => {
    expect(await read(test, 'grants.js')).toMatch(
      /export const TEST_GRANTS = \["www\.amazon\.com"\];/,
    )
    const manifest = await manifestOf(test)
    expect(manifest.name).toBe('Silas Portals (test build)')
    expect(manifest).not.toHaveProperty('key')
    expect(manifest.host_permissions).toEqual(['https://www.amazon.com/*'])
    expect(manifest.permissions).toEqual(['nativeMessaging', 'alarms', 'storage', 'scripting'])
    // Everything else is the real build's.
    for (const name of ['act.js', 'draw.js', 'worker.js', 'window.js', 'popup.html']) {
      expect(await read(test, name), name).toBe(await read(real, name))
    }
  })
})
