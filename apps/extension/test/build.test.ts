// The extension as build.ts builds it (into a folder of the test's own, so dist/ is never touched):
// its manifest asks for no new permission for acting with nobody at the PC (ADR-0079), and the
// hello says protocol 5.
import { execFileSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const here = fileURLToPath(new URL('..', import.meta.url))
let out = ''

/** One file of the build, as text. */
const built = (name: string) => readFile(join(out, name), 'utf8')

beforeAll(async () => {
  out = await mkdtemp(join(tmpdir(), 'silas-extension-'))
  execFileSync(process.execPath, ['build.ts', '--out', out], { cwd: here, stdio: 'pipe' })
}, 120_000)

afterAll(async () => {
  if (out !== '') await rm(out, { recursive: true, force: true })
})

describe('the built extension', () => {
  it('asks for nativeMessaging, alarms and storage, scripting only as optional, and no more', async () => {
    const manifest = JSON.parse(await built('manifest.json')) as Record<string, unknown>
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
    expect(await built('draw.js')).toMatch(/export const PROTOCOL = 5;/)
  })
})
